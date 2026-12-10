// Builds the whole system for tests, using OFFLINE test doubles for the three
// things that need the outside world:
//   * embeddings  -> the fake word-hash embedder (not a real model)
//   * database    -> an in-memory collection (not real ChromaDB)
//   * answer LLM  -> a scripted model (not OpenAI)
// Everything else (loader, chunker, store logic, retriever, reranker, agent,
// API-key registry, audit log, tool handlers, Express app) is the REAL code.

const { createApp } = require("../../src/app");
const { createLogger } = require("../../src/utils/logger");
const { createKeyRegistry, hashKey } = require("../../src/security/apiKeys");
const { createAuditLog } = require("../../src/audit/auditLog");
const { createEmbeddingProvider } = require("../../src/embeddings/providers");
const { embedChunks } = require("../../src/embeddings/embedChunks");
const { chunkDocuments } = require("../../src/retrieval/chunker");
const { loadDocuments } = require("../../src/retrieval/documentLoader");
const { createRetriever } = require("../../src/retrieval/retriever");
const { createChromaStore } = require("../../src/vectorstore/chromaStore");
const { createAgent, ANSWER_SYSTEM_PROMPT } = require("../../src/agent/agent");
const { createScriptedChat } = require("../../src/agent/llm");
const { createKnowledgeService } = require("../../src/services/knowledgeService");
const { createToolHandlers } = require("../../src/mcp/tools");
const { createInMemoryCollection } = require("./inMemoryCollection");

// Obviously fake keys, used only in tests.
const KEYS = {
  hr: "test-hr-key-0123456789abcdef0123456789",
  finance: "test-finance-key-0123456789abcdef01234",
  general: "test-general-key-0123456789abcdef0123",
  revoked: "test-revoked-key-0123456789abcdef01234",
};

// Default model behaviour: quote the FIRST section it was shown, and cite it.
// If restricted text ever reached the model, it would appear in the answer.
function quoteFirstSection(system, user) {
  if (system !== ANSWER_SYSTEM_PROMPT) return user; // query rewrite: reuse the question
  const match = user.match(/<document id="(S\d+)"[^>]*>\n([\s\S]*?)\n<\/document>/);
  if (!match) return JSON.stringify({ answerable: false, answer: "", citations: [] });
  return JSON.stringify({ answerable: true, answer: match[2].trim(), citations: [match[1]] });
}

async function buildTestStack({ respond = quoteFirstSection, limits, retrieval = { minScore: 0.3 } } = {}) {
  const provider = createEmbeddingProvider({ provider: "fake", model: "fake-model" });
  const chunks = chunkDocuments(loadDocuments(), { strategy: "subsection" });

  const store = createChromaStore({ collection: createInMemoryCollection() });
  const { records } = await embedChunks({ chunks, provider });
  await store.syncChunks({ chunks, records });

  const retriever = createRetriever({ store, provider, options: retrieval });
  const llm = createScriptedChat(respond);
  const agent = createAgent({ retriever, llm });
  const knowledge = createKnowledgeService({ store, retriever, agent });

  const registry = createKeyRegistry({
    keys: [
      { id: "hr", team: "hr", secret: KEYS.hr },
      { id: "finance", team: "finance", secret: KEYS.finance },
      { id: "general", team: "general", secret: KEYS.general },
      { id: "old", team: "hr", secret: KEYS.revoked },
    ],
    revokedKeyHashes: [hashKey(KEYS.revoked)],
  });

  const auditEvents = [];
  const audit = createAuditLog({ sink: auditEvents });
  const logLines = [];
  const logger = createLogger({ level: "debug", write: (line) => logLines.push(line) });

  const rateLimits = limits || { perIpPerMinute: 100000, perKeyPerMinute: 100000 };
  const app = createApp({ logger, services: { registry, audit, knowledge, limits: rateLimits } });
  const handlers = createToolHandlers({ registry, service: knowledge, audit });

  return { app, handlers, knowledge, store, llm, registry, auditEvents, logLines, KEYS };
}

module.exports = { buildTestStack, KEYS, quoteFirstSection };

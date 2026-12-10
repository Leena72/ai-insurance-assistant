// Builds the real system out of its parts, in dependency order:
//
//   embeddings -> ChromaDB store -> retriever -> answering model -> agent -> service
//   API-key registry + audit log
//
// Used by both entry points: the REST server (server.js) and the MCP server
// (mcp/server.js), so they share exactly the same security rules.

const { createAuditLog } = require("./audit/auditLog");
const { createKeyRegistry } = require("./security/apiKeys");
const { createEmbeddingProvider } = require("./embeddings/providers");
const { getCollection } = require("./vectorstore/chromaClient");
const { createChromaStore } = require("./vectorstore/chromaStore");
const { createRetriever } = require("./retrieval/retriever");
const { createChatModel } = require("./agent/llm");
const { createAgent, createWorkflow } = require("./agent/agent");
const { createKnowledgeService } = require("./services/knowledgeService");

async function buildServices(config, logger) {
  const audit = createAuditLog({ file: config.audit.file });
  const registry = createKeyRegistry(config.auth);
  if (config.auth.keys.length === 0) {
    logger.warn("no_api_keys_configured", { hint: "Run: npm run keys:generate and fill in .env" });
  }

  const provider = createEmbeddingProvider(config.embedding);
  const collection = await getCollection(config.chroma);
  const store = createChromaStore({ collection, logger });
  if ((await store.count()) === 0) {
    logger.warn("vector_store_empty", { hint: "Run: npm run ingest && npm run embed && npm run index" });
  }

  const retriever = createRetriever({ store, provider, options: config.retrieval });
  const llm = createChatModel(config.llm);

  let agent = createAgent({ retriever, llm });
  if (config.agentRunner === "langgraph") {
    const { createGraphAgent } = require("./agent/graph");
    agent = createGraphAgent(createWorkflow({ retriever, llm }));
  }

  return {
    registry,
    audit,
    knowledge: createKnowledgeService({ store, retriever, agent }),
    limits: config.rateLimit,
  };
}

module.exports = { buildServices };

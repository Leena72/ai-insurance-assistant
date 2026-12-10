const path = require("path");

const VALID_ENVIRONMENTS = ["development", "test", "production"];
const VALID_LOG_LEVELS = ["debug", "info", "warn", "error"];
const VALID_CHUNK_STRATEGIES = ["chapter", "subsection"];
const VALID_LLM_PROVIDERS = ["openai", "ollama"];
const VALID_EMBEDDING_PROVIDERS = ["openai", "gemini", "ollama", "fake"];

const DEFAULT_EMBEDDING_MODELS = {
  openai: "text-embedding-3-small",
  gemini: "gemini-embedding-001",
  ollama: "nomic-embed-text",
  fake: "hashed-bag-of-words-256",
};

// API keys: the env variable name, the id used in audit logs, and the team the key belongs to.
// The key VALUES live only in environment variables (.env), never in code.
const API_KEY_DEFINITIONS = [
  { envName: "HR_KEY", id: "hr", team: "hr" },
  { envName: "FINANCE_KEY", id: "finance", team: "finance" },
  { envName: "GENERAL_KEY", id: "general", team: "general" },
];
const MIN_API_KEY_LENGTH = 32;
const API_KEY_PATTERN = /^[A-Za-z0-9._~+/=-]+$/;

const PROJECT_ROOT = path.join(__dirname, "..", "..");

/**
 * Reads settings from an environment object and validates them.
 * It throws a clear error immediately if something is wrong ("fail fast"),
 * instead of letting the app crash mysteriously later.
 *
 * `env` is a parameter (not hard-coded to process.env) so tests can pass
 * their own values.
 */
function loadConfig(env = process.env) {
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT "${env.PORT}". Use a number from 1 to 65535.`);
  }

  const nodeEnv = env.NODE_ENV || "development";
  if (!VALID_ENVIRONMENTS.includes(nodeEnv)) {
    throw new Error(
      `Invalid NODE_ENV "${nodeEnv}". Use one of: ${VALID_ENVIRONMENTS.join(", ")}.`
    );
  }

  const logLevel = env.LOG_LEVEL || "info";
  if (!VALID_LOG_LEVELS.includes(logLevel)) {
    throw new Error(
      `Invalid LOG_LEVEL "${logLevel}". Use one of: ${VALID_LOG_LEVELS.join(", ")}.`
    );
  }

  const chunkStrategy = env.CHUNK_STRATEGY || "subsection";
  if (!VALID_CHUNK_STRATEGIES.includes(chunkStrategy)) {
    throw new Error(
      `Invalid CHUNK_STRATEGY "${chunkStrategy}". Use one of: ${VALID_CHUNK_STRATEGIES.join(", ")}.`
    );
  }

  const embeddingProvider = env.EMBEDDING_PROVIDER || "openai";
  if (!VALID_EMBEDDING_PROVIDERS.includes(embeddingProvider)) {
    throw new Error(
      `Invalid EMBEDDING_PROVIDER "${embeddingProvider}". Use one of: ${VALID_EMBEDDING_PROVIDERS.join(", ")}.`
    );
  }
  // The "fake" provider is for offline tests only. It must never run in production.
  if (embeddingProvider === "fake" && nodeEnv === "production") {
    throw new Error('EMBEDDING_PROVIDER "fake" is for tests only and cannot be used in production.');
  }

  const batchSize = Number(env.EMBEDDING_BATCH_SIZE || 32);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
    throw new Error(`Invalid EMBEDDING_BATCH_SIZE "${env.EMBEDDING_BATCH_SIZE}". Use a number from 1 to 100.`);
  }

  const chromaUrl = env.CHROMA_URL || "http://localhost:8000";
  try {
    new URL(chromaUrl);
  } catch {
    throw new Error(`Invalid CHROMA_URL "${chromaUrl}". Example: http://localhost:8000`);
  }
  const chromaCollection = env.CHROMA_COLLECTION || "company_knowledge";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{2,62}$/.test(chromaCollection)) {
    throw new Error(
      `Invalid CHROMA_COLLECTION "${chromaCollection}". Use 3-63 letters, digits, - or _.`
    );
  }

  const candidates = Number(env.RETRIEVAL_CANDIDATES || 20);
  const resultCount = Number(env.RETRIEVAL_RESULTS || 5);
  // An empty value (a blank line in .env) must mean "use the default", never 0.
  const minScore =
    env.RETRIEVAL_MIN_SCORE === undefined || env.RETRIEVAL_MIN_SCORE === ""
      ? 0.3
      : Number(env.RETRIEVAL_MIN_SCORE);
  if (!Number.isInteger(candidates) || candidates < 1 || candidates > 100) {
    throw new Error(`Invalid RETRIEVAL_CANDIDATES "${env.RETRIEVAL_CANDIDATES}". Use a number from 1 to 100.`);
  }
  if (!Number.isInteger(resultCount) || resultCount < 1 || resultCount > candidates) {
    throw new Error(
      `Invalid RETRIEVAL_RESULTS "${env.RETRIEVAL_RESULTS}". Use a whole number from 1 up to RETRIEVAL_CANDIDATES.`
    );
  }
  if (!Number.isFinite(minScore) || minScore < 0 || minScore > 1) {
    throw new Error(`Invalid RETRIEVAL_MIN_SCORE "${env.RETRIEVAL_MIN_SCORE}". Use a number from 0 to 1.`);
  }

  // ---- API keys (error messages name the variable, never the value) ----
  const keys = [];
  for (const { envName, id, team } of API_KEY_DEFINITIONS) {
    const secret = (env[envName] || "").trim();
    if (!secret) {
      if (nodeEnv === "production") {
        throw new Error(`${envName} is required in production. Generate one with: npm run keys:generate`);
      }
      continue; // in development a missing key simply cannot log in
    }
    if (secret.length < MIN_API_KEY_LENGTH || !API_KEY_PATTERN.test(secret)) {
      throw new Error(
        `${envName} is too weak or has invalid characters (need ${MIN_API_KEY_LENGTH}+ letters, digits or ._~+/=-). ` +
          "Generate one with: npm run keys:generate"
      );
    }
    keys.push({ id, team, secret });
  }
  if (new Set(keys.map((key) => key.secret)).size !== keys.length) {
    throw new Error("Two API keys have the same value. Every team needs its own key.");
  }

  const revokedKeyHashes = (env.REVOKED_KEY_HASHES || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  if (!revokedKeyHashes.every((hash) => /^[a-f0-9]{64}$/.test(hash))) {
    throw new Error("REVOKED_KEY_HASHES must be comma-separated SHA-256 hashes (64 hex characters each).");
  }

  const perKeyPerMinute = Number(env.RATE_LIMIT_PER_KEY_PER_MINUTE || 30);
  if (!Number.isInteger(perKeyPerMinute) || perKeyPerMinute < 1 || perKeyPerMinute > 100000) {
    throw new Error(`Invalid RATE_LIMIT_PER_KEY_PER_MINUTE "${env.RATE_LIMIT_PER_KEY_PER_MINUTE}". Use a whole number of 1 or more.`);
  }

  // "plain" = the tested loop in agent.js; "langgraph" = the same workflow as a LangGraph graph.
  const agentRunner = env.AGENT_RUNNER || "plain";
  if (!["plain", "langgraph"].includes(agentRunner)) {
    throw new Error(`Invalid AGENT_RUNNER "${agentRunner}". Use "plain" or "langgraph".`);
  }

  // The audit log is always on. Relative paths are relative to the project folder.
  const auditFile = path.resolve(PROJECT_ROOT, env.AUDIT_LOG_FILE || "logs/audit.log");

  const llmProvider = env.LLM_PROVIDER || "openai";
  if (!VALID_LLM_PROVIDERS.includes(llmProvider)) {
    throw new Error(`Invalid LLM_PROVIDER "${llmProvider}". Use one of: ${VALID_LLM_PROVIDERS.join(", ")}.`);
  }

  // Secrets come ONLY from environment variables, never from code.
  const apiKeys = { openai: env.OPENAI_API_KEY, gemini: env.GEMINI_API_KEY };

  return Object.freeze({
    port,
    nodeEnv,
    logLevel,
    chunkStrategy,
    embedding: Object.freeze({
      provider: embeddingProvider,
      model: env.EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODELS[embeddingProvider],
      apiKey: apiKeys[embeddingProvider] || undefined,
      ollamaBaseUrl: env.OLLAMA_BASE_URL || "http://localhost:11434",
      batchSize,
    }),
    chroma: Object.freeze({ url: chromaUrl, collection: chromaCollection }),
    retrieval: Object.freeze({ candidates, resultCount, minScore }),
    agentRunner,
    audit: Object.freeze({ file: auditFile }),
    // Requests allowed per minute: per API key, and (4x as many) per IP address before login.
    rateLimit: Object.freeze({ perKeyPerMinute, perIpPerMinute: perKeyPerMinute * 4 }),
    llm: Object.freeze({
      provider: llmProvider,
      model: env.LLM_MODEL || (llmProvider === "ollama" ? "llama3.2" : "gpt-4o-mini"),
      apiKey: llmProvider === "openai" ? env.OPENAI_API_KEY || undefined : undefined,
      ollamaBaseUrl: env.OLLAMA_BASE_URL || "http://localhost:11434",
    }),
    auth: Object.freeze({
      keys: Object.freeze(keys.map((key) => Object.freeze(key))),
      revokedKeyHashes: Object.freeze(revokedKeyHashes),
    }),
    paths: Object.freeze({
      root: PROJECT_ROOT,
      documents: path.join(PROJECT_ROOT, "data", "documents"),
      processed: path.join(PROJECT_ROOT, "data", "processed"),
    }),
  });
}

module.exports = { loadConfig };

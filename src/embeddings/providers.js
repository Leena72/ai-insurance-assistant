// MODULE 3: Embedding providers.
//
// Every provider exposes the same tiny interface:
//     provider.embed(texts, kind)  ->  Promise<number[][]>
//   texts: array of strings
//   kind:  "document" (a chunk being stored) or "query" (a user question).
//          Some models embed the two slightly differently.
// The rest of the app never needs to know which vendor is behind it.
//
// We use Node's built-in fetch, so no extra dependency is needed.
// Error messages deliberately never include API keys or response bodies
// (a provider's 401 message can echo part of the key).

const REQUEST_TIMEOUT_MS = 30000;

class EmbeddingError extends Error {
  constructor(message, { retryable = false, status } = {}) {
    super(message);
    this.name = "EmbeddingError";
    this.retryable = retryable;
    this.status = status;
  }
}

// Sends one HTTP request. Converts every failure into an EmbeddingError that
// says whether trying again could help.
async function postJson(fetchImpl, label, url, headers, body) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    // Network down, DNS failure, timeout: worth retrying.
    throw new EmbeddingError(`${label}: network error (${error.name})`, { retryable: true });
  }

  if (!response.ok) {
    // 429 (rate limit) and 5xx (server trouble) may succeed later.
    // 400/401/403/404 will not: retrying would just repeat the mistake.
    const retryable = response.status === 429 || response.status >= 500;
    throw new EmbeddingError(`${label}: request failed with HTTP ${response.status}`, {
      retryable,
      status: response.status,
    });
  }

  try {
    return await response.json();
  } catch {
    throw new EmbeddingError(`${label}: response was not valid JSON`, { retryable: true });
  }
}

function requireKey(config, envName) {
  if (!config.apiKey) {
    throw new Error(
      `Missing API key for the "${config.provider}" embedding provider. ` +
        `Set ${envName} in your .env file (see .env.example).`
    );
  }
}

function createOpenAIProvider(config, fetchImpl) {
  requireKey(config, "OPENAI_API_KEY");
  return {
    name: "openai",
    model: config.model,
    async embed(texts) {
      const data = await postJson(
        fetchImpl,
        "OpenAI embeddings",
        "https://api.openai.com/v1/embeddings",
        { Authorization: `Bearer ${config.apiKey}` },
        { model: config.model, input: texts }
      );
      if (!Array.isArray(data.data) || data.data.length !== texts.length) {
        throw new EmbeddingError("OpenAI embeddings: unexpected response shape");
      }
      return [...data.data].sort((a, b) => a.index - b.index).map((item) => item.embedding);
    },
  };
}

function createGeminiProvider(config, fetchImpl) {
  requireKey(config, "GEMINI_API_KEY");
  return {
    name: "gemini",
    model: config.model,
    async embed(texts, kind = "document") {
      const data = await postJson(
        fetchImpl,
        "Gemini embeddings",
        `https://generativelanguage.googleapis.com/v1beta/models/${config.model}:batchEmbedContents`,
        { "x-goog-api-key": config.apiKey },
        {
          requests: texts.map((text) => ({
            model: `models/${config.model}`,
            content: { parts: [{ text }] },
            taskType: kind === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT",
          })),
        }
      );
      if (!Array.isArray(data.embeddings) || data.embeddings.length !== texts.length) {
        throw new EmbeddingError("Gemini embeddings: unexpected response shape");
      }
      return data.embeddings.map((item) => item.values);
    },
  };
}

function createOllamaProvider(config, fetchImpl) {
  return {
    name: "ollama",
    model: config.model,
    async embed(texts) {
      const base = config.ollamaBaseUrl.replace(/\/+$/, "");
      const data = await postJson(fetchImpl, "Ollama embeddings", `${base}/api/embed`, {}, {
        model: config.model,
        input: texts,
      });
      if (!Array.isArray(data.embeddings) || data.embeddings.length !== texts.length) {
        throw new EmbeddingError("Ollama embeddings: unexpected response shape");
      }
      return data.embeddings;
    },
  };
}

// ---------------------------------------------------------------------------
// FAKE provider: FOR OFFLINE TESTS ONLY.
// It hashes words into a 256-slot vector. It is deterministic and needs no
// network, but it only matches shared WORDS, not meaning. It is NOT a real
// embedding model. The config refuses to use it when NODE_ENV=production.
// ---------------------------------------------------------------------------
const FAKE_DIMENSIONS = 256;

function hashWord(word) {
  let hash = 2166136261; // FNV-1a
  for (let i = 0; i < word.length; i++) {
    hash ^= word.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function fakeVector(text) {
  const vector = new Array(FAKE_DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) || []) {
    vector[hashWord(word) % FAKE_DIMENSIONS] += 1;
  }
  const length = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0)) || 1;
  return vector.map((x) => x / length);
}

function createFakeProvider(config) {
  return {
    name: "fake",
    model: config.model,
    async embed(texts) {
      return texts.map(fakeVector);
    },
  };
}

/**
 * Builds the provider chosen in configuration.
 * `embeddingConfig` is config.embedding. `fetchImpl` can be replaced in tests.
 */
function createEmbeddingProvider(embeddingConfig, fetchImpl = fetch) {
  switch (embeddingConfig.provider) {
    case "openai":
      return createOpenAIProvider(embeddingConfig, fetchImpl);
    case "gemini":
      return createGeminiProvider(embeddingConfig, fetchImpl);
    case "ollama":
      return createOllamaProvider(embeddingConfig, fetchImpl);
    case "fake":
      return createFakeProvider(embeddingConfig);
    default:
      throw new Error(`Unknown embedding provider "${embeddingConfig.provider}".`);
  }
}

module.exports = { createEmbeddingProvider, EmbeddingError, FAKE_DIMENSIONS };

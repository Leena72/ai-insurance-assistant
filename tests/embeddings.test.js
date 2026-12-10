const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadConfig } = require("../src/config");
const { createEmbeddingProvider, FAKE_DIMENSIONS } = require("../src/embeddings/providers");
const { embedChunks, contentHash } = require("../src/embeddings/embedChunks");
const { loadEmbeddings, saveEmbeddings } = require("../src/embeddings/embeddingStore");
const { chunkDocuments } = require("../src/retrieval/chunker");
const { loadDocuments } = require("../src/retrieval/documentLoader");

// ---------- helpers ----------
const SECRET = "sk-test-SECRET-123";

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

function fakeFetch(...responses) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    const next = responses.length > 1 ? responses.shift() : responses[0];
    if (next instanceof Error) throw next;
    return next;
  };
  fn.calls = calls;
  return fn;
}

const embeddingConfig = (overrides = {}) => ({
  provider: "openai",
  model: "test-model",
  apiKey: SECRET,
  ollamaBaseUrl: "http://localhost:11434",
  batchSize: 32,
  ...overrides,
});

const chunk = (id, text) => ({ chunk_id: id, embedding_text: text });
const fake = () => createEmbeddingProvider(embeddingConfig({ provider: "fake", model: "fake-model" }));
const noSleep = async () => {};

// ---------- configuration ----------
describe("embedding configuration", () => {
  test("defaults to openai with its default model and batch size 32", () => {
    const { embedding } = loadConfig({});
    expect(embedding.provider).toBe("openai");
    expect(embedding.model).toBe("text-embedding-3-small");
    expect(embedding.batchSize).toBe(32);
  });

  test("reads the API key only for the chosen provider", () => {
    const env = { EMBEDDING_PROVIDER: "gemini", GEMINI_API_KEY: "g-key", OPENAI_API_KEY: "o-key" };
    expect(loadConfig(env).embedding.apiKey).toBe("g-key");
  });

  test("rejects an unknown provider and a bad batch size", () => {
    expect(() => loadConfig({ EMBEDDING_PROVIDER: "magic" })).toThrow(/Invalid EMBEDDING_PROVIDER/);
    expect(() => loadConfig({ EMBEDDING_BATCH_SIZE: "0" })).toThrow(/EMBEDDING_BATCH_SIZE/);
  });

  test("the fake provider is blocked in production", () => {
    expect(() => loadConfig({ EMBEDDING_PROVIDER: "fake", NODE_ENV: "production" })).toThrow(/tests only/);
    expect(loadConfig({ EMBEDDING_PROVIDER: "fake", NODE_ENV: "test" }).embedding.provider).toBe("fake");
  });
});

// ---------- providers (mocked network) ----------
describe("OpenAI provider", () => {
  test("sends the right request and returns vectors in input order", async () => {
    const fetchMock = fakeFetch(
      jsonResponse(200, {
        data: [
          { index: 1, embedding: [0, 1] },
          { index: 0, embedding: [1, 0] },
        ],
      })
    );
    const provider = createEmbeddingProvider(embeddingConfig(), fetchMock);
    const vectors = await provider.embed(["a", "b"]);

    expect(vectors).toEqual([[1, 0], [0, 1]]);
    const call = fetchMock.calls[0];
    expect(call.url).toBe("https://api.openai.com/v1/embeddings");
    expect(call.options.headers.Authorization).toBe(`Bearer ${SECRET}`);
    expect(call.body).toEqual({ model: "test-model", input: ["a", "b"] });
  });

  test("a missing key fails early and names the env variable, not a key", () => {
    expect(() => createEmbeddingProvider(embeddingConfig({ apiKey: undefined }))).toThrow(/OPENAI_API_KEY/);
  });

  test("HTTP 401 is not retryable and the message does not leak the key", async () => {
    const provider = createEmbeddingProvider(embeddingConfig(), fakeFetch(jsonResponse(401, { error: SECRET })));
    const error = await provider.embed(["a"]).catch((e) => e);
    expect(error.retryable).toBe(false);
    expect(error.status).toBe(401);
    expect(error.message).not.toContain(SECRET);
  });

  test.each([429, 500, 503])("HTTP %i is retryable", async (status) => {
    const provider = createEmbeddingProvider(embeddingConfig(), fakeFetch(jsonResponse(status, {})));
    const error = await provider.embed(["a"]).catch((e) => e);
    expect(error.retryable).toBe(true);
  });

  test("a network failure is retryable", async () => {
    const provider = createEmbeddingProvider(embeddingConfig(), fakeFetch(new TypeError("fetch failed")));
    const error = await provider.embed(["a"]).catch((e) => e);
    expect(error.retryable).toBe(true);
    expect(error.message).not.toContain(SECRET);
  });

  test("an unexpected response shape is an error", async () => {
    const provider = createEmbeddingProvider(embeddingConfig(), fakeFetch(jsonResponse(200, { data: [] })));
    await expect(provider.embed(["a"])).rejects.toThrow(/unexpected response/);
  });
});

describe("Gemini provider", () => {
  test("sends batchEmbedContents with the key in a header, and the right task type", async () => {
    const fetchMock = fakeFetch(jsonResponse(200, { embeddings: [{ values: [1, 2] }] }));
    const provider = createEmbeddingProvider(
      embeddingConfig({ provider: "gemini", model: "gemini-embedding-001" }),
      fetchMock
    );

    expect(await provider.embed(["hello"], "query")).toEqual([[1, 2]]);
    const call = fetchMock.calls[0];
    expect(call.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents"
    );
    expect(call.url).not.toContain(SECRET); // key must not be in the URL
    expect(call.options.headers["x-goog-api-key"]).toBe(SECRET);
    expect(call.body.requests[0].taskType).toBe("RETRIEVAL_QUERY");
    expect(call.body.requests[0].content.parts[0].text).toBe("hello");

    await provider.embed(["doc"]);
    expect(fetchMock.calls[1].body.requests[0].taskType).toBe("RETRIEVAL_DOCUMENT");
  });

  test("a missing key fails early", () => {
    expect(() => createEmbeddingProvider(embeddingConfig({ provider: "gemini", apiKey: undefined }))).toThrow(
      /GEMINI_API_KEY/
    );
  });
});

describe("Ollama provider", () => {
  test("calls the local /api/embed endpoint and needs no key", async () => {
    const fetchMock = fakeFetch(jsonResponse(200, { embeddings: [[0.5, 0.5]] }));
    const provider = createEmbeddingProvider(
      embeddingConfig({ provider: "ollama", apiKey: undefined, ollamaBaseUrl: "http://localhost:11434/" }),
      fetchMock
    );
    expect(await provider.embed(["x"])).toEqual([[0.5, 0.5]]);
    expect(fetchMock.calls[0].url).toBe("http://localhost:11434/api/embed");
    expect(fetchMock.calls[0].body).toEqual({ model: "test-model", input: ["x"] });
  });
});

describe("fake provider (offline tests only)", () => {
  test("is deterministic, fixed-size and normalized", async () => {
    const provider = fake();
    const [a1] = await provider.embed(["annual leave days"]);
    const [a2] = await provider.embed(["annual leave days"]);
    expect(a1).toEqual(a2);
    expect(a1).toHaveLength(FAKE_DIMENSIONS);
    expect(Math.hypot(...a1)).toBeCloseTo(1, 5);
  });

  test("texts sharing words are closer than unrelated texts", async () => {
    const [q, near, far] = await fake().embed([
      "annual leave days",
      "employees get annual leave days",
      "server password rotation",
    ]);
    const dot = (x, y) => x.reduce((sum, v, i) => sum + v * y[i], 0);
    expect(dot(q, near)).toBeGreaterThan(dot(q, far));
  });
});

// ---------- embedding service ----------
describe("embedChunks", () => {
  const chunks = [chunk("a", "alpha text"), chunk("b", "beta text"), chunk("c", "gamma text")];

  test("creates one record per chunk, keeping the chunk ids and order", async () => {
    const { records, stats } = await embedChunks({ chunks, provider: fake() });
    expect(records.map((r) => r.chunk_id)).toEqual(["a", "b", "c"]);
    expect(records[0]).toMatchObject({ provider: "fake", model: "fake-model", dimensions: FAKE_DIMENSIONS });
    expect(records[0].content_hash).toBe(contentHash(chunks[0], fake()));
    expect(stats).toEqual({ total: 3, reused: 0, embedded: 3, removed: 0 });
  });

  test("a second run reuses everything (no duplicate work)", async () => {
    const provider = fake();
    const first = await embedChunks({ chunks, provider });
    const spy = jest.spyOn(provider, "embed");
    const second = await embedChunks({ chunks, provider, existingRecords: first.records });
    expect(spy).not.toHaveBeenCalled();
    expect(second.stats).toEqual({ total: 3, reused: 3, embedded: 0, removed: 0 });
    expect(second.records).toEqual(first.records);
  });

  test("only changed chunks are re-embedded and removed chunks are dropped", async () => {
    const provider = fake();
    const first = await embedChunks({ chunks, provider });
    const changed = [chunk("a", "alpha text"), chunk("b", "beta text CHANGED")]; // c removed
    const { records, stats } = await embedChunks({ chunks: changed, provider, existingRecords: first.records });
    expect(stats).toEqual({ total: 2, reused: 1, embedded: 1, removed: 1 });
    expect(records.map((r) => r.chunk_id)).toEqual(["a", "b"]);
  });

  test("switching model re-embeds everything", async () => {
    const first = await embedChunks({ chunks, provider: fake() });
    const other = createEmbeddingProvider(embeddingConfig({ provider: "fake", model: "another-model" }));
    const { stats } = await embedChunks({ chunks, provider: other, existingRecords: first.records });
    expect(stats.embedded).toBe(3);
    expect(stats.reused).toBe(0);
  });

  test("sends chunks in batches of the configured size", async () => {
    const provider = fake();
    const spy = jest.spyOn(provider, "embed");
    const many = Array.from({ length: 5 }, (_, i) => chunk(`id${i}`, `text ${i}`));
    await embedChunks({ chunks: many, provider, batchSize: 2 });
    expect(spy.mock.calls.map((call) => call[0].length)).toEqual([2, 2, 1]);
    expect(spy.mock.calls[0][1]).toBe("document");
  });

  test("retries temporary failures with growing waits, then succeeds", async () => {
    const provider = fake();
    const real = provider.embed.bind(provider);
    let attempts = 0;
    provider.embed = async (texts, kind) => {
      attempts += 1;
      if (attempts <= 2) {
        const error = new Error("rate limited");
        error.retryable = true;
        throw error;
      }
      return real(texts, kind);
    };
    const waits = [];
    const { records } = await embedChunks({
      chunks,
      provider,
      baseDelayMs: 10,
      sleep: async (ms) => waits.push(ms),
    });
    expect(records).toHaveLength(3);
    expect(attempts).toBe(3);
    expect(waits).toEqual([10, 20]);
  });

  test("gives up after maxRetries and keeps the finished work", async () => {
    const provider = fake();
    const real = provider.embed.bind(provider);
    let call = 0;
    provider.embed = async (texts, kind) => {
      call += 1;
      if (call === 1) return real(texts, kind); // first batch works
      const error = new Error("server down");
      error.retryable = true;
      throw error;
    };
    const error = await embedChunks({ chunks, provider, batchSize: 2, maxRetries: 2, sleep: noSleep }).catch((e) => e);
    expect(error.message).toBe("server down");
    expect(error.partialRecords.map((r) => r.chunk_id)).toEqual(["a", "b"]); // batch 1 saved
  });

  test("does not retry a permanent failure", async () => {
    const provider = fake();
    let attempts = 0;
    provider.embed = async () => {
      attempts += 1;
      const error = new Error("bad key");
      error.retryable = false;
      throw error;
    };
    await expect(embedChunks({ chunks, provider, sleep: noSleep })).rejects.toThrow("bad key");
    expect(attempts).toBe(1);
  });

  test("rejects duplicate chunk ids", async () => {
    await expect(embedChunks({ chunks: [chunk("a", "x"), chunk("a", "y")], provider: fake() })).rejects.toThrow(
      /Duplicate chunk_id/
    );
  });

  test("rejects invalid or wrongly counted vectors from a provider", async () => {
    const wrongCount = { name: "p", model: "m", embed: async () => [[1, 2]] };
    await expect(embedChunks({ chunks, provider: wrongCount })).rejects.toThrow(/vectors for 3 texts/);

    const notNumbers = { name: "p", model: "m", embed: async (t) => t.map(() => [NaN, 1]) };
    await expect(embedChunks({ chunks, provider: notNumbers })).rejects.toThrow(/invalid vector/);
  });

  test("embeds the REAL chunks end to end (offline fake provider)", async () => {
    const real = chunkDocuments(loadDocuments(), { strategy: "subsection" });
    const { records, stats } = await embedChunks({ chunks: real, provider: fake() });
    expect(stats.embedded).toBe(real.length);
    expect(new Set(records.map((r) => r.chunk_id)).size).toBe(real.length);
  });
});

// ---------- storage ----------
describe("embedding store", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "emb-test-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test("saves and loads records, leaving no temp file behind", () => {
    const file = path.join(dir, "nested", "embeddings.json");
    const records = [{ chunk_id: "a", vector: [1, 2] }];
    saveEmbeddings(file, records);
    expect(loadEmbeddings(file)).toEqual(records);
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
  });

  test("a missing file means no saved records", () => {
    expect(loadEmbeddings(path.join(dir, "nope.json"))).toEqual([]);
  });

  test("a corrupt file gives a clear error", () => {
    const file = path.join(dir, "bad.json");
    fs.writeFileSync(file, "{ not json");
    expect(() => loadEmbeddings(file)).toThrow(/Delete the file/);
  });
});

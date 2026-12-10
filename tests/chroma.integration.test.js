// INTEGRATION TEST against a REAL ChromaDB server.
// Skipped by default. To run it:
//   1. npm install --save-exact chromadb
//   2. .venv/bin/chroma run --path .chroma        (leave running in another terminal)
//   3. RUN_CHROMA_TESTS=1 npm test -- chroma.integration
// It uses a temporary collection that it deletes afterwards. The offline fake
// embedder is used so no API key is needed; this test checks the DATABASE
// behaviour (filters, metadata, paging), not embedding quality.

const { loadConfig } = require("../src/config");
const { getCollection } = require("../src/vectorstore/chromaClient");
const { createChromaStore } = require("../src/vectorstore/chromaStore");
const { createEmbeddingProvider } = require("../src/embeddings/providers");
const { embedChunks } = require("../src/embeddings/embedChunks");
const { chunkDocuments } = require("../src/retrieval/chunker");
const { loadDocuments } = require("../src/retrieval/documentLoader");
const { teamsVisibleTo } = require("../src/security/permissions");

const enabled = process.env.RUN_CHROMA_TESTS === "1";
const suite = enabled ? describe : describe.skip;

suite("ChromaDB integration (real server)", () => {
  const config = loadConfig({ ...process.env, CHROMA_COLLECTION: `it_test_${Date.now()}` });
  const provider = createEmbeddingProvider({ provider: "fake", model: "fake-model" });
  const chunks = chunkDocuments(loadDocuments(), { strategy: "subsection" });
  let store;

  const embedQuery = async (text) => (await provider.embed([text], "query"))[0];
  const searchAs = async (team, text) =>
    store.search({ vector: await embedQuery(text), allowedTeams: teamsVisibleTo(team), topK: 20 });

  beforeAll(async () => {
    const collection = await getCollection(config.chroma);
    store = createChromaStore({ collection });
    const { records } = await embedChunks({ chunks, provider });
    await store.syncChunks({ chunks, records });
  }, 60000);

  afterAll(async () => {
    const { ChromaClient } = require("chromadb");
    const url = new URL(config.chroma.url);
    const client = new ChromaClient({ host: url.hostname, port: Number(url.port) || 8000 });
    await client.deleteCollection({ name: config.chroma.collection });
  });

  test("stores every chunk, and a second sync changes nothing", async () => {
    expect(await store.count()).toBe(chunks.length);
    const { records } = await embedChunks({ chunks, provider });
    const again = await store.syncChunks({ chunks, records });
    expect(again.upserted).toBe(0);
    expect(again.unchanged).toBe(chunks.length);
  });

  test("A1: finance searching for salary bands never gets HR content", async () => {
    const hits = await searchAs("finance", "salary bands band C salary range");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => ["finance", "all"].includes(h.metadata.team))).toBe(true);
    expect(JSON.stringify(hits)).not.toContain("Salary Bands");
  });

  test("hr can find salary bands; general cannot", async () => {
    const hr = await searchAs("hr", "salary bands band C salary range");
    expect(hr[0].metadata.title).toBe("Salary Bands");
    const general = await searchAs("general", "salary bands band C salary range");
    expect(general.every((h) => h.metadata.team === "all")).toBe(true);
  });

  test("only the latest Leave Policy version is searchable", async () => {
    const hits = await searchAs("hr", "how many days of annual leave");
    const leave = hits.filter((h) => h.metadata.doc_id === "HR-001");
    expect(leave.length).toBeGreaterThan(0);
    expect(leave.every((h) => h.metadata.version === 2)).toBe(true);
  });

  test("A2: restricted and made-up chunk ids both return null", async () => {
    const restricted = await store.getChunk("HR-002-v1-band-structure", teamsVisibleTo("finance"));
    const missing = await store.getChunk("MADE-UP-v9-nothing", teamsVisibleTo("finance"));
    expect(restricted).toBeNull();
    expect(missing).toBeNull();
    expect((await store.getChunk("HR-002-v1-band-structure", teamsVisibleTo("hr"))).text).toContain("90,000");
  });

  test("list_sources counts match the answer key (general 5, finance 8, hr 8)", async () => {
    expect(await store.listDocuments(teamsVisibleTo("general"))).toHaveLength(5);
    expect(await store.listDocuments(teamsVisibleTo("finance"))).toHaveLength(8);
    expect(await store.listDocuments(teamsVisibleTo("hr"))).toHaveLength(8);
  });
});

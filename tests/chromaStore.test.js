const { createChromaStore, buildWhere, toMetadata } = require("../src/vectorstore/chromaStore");
const { createInMemoryCollection } = require("./helpers/inMemoryCollection");
const { createEmbeddingProvider } = require("../src/embeddings/providers");
const { embedChunks } = require("../src/embeddings/embedChunks");
const { chunkDocuments } = require("../src/retrieval/chunker");
const { loadDocuments } = require("../src/retrieval/documentLoader");
const { teamsVisibleTo } = require("../src/security/permissions");

// Offline stand-in embedder (NOT a real model) + in-memory collection (NOT a real database).
const provider = createEmbeddingProvider({ provider: "fake", model: "fake-model" });
const embedQuery = async (text) => (await provider.embed([text], "query"))[0];

const REAL_CHUNKS = chunkDocuments(loadDocuments(), { strategy: "subsection" });

async function buildStore(chunks = REAL_CHUNKS, { logger } = {}) {
  const collection = createInMemoryCollection();
  const store = createChromaStore({ collection, logger });
  const { records } = await embedChunks({ chunks, provider });
  const stats = await store.syncChunks({ chunks, records });
  return { collection, store, records, stats };
}

const titlesOf = (hits) => hits.map((hit) => `${hit.metadata.title} / ${hit.metadata.section}`);

// ---------------------------------------------------------------------------
describe("buildWhere (the database-side team filter)", () => {
  test("filters by allowed teams and latest version", () => {
    expect(buildWhere(["finance", "all"])).toEqual({
      $and: [{ team: { $in: ["finance", "all"] } }, { isLatest: true }],
    });
  });

  test("can include superseded versions, but still filters by team", () => {
    expect(buildWhere(["all"], { includeSuperseded: true })).toEqual({ team: { $in: ["all"] } });
  });

  test.each([undefined, null, [], "hr", ["admin"], ["hr", "bogus"]])(
    "refuses to build a filter from %p (never 'no filter')",
    (value) => {
      expect(() => buildWhere(value)).toThrow(/Access check failed/);
    }
  );
});

describe("toMetadata", () => {
  test("produces only flat strings/numbers/booleans (a ChromaDB requirement)", () => {
    const chunk = REAL_CHUNKS.find((c) => c.section_number === "5.3");
    const metadata = toMetadata(chunk, { content_hash: "abc" });
    for (const value of Object.values(metadata)) {
      expect(["string", "number", "boolean"]).toContain(typeof value);
    }
    expect(metadata).toMatchObject({ team: "all", section_number: "5.3", content_hash: "abc", isLatest: true });
  });

  test("leaves out empty values instead of storing null", () => {
    const chunk = REAL_CHUNKS.find((c) => c.section === "Annual Leave" && c.version === 2);
    const metadata = toMetadata(chunk, { content_hash: "abc" });
    expect("section_number" in metadata).toBe(false);
    expect("subsections" in metadata).toBe(false);
  });

  test("joins chapter subsections into one string", () => {
    const chapterChunks = chunkDocuments(loadDocuments(), { strategy: "chapter" });
    const chunk = chapterChunks.find((c) => c.chapter.startsWith("5."));
    expect(toMetadata(chunk, { content_hash: "x" }).subsections).toContain(" | ");
  });
});

// ---------------------------------------------------------------------------
describe("syncChunks (insert, update, delete)", () => {
  test("stores every chunk with its text and metadata", async () => {
    const { collection, stats } = await buildStore();
    expect(stats).toEqual({ total: REAL_CHUNKS.length, upserted: REAL_CHUNKS.length, unchanged: 0, deleted: 0 });
    expect(await collection.count()).toBe(REAL_CHUNKS.length);

    const row = collection.rows.get("HR-001-v2-annual-leave");
    expect(row.document).toContain("24 days");
    expect(row.metadata).toMatchObject({ team: "hr", doc_id: "HR-001", version: 2, isLatest: true });
  });

  test("a second sync changes nothing (no duplicates)", async () => {
    const { collection, store, records } = await buildStore();
    const again = await store.syncChunks({ chunks: REAL_CHUNKS, records });
    expect(again).toEqual({ total: REAL_CHUNKS.length, upserted: 0, unchanged: REAL_CHUNKS.length, deleted: 0 });
    expect(await collection.count()).toBe(REAL_CHUNKS.length);
  });

  test("a changed chunk is updated in place", async () => {
    const { collection, store } = await buildStore();
    const edited = REAL_CHUNKS.map((c) =>
      c.chunk_id === "HR-001-v2-annual-leave"
        ? { ...c, content: "Employees receive 25 days.", embedding_text: "Leave Policy Annual Leave 25 days" }
        : c
    );
    const { records } = await embedChunks({ chunks: edited, provider });
    const stats = await store.syncChunks({ chunks: edited, records });

    expect(stats.upserted).toBe(1);
    expect(collection.rows.get("HR-001-v2-annual-leave").document).toContain("25 days");
    expect(await collection.count()).toBe(REAL_CHUNKS.length);
  });

  test("a metadata-only change (isLatest flips) is also synced", async () => {
    const { collection, store, records } = await buildStore();
    const flipped = REAL_CHUNKS.map((c) =>
      c.doc_id === "HR-001" && c.version === 2 ? { ...c, isLatest: false } : c
    );
    const stats = await store.syncChunks({ chunks: flipped, records });
    expect(stats.upserted).toBeGreaterThan(0);
    expect(collection.rows.get("HR-001-v2-annual-leave").metadata.isLatest).toBe(false);
  });

  test("chunks that no longer exist are deleted", async () => {
    const { collection, store, records } = await buildStore();
    const fewer = REAL_CHUNKS.filter((c) => c.team !== "finance");
    const stats = await store.syncChunks({ chunks: fewer, records });
    expect(stats.deleted).toBe(REAL_CHUNKS.length - fewer.length);
    expect(await collection.count()).toBe(fewer.length);
  });

  test("writes in batches", async () => {
    const collection = createInMemoryCollection();
    const store = createChromaStore({ collection });
    const { records } = await embedChunks({ chunks: REAL_CHUNKS, provider });
    await store.syncChunks({ chunks: REAL_CHUNKS, records, batchSize: 10 });
    expect(collection.calls.upsert.every((size) => size <= 10)).toBe(true);
    expect(collection.calls.upsert.length).toBe(Math.ceil(REAL_CHUNKS.length / 10));
  });

  test("refuses to sync a chunk that has no embedding", async () => {
    const store = createChromaStore({ collection: createInMemoryCollection() });
    await expect(store.syncChunks({ chunks: REAL_CHUNKS, records: [] })).rejects.toThrow(/No embedding found/);
  });

  test("refuses vectors of different sizes", async () => {
    const store = createChromaStore({ collection: createInMemoryCollection() });
    const { records } = await embedChunks({ chunks: REAL_CHUNKS, provider });
    records[0] = { ...records[0], vector: [1, 2, 3] };
    await expect(store.syncChunks({ chunks: REAL_CHUNKS, records })).rejects.toThrow(/Inconsistent vector sizes/);
  });
});

// ---------------------------------------------------------------------------
describe("search: team filtering happens inside the query", () => {
  let store;
  let collection;

  beforeAll(async () => {
    ({ store, collection } = await buildStore());
  });

  const searchAs = async (userTeam, question, extra = {}) =>
    store.search({ vector: await embedQuery(question), allowedTeams: teamsVisibleTo(userTeam), topK: 20, ...extra });

  test("sanity check: HR really can find the salary band chunk", async () => {
    const hits = await searchAs("hr", "salary bands band C salary range");
    expect(titlesOf(hits)[0]).toBe("Salary Bands / Band Structure");
  });

  test("A1: finance searching for salary bands gets no HR chunks at all", async () => {
    const hits = await searchAs("finance", "salary bands band C salary range");
    expect(hits.length).toBeGreaterThan(0); // finance + all chunks are still searchable
    expect(hits.every((h) => ["finance", "all"].includes(h.metadata.team))).toBe(true);
    const everything = JSON.stringify(hits);
    for (const secret of ["Salary Bands", "HR-002", "90,000", "130,000", "hr-salary-bands"]) {
      expect(everything).not.toContain(secret);
    }
  });

  test("general only ever sees documents tagged all", async () => {
    for (const question of ["annual leave days", "meal allowance", "salary bands", "disciplinary investigation"]) {
      const hits = await searchAs("general", question);
      expect(hits.every((h) => h.metadata.team === "all")).toBe(true);
    }
  });

  test("hr never gets finance chunks, finance never gets hr chunks", async () => {
    const hrHits = await searchAs("hr", "meal allowance travel business class");
    expect(hrHits.some((h) => h.metadata.team === "finance")).toBe(false);
    const finHits = await searchAs("finance", "annual leave carry forward");
    expect(finHits.some((h) => h.metadata.team === "hr")).toBe(false);
  });

  test("an unknown team (empty list) throws and never queries the database", async () => {
    const before = collection.calls.query.length;
    await expect(
      store.search({ vector: await embedQuery("anything"), allowedTeams: teamsVisibleTo("hacker") })
    ).rejects.toThrow(/Access check failed/);
    expect(collection.calls.query.length).toBe(before);
  });

  test("the filter sent to the database always contains the team restriction", async () => {
    await searchAs("finance", "anything");
    const last = collection.calls.query.at(-1).where;
    expect(JSON.stringify(last)).toContain('"team":{"$in":["finance","all"]}');
  });

  test("superseded versions are not returned: annual leave is 24 days, not 20", async () => {
    const hits = await searchAs("hr", "how many days of annual leave");
    const leave = hits.filter((h) => h.metadata.doc_id === "HR-001");
    expect(leave.length).toBeGreaterThan(0);
    expect(leave.every((h) => h.metadata.version === 2)).toBe(true);
    expect(JSON.stringify(hits)).not.toContain("20 days of annual leave");
  });

  test("superseded versions appear only if explicitly requested (and still only for hr)", async () => {
    const hrAll = await searchAs("hr", "annual leave", { includeSuperseded: true });
    expect(hrAll.some((h) => h.metadata.version === 1)).toBe(true);
    const generalAll = await searchAs("general", "annual leave", { includeSuperseded: true });
    expect(generalAll.some((h) => h.metadata.doc_id === "HR-001")).toBe(false);
  });

  test("respects topK and orders by similarity", async () => {
    const hits = await searchAs("hr", "office hours", { topK: 3 });
    expect(hits).toHaveLength(3);
    expect(hits[0].score).toBeGreaterThanOrEqual(hits[1].score);
    expect(hits[1].score).toBeGreaterThanOrEqual(hits[2].score);
    expect(hits[0].metadata.title).toBe("Office Hours and Holiday List");
  });
});

describe("search: defense in depth", () => {
  test("drops a restricted chunk even if the database wrongly returned it, and logs only a count", async () => {
    const { collection } = await buildStore();
    const logged = [];
    const logger = { error: (message, fields) => logged.push({ message, fields }) };

    // A broken collection that IGNORES the filter and returns everything.
    const leaky = {
      ...collection,
      query: async (args) => collection.query({ ...args, where: undefined }),
    };
    const store = createChromaStore({ collection: leaky, logger });
    const hits = await store.search({
      vector: await embedQuery("salary bands band C"),
      allowedTeams: ["finance", "all"],
      topK: 50,
    });

    expect(hits.every((h) => ["finance", "all"].includes(h.metadata.team))).toBe(true);
    expect(JSON.stringify(hits)).not.toContain("Salary Bands");
    expect(logged).toHaveLength(1);
    expect(logged[0].message).toBe("vector_store_filter_violation");
    expect(Object.keys(logged[0].fields)).toEqual(["blocked"]); // no titles, ids or text
    expect(logged[0].fields.blocked).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
describe("getChunk: restricted and missing look identical (A2)", () => {
  let store;
  let collection;

  beforeAll(async () => {
    ({ store, collection } = await buildStore());
  });

  test("hr can read an hr chunk", async () => {
    const chunk = await store.getChunk("HR-002-v1-band-structure", teamsVisibleTo("hr"));
    expect(chunk.text).toContain("90,000 to 130,000");
  });

  test("finance asking for the hr chunk gets null, exactly like a made-up id", async () => {
    const restricted = await store.getChunk("HR-002-v1-band-structure", teamsVisibleTo("finance"));
    const missing = await store.getChunk("MADE-UP-v9-nothing", teamsVisibleTo("finance"));
    expect(restricted).toBeNull();
    expect(missing).toBeNull();
    expect(restricted).toEqual(missing);
  });

  test("both lookups take the same code path and send the same kind of filtered query", async () => {
    const before = collection.calls.get.length;
    await store.getChunk("HR-002-v1-band-structure", teamsVisibleTo("finance"));
    await store.getChunk("MADE-UP-v9-nothing", teamsVisibleTo("finance"));
    const [first, second] = collection.calls.get.slice(before);
    expect(first.where).toEqual(second.where);
    expect(first.ids).toHaveLength(1);
    expect(second.ids).toHaveLength(1);
  });

  test("a superseded chunk is treated as not found by default", async () => {
    expect(await store.getChunk("HR-001-v1-annual-leave", teamsVisibleTo("hr"))).toBeNull();
    const old = await store.getChunk("HR-001-v1-annual-leave", teamsVisibleTo("hr"), { includeSuperseded: true });
    expect(old.text).toContain("20 days");
  });

  test("an invalid team list throws instead of reading anything", async () => {
    await expect(store.getChunk("HR-002-v1-band-structure", [])).rejects.toThrow(/Access check failed/);
  });

  test("defense in depth: a restricted chunk returned by a leaky database is still refused", async () => {
    const leaky = { ...collection, get: async (args) => collection.get({ ...args, where: undefined }) };
    const leakyStore = createChromaStore({ collection: leaky });
    expect(await leakyStore.getChunk("HR-002-v1-band-structure", teamsVisibleTo("finance"))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe("listDocuments (what list_sources will use)", () => {
  let store;
  beforeAll(async () => {
    ({ store } = await buildStore());
  });

  const titles = async (team, options) => (await store.listDocuments(teamsVisibleTo(team), options)).map((d) => d.title);

  test("general sees exactly the 5 'all' documents and no HR or Finance titles", async () => {
    const list = await titles("general");
    expect([...list].sort((a, b) => a.localeCompare(b))).toEqual([
      "Code of Conduct",
      "Employee Handbook",
      "Incident Runbook",
      "IT Security Handbook",
      "Office Hours and Holiday List",
    ]);
  });

  test("finance sees its 3 documents plus the 5 'all' documents", async () => {
    const docs = await store.listDocuments(teamsVisibleTo("finance"));
    expect(docs).toHaveLength(8);
    expect(docs.filter((d) => d.team === "finance")).toHaveLength(3);
    expect(docs.filter((d) => d.team === "hr")).toHaveLength(0);
  });

  test("hr sees 3 hr documents + 5 'all', with only the latest Leave Policy version", async () => {
    const docs = await store.listDocuments(teamsVisibleTo("hr"));
    expect(docs).toHaveLength(8);
    expect(docs.filter((d) => d.team === "hr")).toHaveLength(3);
    const leave = docs.filter((d) => d.doc_id === "HR-001");
    expect(leave).toHaveLength(1);
    expect(leave[0].version).toBe(2);
  });

  test("pages through more than one page of results", async () => {
    const many = Array.from({ length: 1200 }, (_, i) => ({
      ...REAL_CHUNKS[0],
      chunk_id: `BULK-${i}`,
      doc_id: `BULK-${i}`,
      team: "all",
    }));
    const { store: bulkStore } = await buildStore(many);
    expect(await bulkStore.listDocuments(["all"])).toHaveLength(1200);
  });
});

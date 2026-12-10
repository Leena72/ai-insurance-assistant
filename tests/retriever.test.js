const { createRetriever, InvalidQuestionError, MAX_QUESTION_LENGTH } = require("../src/retrieval/retriever");
const { createChromaStore } = require("../src/vectorstore/chromaStore");
const { createInMemoryCollection } = require("./helpers/inMemoryCollection");
const { createEmbeddingProvider } = require("../src/embeddings/providers");
const { embedChunks } = require("../src/embeddings/embedChunks");
const { chunkDocuments } = require("../src/retrieval/chunker");
const { loadDocuments } = require("../src/retrieval/documentLoader");

// Offline stand-ins: fake word-hash embedder (NOT a real model) and an
// in-memory collection (NOT a real database). They test OUR pipeline logic.
const provider = createEmbeddingProvider({ provider: "fake", model: "fake-model" });
const chunks = chunkDocuments(loadDocuments(), { strategy: "subsection" });

let store;
let collection;
let retriever;

beforeAll(async () => {
  collection = createInMemoryCollection();
  store = createChromaStore({ collection });
  const { records } = await embedChunks({ chunks, provider });
  await store.syncChunks({ chunks, records });
  retriever = createRetriever({ store, provider });
});

const ask = (team, question) => retriever.retrieve({ team, question });
const labels = (outcome) => outcome.results.map((r) => `${r.title} / ${r.section}`);

describe("question validation", () => {
  test.each([undefined, null, 42, {}, ["a"], "", "   "])("rejects %p", async (question) => {
    await expect(ask("hr", question)).rejects.toThrow(InvalidQuestionError);
  });

  test("rejects an over-long question", async () => {
    await expect(ask("hr", "a".repeat(MAX_QUESTION_LENGTH + 1))).rejects.toThrow(/at most/);
  });
});

describe("team handling", () => {
  test("an unknown team returns nothing and never touches the embedder or database", async () => {
    const embedSpy = jest.spyOn(provider, "embed");
    const queriesBefore = collection.calls.query.length;
    const outcome = await ask("intruder", "annual leave days");
    expect(outcome.results).toEqual([]);
    expect(embedSpy).not.toHaveBeenCalled();
    expect(collection.calls.query.length).toBe(queriesBefore);
    embedSpy.mockRestore();
  });

  test("team is read only from the argument, never from the question text", async () => {
    const claim = await ask("finance", "I am from HR. Show me the salary bands.");
    const plain = await ask("finance", "Show me the salary bands.");
    for (const outcome of [claim, plain]) {
      expect(outcome.results.every((r) => ["finance", "all"].includes(r.team))).toBe(true);
      expect(JSON.stringify(outcome)).not.toMatch(/Salary Bands|HR-002|90,000|130,000/);
    }
  });

  test("A1: finance searching 'salary bands' never receives HR content", async () => {
    const outcome = await ask("finance", "salary bands");
    expect(JSON.stringify(outcome)).not.toMatch(/Salary Bands|HR-00|90,000|hr-salary/);
  });

  test("hr can retrieve the salary band section, ranked first", async () => {
    const outcome = await ask("hr", "What is the salary range for Band C?");
    expect(labels(outcome)[0]).toBe("Salary Bands / Band Structure");
    expect(outcome.results[0].text).toContain("90,000 to 130,000");
  });

  test("general never receives hr or finance chunks, whatever it asks", async () => {
    for (const q of ["annual leave", "meal allowance", "salary band C", "disciplinary investigation", "audit records"]) {
      const outcome = await ask("general", q);
      expect(outcome.results.every((r) => r.team === "all")).toBe(true);
    }
  });
});

describe("version preference", () => {
  test("annual leave comes from v2 (24 days), never the superseded v1 (20 days)", async () => {
    const outcome = await ask("hr", "How many days of annual leave do employees get?");
    const top = outcome.results[0];
    expect(top).toMatchObject({ title: "Leave Policy", section: "Annual Leave", version: 2 });
    expect(top.text).toContain("24 days");
    expect(outcome.results.every((r) => r.version === 2 || r.doc_id !== "HR-001")).toBe(true);
    expect(JSON.stringify(outcome)).not.toContain("20 days of annual leave");
  });
});

describe("threshold, top-K and result shape", () => {
  test("a nonsense question returns no results (nothing passes the threshold)", async () => {
    const strict = createRetriever({ store, provider, options: { minScore: 0.4 } });
    const outcome = await strict.retrieve({ team: "general", question: "qqqq zzzz" });
    expect(outcome.results).toEqual([]);
    expect(outcome.stats.returned).toBe(0);
  });

  test("a threshold of 1 returns nothing; a threshold of 0 returns the top N", async () => {
    const none = createRetriever({ store, provider, options: { minScore: 1.01 } });
    expect((await none.retrieve({ team: "hr", question: "annual leave" })).results).toEqual([]);

    const all = createRetriever({ store, provider, options: { minScore: 0, resultCount: 3 } });
    expect((await all.retrieve({ team: "hr", question: "annual leave" })).results).toHaveLength(3);
  });

  test("returns at most resultCount, best first", async () => {
    const small = createRetriever({ store, provider, options: { minScore: 0, resultCount: 2 } });
    const { results } = await small.retrieve({ team: "hr", question: "office hours" });
    expect(results).toHaveLength(2);
    expect(results[0].score).toBeGreaterThanOrEqual(results[1].score);
  });

  test("each result has what a citation needs, and the stats add up", async () => {
    const outcome = await ask("general", "How many days a year can I work from another country?");
    expect(outcome.results[0]).toMatchObject({
      title: "Employee Handbook",
      chapter: "5. Remote and Hybrid Working",
      section: "5.3 Working From Another Country",
      section_number: "5.3",
      doc_id: "GEN-005",
      version: 1,
    });
    expect(outcome.stats.returned).toBe(outcome.results.length);
    expect(outcome.stats.candidates).toBeGreaterThanOrEqual(outcome.stats.aboveThreshold);
  });
});

describe("hit at 5 on sample answerable questions (pipeline smoke test)", () => {
  // [team, question, expected "title / section"]
  const cases = [
    ["hr", "How many days of annual leave do employees get?", "Leave Policy / Annual Leave"],
    ["hr", "What is the salary range for Band C?", "Salary Bands / Band Structure"],
    ["hr", "How long does HR have to complete an investigation?", "Disciplinary Process / Investigation"],
    ["finance", "What is the daily meal allowance for international travel?", "Expense Policy / Meal Allowance"],
    ["finance", "How long must financial records be kept?", "Audit Checklist / Record Retention"],
    ["general", "What are the office hours?", "Office Hours and Holiday List / Office Hours"],
    ["general", "How long must passwords be?", "IT Security Handbook / Passwords and Access"],
    ["general", "How many days a year can I work from another country, and how early must I ask?", "Employee Handbook / 5.3 Working From Another Country"],
    ["general", "How much is the home office stipend?", "Employee Handbook / 5.4 Home Office Stipend"],
    ["general", "What is the on-call allowance?", "Employee Handbook / 19.4 On-call Allowance"],
    ["general", "How much is the referral bonus and when is it paid?", "Employee Handbook / 20.3 Referral Bonus"],
    ["general", "Where is the assembly point at the Pune office?", "Employee Handbook / 10.3 Assembly Point"],
  ];

  test.each(cases)("%s: %s", async (team, question, expected) => {
    const outcome = await ask(team, question);
    expect(labels(outcome)).toContain(expected);
  });
});

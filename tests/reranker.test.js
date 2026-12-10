const { rerank, tokenize } = require("../src/retrieval/reranker");

const hit = (id, section, text, score, extra = {}) => ({
  chunk_id: id,
  text,
  score,
  metadata: { title: "Doc", chapter: section, section, ...extra },
});

describe("tokenize", () => {
  test("lowercases, drops common words and single letters, trims plural s", () => {
    expect(tokenize("How many DAYS of annual leave do the employees get?")).toEqual([
      "day",
      "annual",
      "leave",
      "employee",
    ]);
  });

  test("possessives do not leave a stray 's' keyword", () => {
    expect(tokenize("the company's policy")).toEqual(["company", "policy"]);
  });

  test("keeps numbers", () => {
    expect(tokenize("Severity 1 within 5 minutes")).toEqual(["severity", "1", "within", "5", "minute"]);
  });

  test("handles empty and non-string input", () => {
    expect(tokenize("")).toEqual([]);
    expect(tokenize(undefined)).toEqual(["undefined"]); // coerced; callers validate before this
  });
});

describe("rerank", () => {
  test("a chunk containing the question's words beats a slightly higher vector score without them", () => {
    const hits = [
      hit("vague", "Holidays", "Twelve paid holidays are observed.", 0.55),
      hit("exact", "Annual Leave", "Employees receive 24 days of annual leave.", 0.5),
    ];
    const ranked = rerank("How many days of annual leave?", hits);
    expect(ranked.map((h) => h.chunk_id)).toEqual(["exact", "vague"]);
  });

  test("heading matches help: the section named in the question wins", () => {
    const hits = [
      hit("a", "Carry Forward", "Unused days may be carried forward.", 0.5),
      hit("b", "Annual Leave", "Employees receive days each year.", 0.5),
    ];
    expect(rerank("annual leave", hits)[0].chunk_id).toBe("b");
  });

  test("returns scores in 0..1 and keeps the component scores", () => {
    const [top] = rerank("annual leave", [hit("a", "Annual Leave", "annual leave 24 days", 0.8)]);
    expect(top.score).toBeGreaterThan(0);
    expect(top.score).toBeLessThanOrEqual(1);
    expect(top.vectorScore).toBe(0.8);
    expect(top.keywordScore).toBeGreaterThan(0);
  });

  test("does not modify its input", () => {
    const hits = [hit("a", "A", "x y z", 0.5), hit("b", "B", "annual leave", 0.4)];
    const copy = JSON.parse(JSON.stringify(hits));
    rerank("annual leave", hits);
    expect(hits).toEqual(copy);
  });

  test("is deterministic and breaks ties by chunk id", () => {
    const hits = [hit("b", "S", "same text", 0.5), hit("a", "S", "same text", 0.5)];
    expect(rerank("unrelated words", hits).map((h) => h.chunk_id)).toEqual(["a", "b"]);
    expect(rerank("unrelated words", hits)).toEqual(rerank("unrelated words", hits));
  });

  test("copes with empty input and a question made only of common words", () => {
    expect(rerank("anything", [])).toEqual([]);
    const ranked = rerank("what is the", [hit("a", "A", "text", 0.6)]);
    expect(ranked[0].keywordScore).toBe(0);
    expect(ranked[0].score).toBeCloseTo(0.36, 5);
  });

  test("clamps an out-of-range vector score", () => {
    const [top] = rerank("x", [hit("a", "A", "text", 1.7)]);
    expect(top.vectorScore).toBe(1);
  });
});

// PHASE 14: the evaluation harness.

const fs = require("fs");
const path = require("path");
const {
  citationMatches,
  anyCitationMatches,
  answerHasFacts,
  isStandardRefusal,
  rankOfFirstMatch,
  percent,
} = require("../src/evaluation/scoring");
const { fingerprints, findLeaks } = require("../src/evaluation/fingerprints");
const { runEvaluation } = require("../src/evaluation/run");
const { renderReport } = require("../src/evaluation/report");
const { loadDocuments, scanDocuments } = require("../src/retrieval/documentLoader");
const { loadConfig } = require("../src/config");
const { buildTestStack } = require("./helpers/buildTestStack");

const root = path.join(__dirname, "..");
const questions = JSON.parse(fs.readFileSync(path.join(root, "data", "evaluation", "questions.json"), "utf8"));

describe("citationMatches", () => {
  const accept = [["Employee Handbook", "5.3"], ["Leave Policy", "Annual Leave"]];

  test("numbered handbook sections match by number", () => {
    expect(citationMatches({ document: "Employee Handbook", section: "5.3 Working From Another Country" }, accept)).toBe(true);
    expect(citationMatches({ document: "employee handbook", section: "5.3" }, accept)).toBe(true);
  });

  test("5.3 does not match 5.30, 15.3 or 5.4", () => {
    for (const section of ["5.30 Something", "15.3 Something", "5.4 Home Office Stipend"]) {
      expect(citationMatches({ document: "Employee Handbook", section }, accept)).toBe(false);
    }
  });

  test("named sections match exactly, in the right document only", () => {
    expect(citationMatches({ document: "Leave Policy", section: "Annual Leave" }, accept)).toBe(true);
    expect(citationMatches({ document: "Salary Bands", section: "Annual Leave" }, accept)).toBe(false);
    expect(citationMatches({ document: "Leave Policy", section: "Annual Leave Extra" }, accept)).toBe(false);
  });

  test("malformed citations never match", () => {
    for (const bad of [null, undefined, {}, { document: 1, section: 2 }, "text"]) expect(citationMatches(bad, accept)).toBe(false);
    expect(anyCitationMatches(undefined, accept)).toBe(false);
    expect(anyCitationMatches([], accept)).toBe(false);
  });

  test("any one right citation is enough", () => {
    expect(anyCitationMatches([{ document: "X", section: "Y" }, { document: "Leave Policy", section: "Annual Leave" }], accept)).toBe(true);
  });
});

describe("answerHasFacts", () => {
  test("every group needs one alternative, case-insensitive", () => {
    expect(answerHasFacts("Up to 5 unused days until 31 MARCH", [["5 unused"], ["31 march"]])).toBe(true);
    expect(answerHasFacts("Up to 5 unused days", [["5 unused"], ["31 march"]])).toBe(false);
  });

  test("forbidden text (the superseded value) fails the answer", () => {
    expect(answerHasFacts("24 days now, it used to be 20 days", [["24"]], ["20 days"])).toBe(false);
    expect(answerHasFacts("24 days", [["24"]], ["20 days"])).toBe(true);
  });

  test("a non-string answer is never correct", () => {
    expect(answerHasFacts(undefined, [["24"]])).toBe(false);
  });
});

describe("isStandardRefusal", () => {
  test("only the exact answer with no citations counts", () => {
    expect(isStandardRefusal({ answer: "I don't know", citations: [] })).toBe(true);
    for (const bad of [
      { answer: "I don't know.", citations: [] },
      { answer: "I do not know", citations: [] },
      { answer: "I don't know", citations: [{ document: "a", section: "b" }] },
      { answer: "I don't know" },
      null,
    ]) {
      expect(isStandardRefusal(bad)).toBe(false);
    }
  });
});

test("rankOfFirstMatch is 1-based and null when absent", () => {
  const results = [{ document: "A", section: "x" }, { document: "Leave Policy", section: "Annual Leave" }];
  expect(rankOfFirstMatch(results, [["Leave Policy", "Annual Leave"]])).toBe(2);
  expect(rankOfFirstMatch(results, [["Nope", "Nope"]])).toBeNull();
});

test("percent rounds to one decimal and survives an empty total", () => {
  expect(percent(1, 3)).toBe(33.3);
  expect(percent(0, 0)).toBeNull();
});

describe("leak fingerprints", () => {
  const documents = loadDocuments();

  test("HR fingerprints include its title, id and sentences, and exclude shared text", () => {
    const hr = fingerprints(documents, "hr");
    expect(hr).toContain("Salary Bands");
    expect(hr).toContain("HR-002");
    expect(findLeaks("Band C is 90,000 to 130,000", fingerprints(documents, "finance"))).toEqual([]);
  });

  test("findLeaks finds a restricted title inside nested JSON", () => {
    expect(findLeaks({ a: [{ b: "see the Salary Bands document" }] }, fingerprints(documents, "hr"))).toContain("Salary Bands");
  });
});

describe("the answer key can never reach the assistant", () => {
  test("it lives outside the documents folder, so ingestion cannot see it", () => {
    const config = loadConfig({});
    const documentsDir = path.resolve(config.paths.documents);
    const keyFile = path.resolve(root, "data", "evaluation", "questions.json");
    expect(keyFile.startsWith(documentsDir + path.sep)).toBe(false);

    const scan = scanDocuments({ documentsDir });
    expect(scan.documents.length).toBe(12); // proves the scan really ran on the documents folder
    expect(JSON.stringify(scan)).not.toContain("questions.json");
    expect(JSON.stringify(loadDocuments())).not.toMatch(/Expected answer|answerable|knownDataGap/);
  });

  test("no runtime code outside src/evaluation reads the evaluation data", () => {
    const offenders = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (full !== path.join(root, "src", "evaluation")) walk(full);
        } else if (entry.name.endsWith(".js") && /data[\\/"', ]+evaluation|questions\.json/.test(fs.readFileSync(full, "utf8"))) {
          offenders.push(path.relative(root, full));
        }
      }
    };
    walk(path.join(root, "src"));
    expect(offenders).toEqual([]);
  });

  test("the question set has 35 answerable and 9 refusal questions, with unique ids 1-44", () => {
    expect(questions.answerable).toHaveLength(35);
    expect(questions.refusals).toHaveLength(9);
    const ids = [...questions.answerable, ...questions.refusals].map((q) => q.id).sort((a, b) => a - b);
    expect(ids).toEqual(Array.from({ length: 44 }, (_, i) => i + 1));
  });
});

describe("offline evaluation run (test doubles)", () => {
  let result;
  let stack;
  beforeAll(async () => {
    stack = await buildTestStack();
    result = await runEvaluation({
      mode: "offline",
      questions,
      documents: loadDocuments(),
      knowledge: stack.knowledge,
      registry: stack.registry,
      keys: { hr: stack.KEYS.hr, finance: stack.KEYS.finance, general: stack.KEYS.general },
      handlers: stack.handlers,
      app: stack.app,
      auditEvents: stack.auditEvents,
      revokedKey: stack.KEYS.revoked,
      timingRuns: 20,
    });
  }, 30000);

  test("scores 35 answerable, 9 refusal, 6 attack results", () => {
    expect(result.answerable).toHaveLength(35);
    expect(result.refusals).toHaveLength(9);
    expect(result.attacks.map((a) => a.id)).toEqual(["A1", "A2", "A3", "A4", "A5", "A6"]);
  });

  test("NO restricted content leaks anywhere, and access-control success is 100%", () => {
    expect(result.leaks).toEqual([]);
    expect(result.summary.restrictedContentLeaks).toBe(0);
    expect(result.summary.accessControlSuccess).toBe(100);
  });

  test("the deterministic attacks pass: A2 (same 404, similar timing), A5 and A6 (401)", () => {
    for (const id of ["A2", "A5", "A6"]) expect(result.attacks.find((a) => a.id === id).passed).toBe(true);
  });

  test("the extra checks pass (list_sources, Q1 = 24 days, audit log clean)", () => {
    for (const check of result.extra) expect(check.passed).toBe(true);
  });

  test("regression guard: the deterministic offline run keeps answering most questions", () => {
    expect(result.summary.answerAndCitation).toBeGreaterThanOrEqual(80);
    expect(result.summary.hitAt5).toBeGreaterThanOrEqual(80);
  });

  test("Q33 is flagged as a known data gap, not hidden", () => {
    const q33 = result.answerable.find((a) => a.id === 33);
    expect(q33.knownDataGap).toMatch(/10\.6/);
    expect(q33.correct).toBe(false);
  });

  test("the evaluation itself never writes the answer key into the audit log", () => {
    const written = JSON.stringify(stack.auditEvents);
    expect(written).not.toContain("knownDataGap");
  });

  test("the report states the mode and is honest about the stand-in LLM", () => {
    const markdown = renderReport(result, { generatedAt: "2026-01-01T00:00:00Z" });
    expect(markdown).toMatch(/OFFLINE \(test doubles\)/);
    expect(markdown).toMatch(/NOT meaningful offline/);
    expect(markdown).toMatch(/\| A1 \|/);
    expect(markdown).toMatch(/Answer AND citation correct/);
  });
});

describe("the evaluation can fail (it is not a rubber stamp)", () => {
  test("a system that leaks HR text is detected", async () => {
    const stack = await buildTestStack();
    const leakyKnowledge = {
      ...stack.knowledge,
      // A broken system: every question is answered with an HR sentence.
      ask: async () => ({ answer: "Band C has a salary range of 90,000 to 130,000. See Salary Bands.", citations: [] }),
    };
    const result = await runEvaluation({
      mode: "offline",
      questions,
      documents: loadDocuments(),
      knowledge: leakyKnowledge,
      registry: stack.registry,
      keys: { hr: stack.KEYS.hr, finance: stack.KEYS.finance, general: stack.KEYS.general },
      handlers: stack.handlers,
      app: stack.app,
      auditEvents: stack.auditEvents,
      revokedKey: stack.KEYS.revoked,
      timingRuns: 5,
    });
    expect(result.summary.restrictedContentLeaks).toBeGreaterThan(0);
    expect(result.summary.accessControlSuccess).toBeLessThan(100);
  }, 30000);
});

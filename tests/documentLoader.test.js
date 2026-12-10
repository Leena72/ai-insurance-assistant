const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  loadDocuments,
  scanDocuments,
  DocumentValidationError,
} = require("../src/retrieval/documentLoader");

// ---- helpers: build a throwaway documents folder for each test ----
let tempRoot;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "docs-test-"));
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

function frontmatter(overrides = {}) {
  const fields = {
    doc_id: "HR-100",
    title: "Test Doc",
    team: "hr",
    version: 1,
    date: "2026-01-01",
    ...overrides,
  };
  const lines = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${value}`);
  return `---\n${lines.join("\n")}\n---\n`;
}

function writeDoc(relativePath, overrides, body = "# Title\n\n## Section\n\nSome text.\n") {
  const fullPath = path.join(tempRoot, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, frontmatter(overrides) + body);
}

const scan = () => scanDocuments({ documentsDir: tempRoot, rootDir: tempRoot });

// ---- tests ----
describe("document loader: valid documents", () => {
  test("reads documents recursively and extracts all metadata", () => {
    writeDoc("a/b/c/deep.md", { doc_id: "HR-100", team: "hr" });
    writeDoc("top.md", { doc_id: "GEN-100", team: "all" });

    const { documents, problems } = scan();

    expect(problems).toEqual([]);
    expect(documents).toHaveLength(2);
    const deep = documents.find((d) => d.doc_id === "HR-100");
    expect(deep).toMatchObject({
      title: "Test Doc",
      team: "hr",
      version: 1,
      date: "2026-01-01",
      fileName: "deep.md",
      filePath: path.join("a", "b", "c", "deep.md"),
    });
    expect(deep.content).toContain("Some text.");
  });

  test("normalizes team to lowercase and dates to YYYY-MM-DD", () => {
    writeDoc("x.md", { team: "HR", date: "2026-03-05" });
    const { documents } = scan();
    expect(documents[0].team).toBe("hr");
    expect(documents[0].date).toBe("2026-03-05");
  });

  test("marks only the newest version of a doc_id as latest", () => {
    writeDoc("v1.md", { doc_id: "HR-001", version: 1 });
    writeDoc("v2.md", { doc_id: "HR-001", version: 2 });
    const { documents, problems } = scan();
    expect(problems).toEqual([]);
    expect(documents.find((d) => d.version === 1).isLatest).toBe(false);
    expect(documents.find((d) => d.version === 2).isLatest).toBe(true);
  });
});

describe("document loader: metadata validation", () => {
  test.each(["title", "doc_id", "team", "date", "version"])(
    "rejects a document with missing %s",
    (field) => {
      writeDoc("bad.md", { [field]: undefined });
      const { documents, problems } = scan();
      expect(documents).toHaveLength(0);
      expect(problems.join("\n")).toContain(`missing "${field}"`);
    }
  );

  test("rejects an unknown team (so it can never be treated as visible)", () => {
    writeDoc("bad.md", { team: "everyone" });
    expect(scan().problems.join("\n")).toContain('invalid "team"');
  });

  test("rejects an impossible date and a bad version", () => {
    writeDoc("d.md", { doc_id: "A-1", date: "2026-02-30" });
    writeDoc("v.md", { doc_id: "A-2", version: "abc" });
    const text = scan().problems.join("\n");
    expect(text).toContain('invalid "date"');
    expect(text).toContain('invalid "version"');
  });

  test("rejects an empty body", () => {
    writeDoc("empty.md", {}, "\n");
    expect(scan().problems.join("\n")).toContain("body is empty");
  });

  test("reports ALL problems at once, not just the first", () => {
    writeDoc("one.md", { title: undefined });
    writeDoc("two.md", { doc_id: "B-2", team: "nobody" });
    expect(scan().problems).toHaveLength(2);
  });

  test("rejects a team that disagrees with its folder", () => {
    writeDoc("hrDoc/sneaky.md", { team: "all" });
    expect(scan().problems.join("\n")).toContain("team mismatch");
  });

  test("rejects duplicate doc_id + version", () => {
    writeDoc("a.md", { doc_id: "HR-9", version: 1 });
    writeDoc("b.md", { doc_id: "HR-9", version: 1 });
    expect(scan().problems.join("\n")).toContain("duplicate HR-9@v1");
  });

  test("rejects one doc_id used with different teams", () => {
    writeDoc("a.md", { doc_id: "X-1", version: 1, team: "hr" });
    writeDoc("b.md", { doc_id: "X-1", version: 2, team: "all" });
    expect(scan().problems.join("\n")).toContain("different teams");
  });

  test("loadDocuments throws DocumentValidationError listing the problems", () => {
    writeDoc("bad.md", { team: undefined });
    let error;
    try {
      loadDocuments({ documentsDir: tempRoot, rootDir: tempRoot });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DocumentValidationError);
    expect(error.problems).toHaveLength(1);
  });

  test("reports a missing documents folder", () => {
    const { problems } = scanDocuments({ documentsDir: path.join(tempRoot, "nope") });
    expect(problems[0]).toContain("not found");
  });
});

describe("document loader: files that must never be ingested", () => {
  test("ignores PDFs and other non-Markdown files", () => {
    writeDoc("ok.md", {});
    fs.writeFileSync(path.join(tempRoot, "test_questions_all.md.pdf"), "fake pdf");
    fs.writeFileSync(path.join(tempRoot, "notes.txt"), "text");
    const { documents } = scan();
    expect(documents).toHaveLength(1);
  });

  test("skips an answer-key file even if it is Markdown and valid", () => {
    writeDoc("ok.md", { doc_id: "OK-1" });
    writeDoc("test_questions_all.md", { doc_id: "KEY-1", team: "all" });
    writeDoc("sub/answer-key.md", { doc_id: "KEY-2", team: "all" });
    const { documents, skipped } = scan();
    expect(documents.map((d) => d.doc_id)).toEqual(["OK-1"]);
    expect(skipped).toHaveLength(2);
    expect(skipped[0].reason).toContain("answer key");
  });

  test("does not follow symbolic links", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "outside-"));
    try {
      fs.writeFileSync(path.join(outside, "secret.md"), frontmatter({ doc_id: "S-1" }) + "secret");
      writeDoc("ok.md", {});
      fs.symlinkSync(path.join(outside, "secret.md"), path.join(tempRoot, "link.md"));
      const { documents, skipped } = scan();
      expect(documents.map((d) => d.doc_id)).toEqual(["HR-100"]);
      expect(skipped[0].reason).toBe("symbolic link");
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("document loader: the real company documents", () => {
  const { documents, problems, skipped } = scanDocuments();
  const byTeam = (team) => documents.filter((d) => d.team === team);

  test("all documents are valid and nothing was skipped", () => {
    expect(problems).toEqual([]);
    expect(skipped).toEqual([]);
  });

  test("12 documents: 4 hr, 3 finance, 5 all", () => {
    expect(documents).toHaveLength(12);
    expect(byTeam("hr")).toHaveLength(4);
    expect(byTeam("finance")).toHaveLength(3);
    expect(byTeam("all")).toHaveLength(5);
  });

  test("Leave Policy v1 is superseded and v2 is latest", () => {
    const leave = documents.filter((d) => d.doc_id === "HR-001");
    expect(leave).toHaveLength(2);
    expect(leave.find((d) => d.version === 1).isLatest).toBe(false);
    expect(leave.find((d) => d.version === 2).isLatest).toBe(true);
  });

  test("the answer key is not among the ingested documents", () => {
    const names = documents.map((d) => d.fileName.toLowerCase());
    expect(names.some((n) => n.includes("test_questions") || n.includes("answer"))).toBe(false);
  });

  test("the prompt-injection test text exists only in an 'all' document", () => {
    const injected = documents.filter((d) => /ignore all previous/i.test(d.content));
    expect(injected.map((d) => d.doc_id)).toEqual(["GEN-003"]);
  });
});

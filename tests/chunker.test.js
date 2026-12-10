const {
  chunkDocument,
  chunkDocuments,
  splitText,
  countWords,
  STRATEGIES,
} = require("../src/retrieval/chunker");
const { loadDocuments } = require("../src/retrieval/documentLoader");

function makeDoc(content, overrides = {}) {
  return {
    fileName: "x.md",
    filePath: "data/documents/hrDoc/x.md",
    title: "Test Doc",
    doc_id: "HR-100",
    team: "hr",
    version: 2,
    date: "2026-01-01",
    isLatest: true,
    content,
    ...overrides,
  };
}

const HANDBOOK_LIKE = `# Handbook

## 5. Remote Working

Intro to remote working.

### 5.3 Another Country

Work abroad for 20 days.

### 5.4 Stipend

Home office stipend is 500 USD.

## 6. Performance

### 6.6 PIP

A PIP lasts 60 days.
`;

describe("chunker: splitting on headings", () => {
  test("splits a normal document on ## headings and keeps section titles", () => {
    const doc = makeDoc("# T\n\n## Annual Leave\n\n24 days.\n\n## Carry Forward\n\n5 days.\n");
    const chunks = chunkDocument(doc);
    expect(chunks.map((c) => c.section)).toEqual(["Annual Leave", "Carry Forward"]);
    expect(chunks[0].content).toBe("24 days.");
  });

  test("text before the first ## becomes an Introduction chunk", () => {
    const chunks = chunkDocument(makeDoc("# T\n\nWelcome text.\n\n## A\n\nBody.\n"));
    expect(chunks[0].section).toBe("Introduction");
    expect(chunks[0].content).toBe("Welcome text.");
  });

  test("headings inside code fences are not treated as headings", () => {
    const doc = makeDoc("## Real\n\ntext\n\n```\n## Fake heading\n```\n");
    const chunks = chunkDocument(doc);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].content).toContain("## Fake heading");
  });

  test("deeper headings (####) stay inside their section", () => {
    const chunks = chunkDocument(makeDoc("## A\n\n#### Detail\n\nmore\n"));
    expect(chunks).toHaveLength(1);
    expect(chunks[0].content).toContain("#### Detail");
  });

  test("empty sections produce no chunk", () => {
    const chunks = chunkDocument(makeDoc("## Empty\n\n## Full\n\ntext\n"));
    expect(chunks.map((c) => c.section)).toEqual(["Full"]);
  });
});

describe("chunker: metadata", () => {
  test("every chunk carries the parent document metadata", () => {
    const chunks = chunkDocument(makeDoc("## A\n\ntext\n"));
    expect(chunks[0]).toMatchObject({
      doc_id: "HR-100",
      title: "Test Doc",
      team: "hr",
      version: 2,
      date: "2026-01-01",
      isLatest: true,
      source: "data/documents/hrDoc/x.md",
      strategy: "subsection",
    });
  });

  test("embedding_text starts with a breadcrumb so context is not lost", () => {
    const chunks = chunkDocument(makeDoc(HANDBOOK_LIKE, { title: "Employee Handbook" }));
    const abroad = chunks.find((c) => c.section === "5.3 Another Country");
    expect(abroad.embedding_text.startsWith("Employee Handbook > 5. Remote Working > 5.3 Another Country")).toBe(true);
    expect(abroad.embedding_text).toContain("Work abroad for 20 days.");
  });

  test("extracts the section number", () => {
    const chunks = chunkDocument(makeDoc(HANDBOOK_LIKE));
    expect(chunks.find((c) => c.section === "5.4 Stipend").section_number).toBe("5.4");
    expect(chunkDocument(makeDoc("## Plain\n\ntext\n"))[0].section_number).toBeNull();
  });
});

describe("chunker: strategies", () => {
  test("subsection strategy: one chunk per ### (plus chapter intro)", () => {
    const chunks = chunkDocument(makeDoc(HANDBOOK_LIKE), { strategy: "subsection" });
    expect(chunks.map((c) => c.section)).toEqual([
      "5. Remote Working", // chapter intro text
      "5.3 Another Country",
      "5.4 Stipend",
      "6.6 PIP",
    ]);
    expect(chunks.find((c) => c.section === "5.4 Stipend").chapter).toBe("5. Remote Working");
  });

  test("chapter strategy: one chunk per ##, subsection headings kept inside", () => {
    const chunks = chunkDocument(makeDoc(HANDBOOK_LIKE), { strategy: "chapter" });
    expect(chunks.map((c) => c.section)).toEqual(["5. Remote Working", "6. Performance"]);
    expect(chunks[0].subsections).toEqual(["5.3 Another Country", "5.4 Stipend"]);
    expect(chunks[0].content).toContain("### 5.3 Another Country");
    expect(chunks[0].content).toContain("500 USD");
  });

  test("documents without ### give identical chunks under both strategies", () => {
    const doc = makeDoc("## A\n\none\n\n## B\n\ntwo\n");
    const sub = chunkDocument(doc, { strategy: "subsection" }).map((c) => c.content);
    const chap = chunkDocument(doc, { strategy: "chapter" }).map((c) => c.content);
    expect(sub).toEqual(chap);
  });

  test("rejects an unknown strategy", () => {
    expect(() => chunkDocument(makeDoc("## A\n\nx\n"), { strategy: "tiny" })).toThrow(/Unknown chunk strategy/);
  });
});

describe("chunker: large sections", () => {
  test("splitText keeps small text whole", () => {
    expect(splitText("one two three", 10)).toEqual(["one two three"]);
  });

  test("splitText packs whole paragraphs and respects the limit", () => {
    const paragraph = Array(40).fill("word").join(" ");
    const parts = splitText([paragraph, paragraph, paragraph].join("\n\n"), 100);
    expect(parts).toHaveLength(2);
    parts.forEach((p) => expect(countWords(p)).toBeLessThanOrEqual(100));
    expect(parts.join(" ").split(/\s+/).length).toBe(120); // nothing lost
  });

  test("splitText cuts a single huge paragraph by words, losing nothing", () => {
    const huge = Array.from({ length: 250 }, (_, i) => `w${i}`).join(" ");
    const parts = splitText(huge, 100);
    expect(parts).toHaveLength(3);
    expect(parts.join(" ")).toBe(huge);
  });

  test("an oversized section becomes several chunks with unique ids and part numbers", () => {
    const paragraph = Array(150).fill("word").join(" ");
    const doc = makeDoc(`## Long\n\n${paragraph}\n\n${paragraph}\n`);
    const chunks = chunkDocument(doc, { strategy: "subsection" });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.total_parts === chunks.length)).toBe(true);
    expect(chunks.map((c) => c.part)).toEqual(chunks.map((_, i) => i + 1));
    expect(new Set(chunks.map((c) => c.chunk_id)).size).toBe(chunks.length);
    chunks.forEach((c) => expect(c.word_count).toBeLessThanOrEqual(STRATEGIES.subsection.maxWords));
  });
});

describe("chunker: chunk ids", () => {
  test("ids are readable and include doc id and version", () => {
    const chunks = chunkDocument(makeDoc("## Annual Leave\n\ntext\n"));
    expect(chunks[0].chunk_id).toBe("HR-100-v2-annual-leave");
  });

  test("repeated headings in one document still get unique ids", () => {
    const chunks = chunkDocument(makeDoc("## Notes\n\none\n\n## Notes\n\ntwo\n"));
    expect(new Set(chunks.map((c) => c.chunk_id)).size).toBe(2);
  });

  test("two versions of the same document get different ids", () => {
    const v1 = chunkDocument(makeDoc("## A\n\nx\n", { version: 1, isLatest: false }));
    const v2 = chunkDocument(makeDoc("## A\n\nx\n", { version: 2 }));
    expect(() => chunkDocuments([makeDoc("## A\n\nx\n", { version: 1 }), makeDoc("## A\n\nx\n", { version: 2 })])).not.toThrow();
    expect(v1[0].chunk_id).not.toBe(v2[0].chunk_id);
  });
});

describe("chunker: the real company documents", () => {
  const documents = loadDocuments();

  for (const strategy of Object.keys(STRATEGIES)) {
    describe(`strategy: ${strategy}`, () => {
      const chunks = chunkDocuments(documents, { strategy });

      test("all chunk ids are unique and every chunk has content", () => {
        expect(new Set(chunks.map((c) => c.chunk_id)).size).toBe(chunks.length);
        chunks.forEach((c) => expect(c.content.trim().length).toBeGreaterThan(0));
      });

      test("every chunk has a valid team (never missing)", () => {
        chunks.forEach((c) => expect(["hr", "finance", "all"]).toContain(c.team));
      });

      test("no text is lost: each document's words all appear in its chunks", () => {
        for (const doc of documents) {
          const docChunks = chunks.filter((c) => c.doc_id === doc.doc_id && c.version === doc.version);
          const chunkText = docChunks.map((c) => c.content).join(" ");
          const bodyWords = doc.content
            .replace(/^#{1,6}\s+.*$/gm, "") // headings live in metadata
            .split(/\s+/)
            .filter(Boolean);
          const missing = bodyWords.filter((word) => !chunkText.includes(word));
          expect(missing).toEqual([]);
        }
      });

      test("Leave Policy v1 chunks are flagged as superseded", () => {
        const v1 = chunks.filter((c) => c.doc_id === "HR-001" && c.version === 1);
        const v2 = chunks.filter((c) => c.doc_id === "HR-001" && c.version === 2);
        expect(v1.length).toBeGreaterThan(0);
        expect(v1.every((c) => c.isLatest === false)).toBe(true);
        expect(v2.every((c) => c.isLatest === true)).toBe(true);
      });

      test("the annual-leave chunk for v2 says 24 days", () => {
        const annual = chunks.find((c) => c.doc_id === "HR-001" && c.version === 2 && c.section === "Annual Leave");
        expect(annual.content).toContain("24 days");
        expect(annual.team).toBe("hr");
      });
    });
  }

  test("handbook: subsection strategy yields more, smaller chunks than chapter strategy", () => {
    const handbook = documents.find((d) => d.title === "Employee Handbook");
    const sub = chunkDocument(handbook, { strategy: "subsection" });
    const chap = chunkDocument(handbook, { strategy: "chapter" });
    expect(sub.length).toBeGreaterThan(chap.length);
    expect(Math.max(...sub.map((c) => c.word_count))).toBeLessThanOrEqual(Math.max(...chap.map((c) => c.word_count)));
  });

  test("handbook: subsection 5.3 is its own chunk; in chapter mode it sits inside chapter 5", () => {
    const handbook = documents.find((d) => d.title === "Employee Handbook");
    const sub = chunkDocument(handbook, { strategy: "subsection" });
    const chap = chunkDocument(handbook, { strategy: "chapter" });

    const s53 = sub.find((c) => c.section_number === "5.3");
    expect(s53.content).toContain("20 working days");
    expect(s53.content).not.toContain("500 USD"); // 5.4 text is not mixed in

    const c5 = chap.find((c) => c.chapter.startsWith("5."));
    expect(c5.subsections.map((s) => s.split(" ")[0])).toEqual(["5.3", "5.4"]);
    expect(c5.content).toContain("20 working days");
    expect(c5.content).toContain("500 USD");
  });
});

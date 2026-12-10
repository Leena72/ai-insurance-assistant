// MODULE 2: Section-based chunking.
//
// Input : validated documents from documentLoader.js
// Output: a flat list of "chunks". A chunk is one section of one document,
//         carrying a copy of its parent document's metadata (team, version,
//         date, ...). Metadata on EVERY chunk is what lets the database filter
//         by team later, before any text reaches the language model.
//
// Two strategies (they only differ for documents that have "###" headings,
// such as the Employee Handbook):
//   "chapter"    one chunk per "##" chapter, its "###" subsections kept inside
//   "subsection" one chunk per "###" subsection (chapters without "###" stay whole)

const STRATEGIES = {
  // maxWords is a safety cap: a section longer than this is split into parts.
  // Typical chunk sizes in the real data are ~450 words (chapter) and
  // ~100 words (subsection); the cap just keeps outliers from being huge.
  chapter: { maxWords: 600 },
  subsection: { maxWords: 200 },
};

const HEADING_PATTERN = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE_PATTERN = /^\s*(```|~~~)/;
const NUMBERED_HEADING = /^(\d+(?:\.\d+)*)\.?\s+(.+)$/;

const countWords = (text) => (text.trim() ? text.trim().split(/\s+/).length : 0);

function slugify(text) {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "section";
}

// ---------------------------------------------------------------------------
// Step 1: read the Markdown and build  chapters -> subsections.
//   "#"   = document title (not a section)
//   "##"  = chapter
//   "###" = subsection
//   "####" and deeper stay inside the text of their section.
// Headings inside ``` code fences are ignored (they are not real headings).
// ---------------------------------------------------------------------------
function parseStructure(markdown) {
  const chapters = [];
  let chapter = { heading: "Introduction", introLines: [], subsections: [] };
  let subsection = null;
  let inFence = false;

  const finishChapter = () => chapters.push(chapter);

  for (const line of markdown.split(/\r?\n/)) {
    if (FENCE_PATTERN.test(line)) inFence = !inFence;

    const match = inFence ? null : line.match(HEADING_PATTERN);
    const level = match ? match[1].length : 0;

    if (level === 1) {
      subsection = null; // the title line itself is not content
    } else if (level === 2) {
      finishChapter();
      chapter = { heading: match[2].trim(), introLines: [], subsections: [] };
      subsection = null;
    } else if (level === 3) {
      subsection = { heading: match[2].trim(), lines: [] };
      chapter.subsections.push(subsection);
    } else if (subsection) {
      subsection.lines.push(line);
    } else {
      chapter.introLines.push(line);
    }
  }
  finishChapter();

  return chapters;
}

// ---------------------------------------------------------------------------
// Step 2: turn the structure into "units" according to the strategy.
// A unit = { chapter, section, subsections, text }
// ---------------------------------------------------------------------------
function buildUnits(chapters, strategy) {
  const units = [];

  for (const chapter of chapters) {
    const intro = chapter.introLines.join("\n").trim();

    if (strategy === "chapter") {
      // Whole chapter in one unit; subsection headings stay in the text so an
      // answer can still name the exact subsection.
      const parts = [intro];
      for (const sub of chapter.subsections) {
        parts.push(`### ${sub.heading}\n${sub.lines.join("\n").trim()}`);
      }
      units.push({
        chapter: chapter.heading,
        section: chapter.heading,
        subsections: chapter.subsections.map((sub) => sub.heading),
        text: parts.filter(Boolean).join("\n\n").trim(),
      });
    } else {
      if (intro) {
        units.push({ chapter: chapter.heading, section: chapter.heading, subsections: [], text: intro });
      }
      for (const sub of chapter.subsections) {
        units.push({
          chapter: chapter.heading,
          section: sub.heading,
          subsections: [],
          text: sub.lines.join("\n").trim(),
        });
      }
    }
  }

  return units.filter((unit) => countWords(unit.text) > 0); // drop empty sections
}

// ---------------------------------------------------------------------------
// Step 3: handle large sections. Pack whole paragraphs into parts of at most
// maxWords. A single paragraph that is itself too long is cut by words.
// ---------------------------------------------------------------------------
function splitText(text, maxWords) {
  if (countWords(text) <= maxWords) return [text];

  const parts = [];
  let current = [];
  let currentWords = 0;

  const flush = () => {
    if (current.length > 0) parts.push(current.join("\n\n"));
    current = [];
    currentWords = 0;
  };

  for (const paragraph of text.split(/\n\s*\n/)) {
    const words = countWords(paragraph);

    if (words > maxWords) {
      flush();
      const tokens = paragraph.trim().split(/\s+/);
      for (let i = 0; i < tokens.length; i += maxWords) {
        parts.push(tokens.slice(i, i + maxWords).join(" "));
      }
    } else {
      if (currentWords + words > maxWords) flush();
      current.push(paragraph.trim());
      currentWords += words;
    }
  }
  flush();

  return parts;
}

// ---------------------------------------------------------------------------
// Public: chunk one document.
// ---------------------------------------------------------------------------
function chunkDocument(doc, { strategy = "subsection" } = {}) {
  if (!STRATEGIES[strategy]) {
    throw new Error(`Unknown chunk strategy "${strategy}". Use: ${Object.keys(STRATEGIES).join(", ")}.`);
  }

  const units = buildUnits(parseStructure(doc.content), strategy);
  const usedIds = new Map(); // baseId -> how many times seen (handles repeated headings)
  const chunks = [];

  for (const unit of units) {
    const pieces = splitText(unit.text, STRATEGIES[strategy].maxWords);
    const numbered = unit.section.match(NUMBERED_HEADING);

    let baseId = `${doc.doc_id}-v${doc.version}-${slugify(unit.section)}`;
    const seen = (usedIds.get(baseId) || 0) + 1;
    usedIds.set(baseId, seen);
    if (seen > 1) baseId = `${baseId}-${seen}`;

    pieces.forEach((piece, index) => {
      const breadcrumb = [doc.title, unit.chapter, unit.section]
        .filter((label, i, all) => all.indexOf(label) === i) // no repeated labels
        .join(" > ");

      chunks.push({
        chunk_id: pieces.length > 1 ? `${baseId}-p${index + 1}` : baseId,

        // ---- parent document metadata (copied to every chunk) ----
        doc_id: doc.doc_id,
        title: doc.title,
        team: doc.team,
        version: doc.version,
        date: doc.date,
        isLatest: doc.isLatest,
        source: doc.filePath,

        // ---- where this chunk sits inside the document ----
        chapter: unit.chapter,
        section: unit.section,
        section_number: numbered ? numbered[1] : null,
        subsections: unit.subsections,
        part: index + 1,
        total_parts: pieces.length,

        // ---- the text ----
        strategy,
        word_count: countWords(piece),
        content: piece,
        // This is what gets embedded in Phase 5: the breadcrumb keeps context.
        embedding_text: `${breadcrumb}\n\n${piece}`,
      });
    });
  }

  return chunks;
}

// Public: chunk many documents and make sure every chunk_id is unique.
function chunkDocuments(documents, options) {
  const chunks = documents.flatMap((doc) => chunkDocument(doc, options));

  const ids = new Set();
  for (const chunk of chunks) {
    if (ids.has(chunk.chunk_id)) throw new Error(`Duplicate chunk_id generated: ${chunk.chunk_id}`);
    ids.add(chunk.chunk_id);
  }

  return chunks;
}

module.exports = { chunkDocument, chunkDocuments, splitText, countWords, STRATEGIES };

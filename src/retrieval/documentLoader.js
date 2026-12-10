// MODULE 1: Document ingestion.
//
// Reads Markdown documents from a folder (recursively), extracts and VALIDATES
// the frontmatter metadata, and returns a clean list of documents.
//
// Why validation matters for security: the "team" field decides who may read
// a document. A document with a missing or misspelled team must never be
// loaded, otherwise it could be treated as visible to the wrong people.

const fs = require("fs");
const path = require("path");
const matter = require("gray-matter");

const { loadConfig } = require("../config");

// The only teams a document may belong to.
const VALID_TEAMS = ["hr", "finance", "all"];

// Existing convention in this project: the folder name tells us the team.
// If a file's frontmatter disagrees with its folder, we refuse it.
const TEAM_FOLDERS = {
  finDoc: "finance",
  hrDoc: "hr",
  genDoc: "all",
};

// Files that look like an answer key / evaluation sheet are NEVER ingested.
// (Only .md files are read anyway, so PDFs are ignored automatically; this is
// a second safety net for a Markdown copy of the answer key.)
const FORBIDDEN_FILE_PATTERNS = [
  /test[_-]?questions/i,
  /answer[_-]?key/i,
  /evaluation[_-]?(answers|sheet)/i,
];

const DOC_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

class DocumentValidationError extends Error {
  constructor(problems) {
    super(
      `Document validation failed with ${problems.length} problem(s):\n` +
        problems.map((p) => `  - ${p}`).join("\n")
    );
    this.name = "DocumentValidationError";
    this.problems = problems;
  }
}

function isForbiddenFile(fileName) {
  return FORBIDDEN_FILE_PATTERNS.some((pattern) => pattern.test(fileName));
}

// Walk a folder tree. Returns { files, skipped }.
// Symbolic links are not followed, so a link cannot smuggle in a file from
// outside the documents folder.
function findMarkdownFiles(directory) {
  const files = [];
  const skipped = [];

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);

    if (entry.isSymbolicLink()) {
      skipped.push({ file: fullPath, reason: "symbolic link" });
    } else if (entry.isDirectory()) {
      const inner = findMarkdownFiles(fullPath);
      files.push(...inner.files);
      skipped.push(...inner.skipped);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      if (isForbiddenFile(entry.name)) {
        skipped.push({ file: fullPath, reason: "answer key / evaluation file" });
      } else {
        files.push(fullPath);
      }
    }
    // Everything else (PDFs, images, ...) is silently ignored.
  }

  return { files: files.sort(), skipped };
}

// Turns the YAML date (a Date object or a "YYYY-MM-DD" string) into
// "YYYY-MM-DD", or returns null if it is not a real date.
function normalizeDate(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    const parsed = new Date(`${value.trim()}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value.trim())) {
      return value.trim();
    }
  }
  return null;
}

// Checks one file's metadata. Returns { document, problems }.
function parseDocument(filePath, documentsDir, rootDir) {
  const label = path.relative(documentsDir, filePath);
  const problems = [];

  let parsed;
  try {
    // The empty options object disables gray-matter's internal cache, which
    // otherwise returns results without the raw "matter" text we need below.
    parsed = matter(fs.readFileSync(filePath, "utf-8"), {});
  } catch (error) {
    return { document: null, problems: [`${label}: cannot read frontmatter (${error.message})`] };
  }

  const meta = parsed.data || {};

  const title = typeof meta.title === "string" ? meta.title.trim() : "";
  if (!title) problems.push(`${label}: missing "title"`);

  const docId = typeof meta.doc_id === "string" ? meta.doc_id.trim() : "";
  if (!docId) {
    problems.push(`${label}: missing "doc_id"`);
  } else if (!DOC_ID_PATTERN.test(docId)) {
    problems.push(`${label}: invalid "doc_id" "${docId}" (use letters, digits, - and _)`);
  }

  const team = typeof meta.team === "string" ? meta.team.trim().toLowerCase() : "";
  if (!meta.team) {
    problems.push(`${label}: missing "team"`);
  } else if (!VALID_TEAMS.includes(team)) {
    problems.push(`${label}: invalid "team" "${meta.team}" (use one of: ${VALID_TEAMS.join(", ")})`);
  }

  // The YAML parser silently "fixes" impossible dates (2026-02-30 becomes
  // 2026-03-02), so we validate the RAW text written in the file instead.
  const rawDate = (parsed.matter.match(/^date:\s*["']?([^\s"'#]+)/m) || [])[1];
  const date = normalizeDate(rawDate !== undefined ? rawDate : meta.date);
  if (meta.date === undefined || meta.date === null) {
    problems.push(`${label}: missing "date"`);
  } else if (!date) {
    problems.push(`${label}: invalid "date" (use YYYY-MM-DD)`);
  }

  const version = Number(meta.version);
  if (meta.version === undefined || meta.version === null) {
    problems.push(`${label}: missing "version"`);
  } else if (!Number.isInteger(version) || version < 1) {
    problems.push(`${label}: invalid "version" "${meta.version}" (use a whole number, 1 or higher)`);
  }

  const content = parsed.content.trim();
  if (!content) problems.push(`${label}: document body is empty`);

  // Folder and frontmatter must agree about the team.
  const folderTeam = TEAM_FOLDERS[path.basename(path.dirname(filePath))];
  if (folderTeam && VALID_TEAMS.includes(team) && folderTeam !== team) {
    problems.push(`${label}: team mismatch (folder says "${folderTeam}", frontmatter says "${team}")`);
  }

  if (problems.length > 0) return { document: null, problems };

  return {
    document: {
      fileName: path.basename(filePath),
      filePath: path.relative(rootDir, filePath),
      title,
      doc_id: docId,
      team,
      date,
      version,
      content,
    },
    problems: [],
  };
}

// Rules that involve several documents at once.
function checkAcrossDocuments(documents) {
  const problems = [];
  const seen = new Map(); // "doc_id@version" -> fileName
  const teamById = new Map(); // doc_id -> team

  for (const doc of documents) {
    const key = `${doc.doc_id}@v${doc.version}`;
    if (seen.has(key)) {
      problems.push(`${doc.fileName}: duplicate ${key} (also in ${seen.get(key)})`);
    }
    seen.set(key, doc.fileName);

    // All versions of one document must belong to the same team; otherwise an
    // old version could expose content to a team that should not see it.
    if (teamById.has(doc.doc_id) && teamById.get(doc.doc_id) !== doc.team) {
      problems.push(`${doc.fileName}: doc_id ${doc.doc_id} is used with different teams`);
    }
    teamById.set(doc.doc_id, doc.team);
  }

  return problems;
}

// Marks the newest version of each doc_id with isLatest = true, so later
// stages can prefer (or only search) the latest policy.
function markLatestVersions(documents) {
  const newest = new Map();
  for (const doc of documents) {
    newest.set(doc.doc_id, Math.max(newest.get(doc.doc_id) || 0, doc.version));
  }
  return documents.map((doc) => ({ ...doc, isLatest: doc.version === newest.get(doc.doc_id) }));
}

/**
 * Reads and validates every document. Never throws for bad documents;
 * returns everything found so the caller can decide what to do.
 *   documents: valid documents
 *   problems:  every validation problem found (all at once)
 *   skipped:   files deliberately not ingested, with the reason
 */
function scanDocuments({ documentsDir, rootDir } = {}) {
  const config = loadConfig();
  const docsDir = documentsDir || config.paths.documents;
  const root = rootDir || config.paths.root;

  if (!fs.existsSync(docsDir)) {
    return { documents: [], problems: [`Documents folder not found: ${docsDir}`], skipped: [] };
  }

  const { files, skipped } = findMarkdownFiles(docsDir);
  const valid = [];
  const problems = [];

  for (const file of files) {
    const result = parseDocument(file, docsDir, root);
    problems.push(...result.problems);
    if (result.document) valid.push(result.document);
  }

  problems.push(...checkAcrossDocuments(valid));

  return { documents: markLatestVersions(valid), problems, skipped };
}

/**
 * Same as scanDocuments but strict: throws a DocumentValidationError listing
 * every problem if any document is invalid. (Existing callers use this.)
 */
function loadDocuments(options) {
  const { documents, problems } = scanDocuments(options);
  if (problems.length > 0) throw new DocumentValidationError(problems);
  return documents;
}

module.exports = {
  loadDocuments,
  scanDocuments,
  DocumentValidationError,
  VALID_TEAMS,
};

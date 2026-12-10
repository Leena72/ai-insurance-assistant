// Run with:  npm run ingest
// Step 1 of the pipeline: read + validate all documents, save them to
// data/processed/documents.json. (Splitting into chunks is Phase 4.)

require("dotenv").config();

const fs = require("fs");
const path = require("path");

const { loadConfig } = require("../config");
const { scanDocuments } = require("./documentLoader");
const { chunkDocuments } = require("./chunker");

const config = loadConfig();

console.log("Starting document ingestion...");

const { documents, problems, skipped } = scanDocuments();

for (const item of skipped) {
  console.warn(`Skipped (${item.reason}): ${path.relative(config.paths.root, item.file)}`);
}

// Refuse to save anything if even one document is invalid.
if (problems.length > 0) {
  console.error(`Ingestion FAILED. ${problems.length} problem(s) found:`);
  problems.forEach((problem) => console.error(`  - ${problem}`));
  process.exit(1);
}

fs.mkdirSync(config.paths.processed, { recursive: true });
const outputFile = path.join(config.paths.processed, "documents.json");
fs.writeFileSync(outputFile, JSON.stringify(documents, null, 2));

// Step 2: split every document into section-based chunks.
const chunks = chunkDocuments(documents, { strategy: config.chunkStrategy });
const chunksFile = path.join(config.paths.processed, "chunks.json");
fs.writeFileSync(chunksFile, JSON.stringify(chunks, null, 2));

const countBy = (items, key) =>
  items.reduce((acc, item) => ({ ...acc, [item[key]]: (acc[item[key]] || 0) + 1 }), {});

console.log("--------------------------------");
console.log("Document ingestion completed!");
console.log("Total documents:", documents.length);
console.log("By team:", countBy(documents, "team"));
console.log("Superseded versions:", documents.filter((d) => !d.isLatest).map((d) => `${d.doc_id} v${d.version}`));
console.log("Output:", outputFile);
console.log(`Chunk strategy: ${config.chunkStrategy}`);
console.log("Total chunks:", chunks.length);
console.log("Chunks by team:", countBy(chunks, "team"));
console.log("Chunks output:", chunksFile);
console.log("--------------------------------");

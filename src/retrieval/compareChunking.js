// Run with:  npm run compare-chunking
// Prints size statistics for both chunking strategies on the Employee Handbook.
// (The retrieval-quality comparison, hit rate at 5, comes later in Phase 15.)

const { loadDocuments } = require("./documentLoader");
const { chunkDocument, STRATEGIES } = require("./chunker");

const handbook = loadDocuments().find((doc) => doc.title === "Employee Handbook");

if (!handbook) {
  console.error("Employee Handbook not found.");
  process.exit(1);
}

console.log(`Employee Handbook: ${handbook.content.split(/\s+/).length} words\n`);

for (const strategy of Object.keys(STRATEGIES)) {
  const chunks = chunkDocument(handbook, { strategy });
  const sizes = chunks.map((chunk) => chunk.word_count);
  const average = Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length);

  console.log(`Strategy: ${strategy}`);
  console.log(`  chunks:        ${chunks.length}`);
  console.log(`  words/chunk:   avg ${average}, min ${Math.min(...sizes)}, max ${Math.max(...sizes)}`);
  console.log(`  example chunk: ${chunks[1].chunk_id} (${chunks[1].word_count} words)\n`);
}

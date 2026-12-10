// Run with:  npm run embed
// Reads data/processed/chunks.json, creates (or reuses) a vector for every
// chunk, and saves them to data/processed/embeddings.json.

require("dotenv").config();

const fs = require("fs");
const path = require("path");

const { loadConfig } = require("../config");
const { createEmbeddingProvider } = require("./providers");
const { embedChunks } = require("./embedChunks");
const { loadEmbeddings, saveEmbeddings } = require("./embeddingStore");

async function main() {
  const config = loadConfig();
  const chunksFile = path.join(config.paths.processed, "chunks.json");
  const embeddingsFile = path.join(config.paths.processed, "embeddings.json");

  if (!fs.existsSync(chunksFile)) {
    throw new Error('chunks.json not found. Run "npm run ingest" first.');
  }
  const chunks = JSON.parse(fs.readFileSync(chunksFile, "utf-8"));

  const provider = createEmbeddingProvider(config.embedding);
  console.log(`Embedding ${chunks.length} chunks with ${provider.name} / ${provider.model} ...`);

  try {
    const { records, stats } = await embedChunks({
      chunks,
      provider,
      existingRecords: loadEmbeddings(embeddingsFile),
      batchSize: config.embedding.batchSize,
    });

    saveEmbeddings(embeddingsFile, records);

    console.log("--------------------------------");
    console.log("Embedding completed!");
    console.log(`Total chunks:     ${stats.total}`);
    console.log(`Reused (cached):  ${stats.reused}`);
    console.log(`Newly embedded:   ${stats.embedded}`);
    console.log(`Stale removed:    ${stats.removed}`);
    console.log(`Vector size:      ${records[0] ? records[0].dimensions : 0}`);
    console.log(`Output:           ${embeddingsFile}`);
    console.log("--------------------------------");
  } catch (error) {
    // Save whatever succeeded so the next run resumes instead of starting over.
    if (error.partialRecords && error.partialRecords.length > 0) {
      saveEmbeddings(embeddingsFile, error.partialRecords);
      console.error(`Saved ${error.partialRecords.length} finished embeddings; run again to continue.`);
    }
    throw error;
  }
}

main().catch((error) => {
  console.error("Embedding failed:", error.message);
  process.exit(1);
});

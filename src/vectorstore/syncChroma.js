// Run with:  npm run index
// Loads chunks.json + embeddings.json into ChromaDB (adds, updates, removes).

require("dotenv").config();

const fs = require("fs");
const path = require("path");

const { loadConfig } = require("../config");
const { getCollection } = require("./chromaClient");
const { createChromaStore } = require("./chromaStore");
const { loadEmbeddings } = require("../embeddings/embeddingStore");
const { createLogger } = require("../utils/logger");

async function main() {
  const config = loadConfig();
  const chunksFile = path.join(config.paths.processed, "chunks.json");

  if (!fs.existsSync(chunksFile)) throw new Error('chunks.json not found. Run "npm run ingest" first.');
  const chunks = JSON.parse(fs.readFileSync(chunksFile, "utf-8"));

  const records = loadEmbeddings(path.join(config.paths.processed, "embeddings.json"));
  if (records.length === 0) throw new Error('embeddings.json not found or empty. Run "npm run embed" first.');

  console.log(`Connecting to ChromaDB at ${config.chroma.url}, collection "${config.chroma.collection}" ...`);
  const collection = await getCollection(config.chroma);
  const store = createChromaStore({ collection, logger: createLogger({ level: config.logLevel }) });

  const stats = await store.syncChunks({ chunks, records });

  console.log("--------------------------------");
  console.log("ChromaDB sync completed!");
  console.log(`Chunks:     ${stats.total}`);
  console.log(`Upserted:   ${stats.upserted}`);
  console.log(`Unchanged:  ${stats.unchanged}`);
  console.log(`Deleted:    ${stats.deleted}`);
  console.log(`In database: ${await store.count()}`);
  console.log("--------------------------------");
}

main().catch((error) => {
  console.error("ChromaDB sync failed:", error.message);
  process.exit(1);
});

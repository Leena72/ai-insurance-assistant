// The ONLY file that imports the "chromadb" npm package.
// Everything else works with the collection through createChromaStore().
//
// Requires a running Chroma server (see README / .env.example):
//   .venv/bin/chroma run --path .chroma

async function getCollection(chromaConfig) {
  let ChromaClient;
  try {
    ({ ChromaClient } = require("chromadb"));
  } catch {
    throw new Error('The "chromadb" package is not installed. Run: npm install --save-exact chromadb');
  }

  const url = new URL(chromaConfig.url);
  const ssl = url.protocol === "https:";
  const client = new ChromaClient({
    host: url.hostname,
    port: Number(url.port) || (ssl ? 443 : 80),
    ssl,
  });

  // We supply our own vectors, so no embedding function is attached.
  // "cosine" = compare the direction of vectors (standard for text embeddings).
  return client.getOrCreateCollection({
    name: chromaConfig.collection,
    embeddingFunction: null,
    configuration: { hnsw: { space: "cosine" } },
  });
}

module.exports = { getCollection };

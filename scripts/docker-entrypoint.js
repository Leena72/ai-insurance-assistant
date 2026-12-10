#!/usr/bin/env node
// Container startup:
//   1. Wait until ChromaDB answers.
//   2. If the collection is empty (or REINDEX=true), ingest, embed and index.
//      Embedding calls the provider in .env (OpenAI by default) and spends quota.
//   3. Start the REST API (same process tree, so Docker stop reaches the server).

const { spawn } = require("child_process");

const { loadConfig } = require("../src/config");
const { getCollection } = require("../src/vectorstore/chromaClient");
const { createChromaStore } = require("../src/vectorstore/chromaStore");

function shouldIndex({ count, autoIndex, reindex }) {
  if (String(autoIndex).toLowerCase() === "false") return false;
  if (String(reindex).toLowerCase() === "true") return true;
  return count === 0;
}

function runNode(script) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${script} exited with code ${code}`));
    });
  });
}

async function waitForChroma(url, { attempts = 60, pauseMs = 1000, fetchImpl = fetch } = {}) {
  const target = new URL("/api/v2/heartbeat", url);
  let lastError = "no response";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetchImpl(target, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error.name || "network error";
    }
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
  throw new Error(`ChromaDB did not become ready at ${url} (${lastError}).`);
}

async function main() {
  const config = loadConfig();
  console.log(`Waiting for ChromaDB at ${config.chroma.url} ...`);
  await waitForChroma(config.chroma.url);

  const collection = await getCollection(config.chroma);
  const store = createChromaStore({ collection });
  const count = await store.count();

  if (shouldIndex({ count, autoIndex: process.env.AUTO_INDEX, reindex: process.env.REINDEX })) {
    console.log(count === 0 ? "Collection is empty. Indexing documents (this calls the embedding provider once)." : "REINDEX=true. Rebuilding the index.");
    await runNode("src/retrieval/injest.js");
    await runNode("src/embeddings/embed.js");
    await runNode("src/vectorstore/syncChroma.js");
  } else {
    console.log(`Collection already has ${count} chunks. Skipping indexing.`);
  }

  const server = spawn(process.execPath, ["src/server.js"], { stdio: "inherit" });
  const stop = (signal) => server.kill(signal);
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
  server.on("exit", (code) => process.exit(code == null ? 1 : code));
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Startup failed:", error.message);
    process.exit(1);
  });
}

module.exports = { shouldIndex, waitForChroma };

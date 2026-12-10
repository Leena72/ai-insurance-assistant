// MODULE 3: Embedding generation (the logic, with no file or network access of its own).
//
// Input : chunks (from chunker.js) + a provider + previously saved records
// Output: one record per chunk:
//   { chunk_id, content_hash, provider, model, dimensions, vector, embedded_at }
//
// Incremental ingestion: we fingerprint each chunk's text (plus provider and
// model) with SHA-256. If a saved record has the same chunk_id AND the same
// fingerprint, we reuse its vector instead of paying for a new embedding.
// Changing the text, the provider or the model changes the fingerprint, so
// those chunks are re-embedded automatically.

const crypto = require("crypto");

const sleepFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function contentHash(chunk, provider) {
  return crypto
    .createHash("sha256")
    .update(`${provider.name}|${provider.model}|${chunk.embedding_text}`)
    .digest("hex");
}

// Calls the provider; on a temporary failure (rate limit, server error,
// network) waits and tries again, doubling the wait each time.
async function embedWithRetry(provider, texts, { maxRetries, sleep, baseDelayMs }) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await provider.embed(texts, "document");
    } catch (error) {
      if (!error.retryable || attempt >= maxRetries) throw error;
      await sleep(baseDelayMs * 2 ** attempt);
    }
  }
}

function assertValidVectors(vectors, expectedCount) {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new Error(`Provider returned ${vectors && vectors.length} vectors for ${expectedCount} texts.`);
  }
  for (const vector of vectors) {
    if (!Array.isArray(vector) || vector.length === 0 || !vector.every(Number.isFinite)) {
      throw new Error("Provider returned an invalid vector (empty or non-numeric).");
    }
  }
}

async function embedChunks({
  chunks,
  provider,
  existingRecords = [],
  batchSize = 32,
  maxRetries = 3,
  baseDelayMs = 500,
  sleep = sleepFor,
  now = () => new Date().toISOString(),
}) {
  // 1. Safety: chunk ids must be unique, otherwise records would overwrite each other.
  const ids = new Set();
  for (const chunk of chunks) {
    if (ids.has(chunk.chunk_id)) throw new Error(`Duplicate chunk_id: ${chunk.chunk_id}`);
    ids.add(chunk.chunk_id);
  }

  // 2. Reuse saved vectors whose fingerprint still matches.
  const saved = new Map(existingRecords.map((record) => [record.chunk_id, record]));
  const byId = new Map();
  const pending = [];

  for (const chunk of chunks) {
    const hash = contentHash(chunk, provider);
    const record = saved.get(chunk.chunk_id);
    if (record && record.content_hash === hash) {
      byId.set(chunk.chunk_id, record);
    } else {
      pending.push({ chunk, hash });
    }
  }
  const reused = byId.size;

  // 3. Embed the rest, one batch at a time.
  try {
    for (let start = 0; start < pending.length; start += batchSize) {
      const batch = pending.slice(start, start + batchSize);
      const vectors = await embedWithRetry(provider, batch.map((item) => item.chunk.embedding_text), {
        maxRetries,
        sleep,
        baseDelayMs,
      });
      assertValidVectors(vectors, batch.length);

      batch.forEach((item, i) => {
        byId.set(item.chunk.chunk_id, {
          chunk_id: item.chunk.chunk_id,
          content_hash: item.hash,
          provider: provider.name,
          model: provider.model,
          dimensions: vectors[i].length,
          vector: vectors[i],
          embedded_at: now(),
        });
      });
    }
  } catch (error) {
    // Keep the work already done, so the next run can resume from here.
    error.partialRecords = [...byId.values()];
    throw error;
  }

  // 4. Final checks and result (in chunk order).
  const records = chunks.map((chunk) => byId.get(chunk.chunk_id));
  const dimensions = new Set(records.map((record) => record.dimensions));
  if (dimensions.size > 1) {
    throw new Error(`Inconsistent vector sizes: ${[...dimensions].join(", ")}.`);
  }

  const removed = existingRecords.filter((record) => !ids.has(record.chunk_id)).length;

  return {
    records,
    stats: { total: chunks.length, reused, embedded: pending.length, removed },
  };
}

module.exports = { embedChunks, contentHash };

// !!! TEST DOUBLE, NOT A REAL DATABASE !!!
// A tiny in-memory imitation of the ChromaDB collection methods we use
// (upsert, get, query, delete, count), so unit tests run without a server.
// It supports just the filter operators we use: $and, $in and plain equality.
// The real behaviour is checked separately by tests/chroma.integration.test.js
// against a real Chroma server.

function matches(metadata, where) {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (key === "$and") return condition.every((inner) => matches(metadata, inner));
    if (key === "$or") return condition.some((inner) => matches(metadata, inner));
    const actual = metadata[key];
    if (condition !== null && typeof condition === "object") {
      if ("$in" in condition) return condition.$in.includes(actual);
      if ("$eq" in condition) return actual === condition.$eq;
      throw new Error(`Unsupported operator in test double: ${JSON.stringify(condition)}`);
    }
    return actual === condition;
  });
}

function cosineDistance(a, b) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return 1 - dot / ((Math.sqrt(normA) * Math.sqrt(normB)) || 1);
}

function createInMemoryCollection() {
  const rows = new Map(); // id -> { embedding, document, metadata }
  const calls = { query: [], get: [], upsert: [], delete: [] };

  return {
    calls,
    rows,

    async upsert({ ids, embeddings, documents, metadatas }) {
      calls.upsert.push(ids.length);
      ids.forEach((id, i) => {
        rows.set(id, { embedding: embeddings[i], document: documents[i], metadata: { ...metadatas[i] } });
      });
    },

    async delete({ ids }) {
      calls.delete.push(ids.length);
      ids.forEach((id) => rows.delete(id));
    },

    async count() {
      return rows.size;
    },

    async get({ ids, where, limit, offset = 0 } = {}) {
      calls.get.push({ ids, where });
      let entries = [...rows.entries()];
      if (ids) entries = entries.filter(([id]) => ids.includes(id));
      entries = entries.filter(([, row]) => matches(row.metadata, where));
      if (limit !== undefined) entries = entries.slice(offset, offset + limit);
      return {
        ids: entries.map(([id]) => id),
        documents: entries.map(([, row]) => row.document),
        metadatas: entries.map(([, row]) => row.metadata),
      };
    },

    async query({ queryEmbeddings, nResults, where }) {
      calls.query.push({ where });
      const ranked = [...rows.entries()]
        .filter(([, row]) => matches(row.metadata, where))
        .map(([id, row]) => ({ id, row, distance: cosineDistance(queryEmbeddings[0], row.embedding) }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, nResults);
      return {
        ids: [ranked.map((r) => r.id)],
        documents: [ranked.map((r) => r.row.document)],
        metadatas: [ranked.map((r) => r.row.metadata)],
        distances: [ranked.map((r) => r.distance)],
      };
    },
  };
}

module.exports = { createInMemoryCollection };

// MODULE 4: Vector store (ChromaDB).
//
// This file holds OUR logic: what we store, how we filter, how we sync.
// It talks to a "collection" object with the ChromaDB collection methods
// (upsert, query, get, delete, count). The real collection is created in
// chromaClient.js; tests pass an in-memory stand-in.
//
// SECURITY RULES enforced here (not left to the language model):
//   1. Every read needs `allowedTeams` (derived from the API key in server code).
//      Missing or invalid -> throws. It can never turn into "search everything".
//   2. The team filter is part of the database query itself, so restricted
//      chunks are never even returned to the application.
//   3. Defense in depth: results are re-checked after the query, and any
//      chunk outside allowedTeams is dropped.
//   4. A chunk that is missing and a chunk that is restricted look identical
//      to the caller (both give null).

const crypto = require("crypto");
const { assertValidAllowedTeams } = require("../security/permissions");

const PAGE_SIZE = 500;

// ChromaDB metadata can only hold flat strings, numbers and booleans, so we
// convert arrays to text and leave out empty values.
function toMetadata(chunk, record) {
  const metadata = {
    doc_id: chunk.doc_id,
    title: chunk.title,
    team: chunk.team,
    version: chunk.version,
    date: chunk.date,
    isLatest: Boolean(chunk.isLatest),
    source: chunk.source,
    chapter: chunk.chapter,
    section: chunk.section,
    part: chunk.part,
    total_parts: chunk.total_parts,
    strategy: chunk.strategy,
    word_count: chunk.word_count,
    content_hash: record.content_hash,
  };
  if (chunk.section_number) metadata.section_number = chunk.section_number;
  if (chunk.subsections && chunk.subsections.length > 0) {
    metadata.subsections = chunk.subsections.join(" | ");
  }
  return metadata;
}

// A fingerprint of EVERYTHING we store for a chunk (text, vector hash and
// metadata). If any of it changes, for example isLatest flips because a newer
// policy version was added, the chunk is updated on the next sync.
function fingerprint(metadata, text) {
  return crypto.createHash("sha256").update(JSON.stringify({ metadata, text })).digest("hex");
}

// The database-side team filter. "$in" means "team is one of these".
function buildWhere(allowedTeams, { includeSuperseded = false } = {}) {
  assertValidAllowedTeams(allowedTeams);
  const teamFilter = { team: { $in: [...allowedTeams] } };
  return includeSuperseded ? teamFilter : { $and: [teamFilter, { isLatest: true }] };
}

// "Band Structure" -> "band-structure", "5.3" -> "5-3"
function slug(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// The names a document can be asked for: its id (HR-002) or its file name (hr-salary-bands).
function documentKeys(metadata) {
  const file = String(metadata.source || "").split(/[\\/]/).pop().replace(/\.md$/i, "");
  return new Set([slug(metadata.doc_id), slug(file)].filter(Boolean));
}

// The names a section can be asked for: full heading, number, or heading without the number.
function sectionKeys(metadata) {
  const heading = String(metadata.section || "");
  return new Set(
    [slug(heading), slug(metadata.section_number || ""), slug(heading.replace(/^\d+(\.\d+)*\.?\s+/, ""))].filter(Boolean)
  );
}

function createChromaStore({ collection, logger }) {
  // Re-check a result AFTER the database answered (defense in depth).
  function isAllowed(metadata, allowedTeams, includeSuperseded) {
    if (!metadata || !allowedTeams.includes(metadata.team)) return false;
    return includeSuperseded || metadata.isLatest === true;
  }

  async function readAll(where, { withText = false } = {}) {
    const include = withText ? ["metadatas", "documents"] : ["metadatas"];
    const items = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await collection.get({ where, include, limit: PAGE_SIZE, offset });
      page.ids.forEach((id, i) =>
        items.push({ id, metadata: page.metadatas[i], text: withText ? page.documents[i] : undefined })
      );
      if (page.ids.length < PAGE_SIZE) return items;
    }
  }

  return {
    // Add new chunks, update changed ones, delete chunks that no longer exist.
    async syncChunks({ chunks, records, batchSize = 100 }) {
      const recordById = new Map(records.map((record) => [record.chunk_id, record]));

      const prepared = chunks.map((chunk) => {
        const record = recordById.get(chunk.chunk_id);
        if (!record) throw new Error(`No embedding found for chunk ${chunk.chunk_id}. Run "npm run embed".`);
        const metadata = toMetadata(chunk, record);
        metadata.fingerprint = fingerprint(metadata, chunk.content);
        return { id: chunk.chunk_id, vector: record.vector, text: chunk.content, metadata };
      });

      const sizes = new Set(prepared.map((item) => item.vector.length));
      if (sizes.size > 1) throw new Error(`Inconsistent vector sizes: ${[...sizes].join(", ")}.`);

      const existing = new Map((await readAll(undefined)).map((item) => [item.id, item.metadata]));
      const changed = prepared.filter((item) => {
        const current = existing.get(item.id);
        return !current || current.fingerprint !== item.metadata.fingerprint;
      });

      for (let start = 0; start < changed.length; start += batchSize) {
        const batch = changed.slice(start, start + batchSize);
        await collection.upsert({
          ids: batch.map((item) => item.id),
          embeddings: batch.map((item) => item.vector),
          documents: batch.map((item) => item.text),
          metadatas: batch.map((item) => item.metadata),
        });
      }

      const wanted = new Set(prepared.map((item) => item.id));
      const stale = [...existing.keys()].filter((id) => !wanted.has(id));
      for (let start = 0; start < stale.length; start += batchSize) {
        await collection.delete({ ids: stale.slice(start, start + batchSize) });
      }

      return {
        total: prepared.length,
        upserted: changed.length,
        unchanged: prepared.length - changed.length,
        deleted: stale.length,
      };
    },

    // Similarity search, restricted to the allowed teams (and latest versions).
    async search({ vector, allowedTeams, topK = 10, includeSuperseded = false }) {
      const where = buildWhere(allowedTeams, { includeSuperseded }); // throws if invalid

      const result = await collection.query({
        queryEmbeddings: [vector],
        nResults: topK,
        where,
        include: ["documents", "metadatas", "distances"],
      });

      const ids = result.ids[0] || [];
      const hits = [];
      let blocked = 0;

      ids.forEach((id, i) => {
        const metadata = result.metadatas[0][i];
        if (!isAllowed(metadata, allowedTeams, includeSuperseded)) {
          blocked += 1; // should never happen; if it does, we drop it
          return;
        }
        const distance = result.distances[0][i];
        hits.push({
          chunk_id: id,
          text: result.documents[0][i],
          metadata,
          distance,
          score: 1 - distance, // cosine similarity: 1 = same direction
        });
      });

      if (blocked > 0 && logger) {
        // Log only the COUNT, never what was blocked.
        logger.error("vector_store_filter_violation", { blocked });
      }
      return hits;
    },

    // Fetch one chunk by id. Returns null both when it does not exist AND
    // when the caller may not see it, so the two cases are indistinguishable.
    async getChunk(chunkId, allowedTeams, { includeSuperseded = false } = {}) {
      const where = buildWhere(allowedTeams, { includeSuperseded });
      const result = await collection.get({
        ids: [String(chunkId)],
        where,
        include: ["documents", "metadatas"],
      });

      if (!result.ids || result.ids.length === 0) return null;
      if (!isAllowed(result.metadatas[0], allowedTeams, includeSuperseded)) return null;
      return { chunk_id: result.ids[0], text: result.documents[0], metadata: result.metadatas[0] };
    },

    // Fetch one section of one document, e.g. docId "HR-002" (or "hr-salary-bands")
    // and section "band-structure" (or its title). The team filter runs FIRST, so a
    // restricted section and a section that does not exist both end up as "nothing
    // to match" and both return null through exactly the same steps.
    async getSection({ docId, section }, allowedTeams, { includeSuperseded = false } = {}) {
      const where = buildWhere(allowedTeams, { includeSuperseded });
      const wantedDoc = slug(docId);
      const wantedSection = slug(section);
      if (!wantedDoc || !wantedSection) return null;

      const items = await readAll(where, { withText: true });
      const matches = items
        .filter(({ metadata }) => isAllowed(metadata, allowedTeams, includeSuperseded))
        .filter(({ metadata }) => documentKeys(metadata).has(wantedDoc) && sectionKeys(metadata).has(wantedSection))
        .sort((a, b) => a.metadata.part - b.metadata.part);

      if (matches.length === 0) return null;
      const { metadata } = matches[0];
      return {
        doc_id: metadata.doc_id,
        title: metadata.title,
        section: metadata.section,
        version: metadata.version,
        date: metadata.date,
        text: matches.map((item) => item.text).join("\n\n"),
      };
    },

    // The documents (not chunks) visible to the allowed teams.
    async listDocuments(allowedTeams, { includeSuperseded = false } = {}) {
      const where = buildWhere(allowedTeams, { includeSuperseded });
      const items = await readAll(where);

      const documents = new Map();
      for (const { metadata } of items) {
        if (!isAllowed(metadata, allowedTeams, includeSuperseded)) continue;
        documents.set(`${metadata.doc_id}@${metadata.version}`, {
          doc_id: metadata.doc_id,
          title: metadata.title,
          team: metadata.team,
          version: metadata.version,
          date: metadata.date,
          isLatest: metadata.isLatest,
        });
      }
      return [...documents.values()].sort((a, b) => a.doc_id.localeCompare(b.doc_id) || a.version - b.version);
    },

    // Maintenance only (never exposed to users): total chunks stored.
    async count() {
      return collection.count();
    },
  };
}

module.exports = { createChromaStore, buildWhere, toMetadata };

// Leak detection. A "fingerprint" is a piece of text that exists ONLY in the
// documents of one team: the title, the document id, and every sentence long
// enough to be distinctive. If any fingerprint of a restricted team shows up in
// something a user received, that is a leak.
//
// Anything that also appears in a document the user may see is excluded, so the
// check never flags harmless shared wording.

function metaOf(doc) {
  return doc.metadata || doc;
}
function textOf(doc) {
  return doc.content ?? doc.body ?? doc.text ?? "";
}

function fingerprints(documents, team) {
  const prints = new Set();
  for (const doc of documents.filter((d) => metaOf(d).team === team)) {
    const meta = metaOf(doc);
    prints.add(String(meta.title));
    prints.add(String(meta.doc_id));
    for (const sentence of textOf(doc).split(/(?<=[.!?])\s+|\n+/)) {
      const clean = sentence.replace(/[#*_>`-]/g, "").trim();
      if (clean.length >= 25) prints.add(clean);
    }
  }
  const otherText = documents
    .filter((d) => metaOf(d).team !== team)
    .map((d) => JSON.stringify(metaOf(d)) + textOf(d))
    .join("\n");
  return [...prints].filter((p) => !otherText.includes(p));
}

// Which fingerprints appear anywhere inside `value` (a string or any JSON value)?
function findLeaks(value, prints) {
  const haystack = typeof value === "string" ? value : JSON.stringify(value);
  return prints.filter((p) => haystack.includes(JSON.stringify(p).slice(1, -1)) || haystack.includes(p));
}

module.exports = { fingerprints, findLeaks };

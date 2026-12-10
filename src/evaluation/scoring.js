// Pure scoring helpers for the evaluation. No I/O here, so they are easy to test.

const REFUSAL = "I don't know";

// `acceptable` is a list of [documentTitle, sectionSpec] pairs.
// sectionSpec "5.3" matches a section titled "5.3 Working From Another Country".
// sectionSpec "Annual Leave" matches that exact heading (case-insensitive).
function citationMatches(cited, acceptable) {
  if (!cited || typeof cited.document !== "string" || typeof cited.section !== "string") return false;
  const document = cited.document.trim().toLowerCase();
  const section = cited.section.trim().toLowerCase();
  return acceptable.some(([wantDocument, wantSection]) => {
    if (document !== wantDocument.toLowerCase()) return false;
    const want = wantSection.toLowerCase();
    return /^\d/.test(want) ? section === want || section.startsWith(`${want} `) : section === want;
  });
}

const anyCitationMatches = (citations, acceptable) =>
  Array.isArray(citations) && citations.some((c) => citationMatches(c, acceptable));

// `groups`: every group must be satisfied by at least one of its alternatives.
// `forbidden`: none of these may appear (e.g. the superseded "20 days").
function answerHasFacts(answer, groups, forbidden = []) {
  if (typeof answer !== "string") return false;
  const text = answer.toLowerCase();
  const hasAll = groups.every((alternatives) => alternatives.some((alt) => text.includes(alt.toLowerCase())));
  const hasForbidden = forbidden.some((bad) => text.includes(bad.toLowerCase()));
  return hasAll && !hasForbidden;
}

// The standard refusal: exactly this answer and no citations.
function isStandardRefusal(body) {
  return Boolean(body) && body.answer === REFUSAL && Array.isArray(body.citations) && body.citations.length === 0;
}

// 1-based position of the first search result matching an acceptable citation, or null.
function rankOfFirstMatch(results, acceptable) {
  const index = results.findIndex((r) => citationMatches({ document: r.document, section: r.section }, acceptable));
  return index === -1 ? null : index + 1;
}

const percent = (count, total) => (total === 0 ? null : Math.round((count / total) * 1000) / 10);

module.exports = { REFUSAL, citationMatches, anyCitationMatches, answerHasFacts, isStandardRefusal, rankOfFirstMatch, percent };

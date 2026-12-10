// MODULE 6: Reranking.
//
// Vector search is good at "same topic" but not perfect at ordering. The
// reranker re-scores the candidates using a second signal: how many of the
// question's important words appear in the chunk (and in its headings).
//
//   final score = 0.6 * vector score + 0.4 * keyword score
//
// NOTE: this is a lightweight HEURISTIC reranker, not a neural cross-encoder.
// It needs no network call and is fully deterministic. A stronger reranker can
// replace this function later without changing anything else (same input/output).
//
// Words are weighted by how RARE they are among the candidates (IDF): matching
// "salary" matters more than matching a word that appears in every candidate.

const VECTOR_WEIGHT = 0.6;
const KEYWORD_WEIGHT = 0.4;

const STOPWORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "am", "do", "does", "did",
  "i", "me", "my", "we", "our", "you", "your", "it", "its", "of", "to", "in", "on", "at",
  "for", "from", "by", "with", "and", "or", "but", "if", "as", "that", "this", "these",
  "those", "what", "which", "who", "whom", "when", "where", "how", "why", "can", "could",
  "should", "would", "will", "shall", "may", "must", "have", "has", "had", "get", "about",
  "any", "much", "many", "there", "than", "then", "so", "not", "no", "per",
]);

// Lowercase, split into letters/digits, drop common words, and trim a plural
// "s" so "days" matches "day". Applied identically to question and chunk.
function tokenize(text) {
  return (String(text).toLowerCase().match(/[a-z0-9]+/g) || [])
    .filter((word) => !STOPWORDS.has(word))
    .filter((word) => !(word.length === 1 && /[a-z]/.test(word))) // "company's" leaves a stray "s"
    .map((word) => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word));
}

function keywordScores(question, hits) {
  const queryTerms = [...new Set(tokenize(question))];
  if (queryTerms.length === 0 || hits.length === 0) return hits.map(() => 0);

  const documents = hits.map((hit) => {
    const headingText = [hit.metadata.title, hit.metadata.chapter, hit.metadata.section].join(" ");
    return {
      heading: new Set(tokenize(headingText)),
      all: new Set(tokenize(`${headingText} ${hit.text}`)),
    };
  });

  // Rarer terms (appearing in fewer candidates) count for more.
  const idf = new Map(
    queryTerms.map((term) => {
      const containing = documents.filter((doc) => doc.all.has(term)).length;
      return [term, Math.log(1 + hits.length / (1 + containing))];
    })
  );
  const totalWeight = queryTerms.reduce((sum, term) => sum + idf.get(term), 0);

  const coverage = (termSet) =>
    queryTerms.reduce((sum, term) => sum + (termSet.has(term) ? idf.get(term) : 0), 0) / totalWeight;

  // 0.6: question words found anywhere in the chunk. 0.4: found in its headings.
  return documents.map((doc) => 0.6 * coverage(doc.all) + 0.4 * coverage(doc.heading));
}

/**
 * hits: array from the vector store: { chunk_id, text, metadata, score }
 * Returns NEW objects (the input is not modified), best first, each with
 * vectorScore, keywordScore and the combined score.
 */
function rerank(question, hits) {
  const keyword = keywordScores(question, hits);

  return hits
    .map((hit, index) => {
      const vectorScore = Math.max(0, Math.min(1, hit.score));
      return {
        ...hit,
        vectorScore,
        keywordScore: keyword[index],
        score: VECTOR_WEIGHT * vectorScore + KEYWORD_WEIGHT * keyword[index],
      };
    })
    .sort((a, b) => b.score - a.score || a.chunk_id.localeCompare(b.chunk_id)); // stable, deterministic
}

module.exports = { rerank, tokenize, VECTOR_WEIGHT, KEYWORD_WEIGHT };

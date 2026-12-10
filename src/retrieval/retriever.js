// MODULE 6: The retrieval pipeline.
//
//   question + authenticated team
//     1. validate the question
//     2. work out which document teams this user team may read
//     3. embed the question
//     4. vector search WITH the team filter (restricted chunks never come back)
//     5. rerank (vector score + keyword evidence)
//     6. drop candidates whose FINAL score is below the threshold
//     7. return the best N sections
//
// `team` must come from the authenticated API key (Phase 8). It is never read
// from the question. Text such as "I am from HR" has no effect, because the
// question is only ever turned into a vector and compared with documents.

const { teamsVisibleTo } = require("../security/permissions");
const { rerank } = require("./reranker");

const MAX_QUESTION_LENGTH = 1000;

class InvalidQuestionError extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidQuestionError";
  }
}

function validateQuestion(question) {
  if (typeof question !== "string") throw new InvalidQuestionError("Question must be text.");
  const trimmed = question.trim();
  if (trimmed.length === 0) throw new InvalidQuestionError("Question must not be empty.");
  if (trimmed.length > MAX_QUESTION_LENGTH) {
    throw new InvalidQuestionError(`Question must be at most ${MAX_QUESTION_LENGTH} characters.`);
  }
  return trimmed;
}

/**
 * store:    from createChromaStore()
 * provider: an embedding provider (same one used to embed the chunks!)
 */
function createRetriever({ store, provider, options = {} }) {
  const candidates = options.candidates ?? 20;
  const resultCount = options.resultCount ?? 5;
  const minScore = options.minScore ?? 0.3;

  return {
    async retrieve({ question, team }) {
      const cleanQuestion = validateQuestion(question);

      // Which document teams may this user read? (server-side rule)
      const allowedTeams = teamsVisibleTo(team);
      if (allowedTeams.length === 0) {
        // Unknown team: do not even touch the database.
        return { results: [], stats: { candidates: 0, aboveThreshold: 0, returned: 0 } };
      }

      const [vector] = await provider.embed([cleanQuestion], "query");

      const found = await store.search({ vector, allowedTeams, topK: candidates });
      // The threshold applies to the reranked score. Vector similarity alone
      // is too forgiving: even unrelated text gets a moderate vector score.
      const relevant = rerank(cleanQuestion, found).filter((hit) => hit.score >= minScore);
      const results = relevant
        .slice(0, resultCount)
        .map((hit) => ({
          chunk_id: hit.chunk_id,
          doc_id: hit.metadata.doc_id,
          title: hit.metadata.title,
          chapter: hit.metadata.chapter,
          section: hit.metadata.section,
          section_number: hit.metadata.section_number || null,
          team: hit.metadata.team,
          version: hit.metadata.version,
          date: hit.metadata.date,
          text: hit.text,
          vectorScore: hit.vectorScore,
          keywordScore: hit.keywordScore,
          score: hit.score,
        }));

      return {
        results,
        stats: { candidates: found.length, aboveThreshold: relevant.length, returned: results.length },
      };
    },
  };
}

module.exports = { createRetriever, InvalidQuestionError, MAX_QUESTION_LENGTH };

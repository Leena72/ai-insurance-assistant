// PHASE 11: POST /ask
//
//   Authorization: Bearer <API_KEY>
//   { "question": "How many days of annual leave do employees get?" }
//
// The team is derived from the API key (req.auth). The body is read for
// "question" ONLY: a "team" field, or "I am from HR" inside the question, has no effect.
//
// Success AND refusal both return HTTP 200 in the same shape:
//   { "answer": "...", "citations": [ { "document": "...", "section": "..." } ] }
// A refusal is { "answer": "I don't know", "citations": [] }.
// Errors use { "error": { "code", "message" } } like everywhere else.

const express = require("express");

const { authenticate } = require("../middleware/authenticate");
const { rateLimit } = require("../middleware/rateLimit");
const { sendError } = require("../middleware/errorHandler");
const { InvalidQuestionError, MAX_QUESTION_LENGTH } = require("../retrieval/retriever");

function createAskRouter({ registry, audit, knowledge, logger, limits }) {
  const router = express.Router();

  const byIp = rateLimit({ max: limits.perIpPerMinute, keyFor: (req) => req.ip });
  const byKey = rateLimit({ max: limits.perKeyPerMinute, keyFor: (req) => req.auth.keyId });

  router.post("/ask", byIp, authenticate({ registry, audit }), byKey, async (req, res) => {
    const identity = req.auth;
    const record = (fields) =>
      audit.record({ event: "api_call", endpoint: "POST /ask", team: identity.team, keyId: identity.keyId, ...fields });

    // Input validation
    const body = req.body;
    const question = body && typeof body === "object" && !Array.isArray(body) ? body.question : undefined;
    if (typeof question !== "string" || question.trim() === "") {
      record({ outcome: "invalid", status: 400 });
      return sendError(res, 400, "invalid_request", '"question" must be non-empty text.');
    }
    if (question.trim().length > MAX_QUESTION_LENGTH) {
      record({ outcome: "invalid", status: 400 });
      return sendError(res, 400, "invalid_request", `"question" must be at most ${MAX_QUESTION_LENGTH} characters.`);
    }

    try {
      const outcome = await knowledge.ask(identity, question.trim());
      record({
        query: question,
        outcome: outcome.status,
        reason: outcome.reason,
        status: 200,
        resultCount: outcome.citations.length,
      });
      return res.json({
        answer: outcome.answer,
        citations: outcome.citations.map(({ document, section }) => ({ document, section })),
      });
    } catch (error) {
      if (error instanceof InvalidQuestionError) {
        record({ query: question, outcome: "invalid", status: 400 });
        return sendError(res, 400, "invalid_request", error.message);
      }
      // Our fault or the model provider's. Log privately; tell the client nothing specific.
      logger.error("ask_failed", { error: error.message });
      record({ query: question, outcome: "error", status: 503 });
      return sendError(res, 503, "service_unavailable", "The assistant is temporarily unavailable.");
    }
  });

  return router;
}

module.exports = { createAskRouter };

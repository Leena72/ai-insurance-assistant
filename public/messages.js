// Pure helper functions for the chat page. No DOM access here, so they can be
// unit-tested in Node (see tests/frontend.test.js) and also loaded by the browser.
//
// SECURITY NOTE: nothing in this file decides who may read what. That is the
// server's job, based on the API key. These helpers only turn server replies
// into friendly text.

(function (root) {
  "use strict";

  var MAX_QUESTION_LENGTH = 1000; // same limit as the server
  var REFUSAL_TEXT = "I don't know";

  // Checks the question BEFORE sending, only to save a round trip.
  // The server validates again and is the one that counts.
  function validateQuestion(text) {
    var value = typeof text === "string" ? text.trim() : "";
    if (value === "") return { ok: false, message: "Type a question first." };
    if (value.length > MAX_QUESTION_LENGTH) {
      return { ok: false, message: "Questions can be at most " + MAX_QUESTION_LENGTH + " characters." };
    }
    return { ok: true, value: value };
  }

  // The standard refusal: exactly this answer and no citations.
  function isRefusal(reply) {
    return Boolean(reply) && reply.answer === REFUSAL_TEXT && Array.isArray(reply.citations) && reply.citations.length === 0;
  }

  // Accepts only the documented success shape. Anything else is treated as an error
  // instead of being displayed.
  function isValidReply(reply) {
    if (!reply || typeof reply !== "object" || typeof reply.answer !== "string" || !Array.isArray(reply.citations)) {
      return false;
    }
    return reply.citations.every(function (c) {
      return c && typeof c.document === "string" && typeof c.section === "string";
    });
  }

  function formatCitation(citation) {
    return citation.document + " \u2014 " + citation.section;
  }

  // Turns a failed HTTP response (or a network failure) into text for the user.
  // Only the 400 message from the server is shown, because the server wrote it for
  // the user. Everything else gets fixed wording, so no internal detail is ever shown.
  function describeFailure(failure) {
    var status = failure && failure.status;
    if (failure && failure.networkError) {
      return failure.timedOut
        ? "The request took too long. Please try again."
        : "Could not reach the server. Is it running?";
    }
    if (status === 401) return "That API key was not accepted. Check the key you entered for this team.";
    if (status === 429) {
      var seconds = parseInt(failure.retryAfter, 10);
      return Number.isFinite(seconds) && seconds > 0
        ? "Too many requests. Try again in " + seconds + " seconds."
        : "Too many requests. Please wait a moment and try again.";
    }
    if (status === 400) {
      var message = failure.body && failure.body.error && failure.body.error.message;
      return typeof message === "string" && message ? message : "That question could not be processed.";
    }
    if (status === 503) return "The assistant is temporarily unavailable. Please try again soon.";
    return "Something went wrong (code " + (status || "unknown") + "). Please try again.";
  }

  var api = {
    MAX_QUESTION_LENGTH: MAX_QUESTION_LENGTH,
    REFUSAL_TEXT: REFUSAL_TEXT,
    validateQuestion: validateQuestion,
    isRefusal: isRefusal,
    isValidReply: isValidReply,
    formatCitation: formatCitation,
    describeFailure: describeFailure,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api; // Node (tests)
  else root.AskMessages = api; // browser
})(typeof self !== "undefined" ? self : this);

// Every error and refusal in the API uses ONE shape:
//   { "error": { "code": "...", "message": "..." } }
// A consistent shape means clients (and security tests) can rely on it.

function sendError(res, status, code, message) {
  return res.status(status).json({ error: { code, message } });
}

// Runs when no route matched the request.
function notFoundHandler(req, res) {
  return sendError(res, 404, "not_found", "Not found.");
}

// Runs when any route throws. Express recognises it by its 4 parameters.
function createErrorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return function errorHandler(err, req, res, next) {
    // Malformed JSON body or body too large.
    if (err.type === "entity.parse.failed") {
      return sendError(res, 400, "invalid_request", "Request body is not valid JSON.");
    }
    if (err.type === "entity.too.large") {
      return sendError(res, 413, "payload_too_large", "Request body is too large.");
    }

    // Anything else is OUR bug. Log details privately, tell the client nothing.
    logger.error("unhandled_error", { path: req.path, error: err.message });
    return sendError(res, 500, "internal_error", "Internal server error.");
  };
}

module.exports = { sendError, notFoundHandler, createErrorHandler };

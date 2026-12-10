// Logs one line per HTTP request after it finishes.
// We deliberately log only method, path (no query string), status and
// duration. Headers (which contain the API key) and bodies (which contain
// user questions) are never logged here.
// The full audit log (team, tool, query, outcome) is built in a later phase.

function requestLogger(logger) {
  return function logRequest(req, res, next) {
    const startedAt = process.hrtime.bigint();

    res.on("finish", () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      logger.info("http_request", {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Math.round(durationMs * 100) / 100,
      });
    });

    next();
  };
}

module.exports = { requestLogger };

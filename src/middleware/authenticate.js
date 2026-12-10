// Express middleware: requires "Authorization: Bearer <API_KEY>".
//
// On success it sets  req.auth = { keyId, team, allowedTeams }  and nothing
// else ever sets the team. Route handlers must read the team from req.auth only.
//
// On any failure the client gets the SAME 401 response, whether the key was
// missing, malformed, wrong or revoked. The precise reason goes to the audit
// log (never the key itself).

const { sendError } = require("./errorHandler");

// "Bearer" + one space + a token made of safe characters only.
const BEARER_PATTERN = /^Bearer ([A-Za-z0-9._~+/=-]{1,512})$/i;

const NO_OP_AUDIT = { record() {} };

function authenticate({ registry, audit = NO_OP_AUDIT }) {
  function reject(req, res, reason) {
    audit.record({
      event: "auth_failed",
      endpoint: `${req.method} ${req.path}`,
      team: null,
      outcome: "unauthorized",
      status: 401,
      reason, // internal only
    });
    res.set("WWW-Authenticate", "Bearer");
    return sendError(res, 401, "unauthorized", "Invalid or missing API key.");
  }

  return function requireApiKey(req, res, next) {
    const header = req.get("authorization");
    if (!header) return reject(req, res, "missing");

    const parts = BEARER_PATTERN.exec(header);
    if (!parts) return reject(req, res, "malformed");

    const result = registry.authenticate(parts[1]);
    if (!result.ok) return reject(req, res, result.reason);

    req.auth = result.identity;
    return next();
  };
}

module.exports = { authenticate };

// PHASE 12: Audit log. One JSON line per API call or MCP tool call.
//
// Each line records: when, which team, which tool/endpoint, the query, the outcome.
//
// What can NEVER get in:
//   * Raw API keys: the log only knows the key's id ("hr", "finance", ...), and any
//     long key-like token inside a question is replaced with [REDACTED].
//   * Document text: record() copies ONLY the fields listed in ALLOWED_FIELDS.
//     Retrieved text is not a field, so it cannot be written, even by mistake.
//   * Log injection: newlines and control characters are flattened to spaces.

const fs = require("fs");
const path = require("path");

const ALLOWED_FIELDS = [
  "event", // "api_call" | "tool_call" | "auth_failed"
  "tool", // MCP tool name
  "endpoint", // e.g. "POST /ask"
  "team", // the authenticated user's team (null if not authenticated)
  "keyId", // which key was used (an id like "hr", never the key)
  "query", // the user's question or search text
  "outcome", // "answered" | "refused" | "found" | "not_found" | "unauthorized" | "invalid" | "error" ...
  "reason", // short internal reason code
  "status", // HTTP-style status code
  "resultCount", // how many results were returned (a number, not the results)
];

const MAX_QUERY_LENGTH = 500;
const MAX_FIELD_LENGTH = 200;

// Anything that looks like a key or token (32+ key-safe characters) is hidden.
const KEY_LIKE = /[A-Za-z0-9._~+/=-]{32,}/g;

function flatten(text) {
  return String(text).replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
}

function cleanQuery(query) {
  return flatten(query).replace(KEY_LIKE, "[REDACTED]").slice(0, MAX_QUERY_LENGTH);
}

function cleanValue(value) {
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  return flatten(value).slice(0, MAX_FIELD_LENGTH);
}

/**
 * file: path of the log file (created if missing). Optional.
 * sink: an array that also receives each entry (handy in tests). Optional.
 */
function createAuditLog({ file, sink } = {}) {
  if (file) fs.mkdirSync(path.dirname(file), { recursive: true });

  return {
    record(entry) {
      const line = { timestamp: new Date().toISOString() };

      for (const field of ALLOWED_FIELDS) {
        if (entry[field] === undefined) continue;
        line[field] = field === "query" ? cleanQuery(entry[field]) : cleanValue(entry[field]);
      }

      if (sink) sink.push(line);
      if (file) fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
      return line;
    },
  };
}

module.exports = { createAuditLog, ALLOWED_FIELDS };

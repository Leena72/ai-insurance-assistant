// MODULE 5: API key authentication.
//
// Used by BOTH the REST API (Express middleware) and the MCP server, so the
// rules are written once and cannot drift apart.
//
//   token (from the Authorization header)  ->  identity { keyId, team, allowedTeams }
//
// The team comes ONLY from which key matched. Nothing else (question, body,
// query string, model output) is ever consulted.
//
// How keys are kept safe:
//   * Only SHA-256 hashes are held in memory after startup (not the raw keys).
//   * Every comparison uses crypto.timingSafeEqual, and we compare against ALL
//     stored hashes without stopping early, so response time does not reveal
//     how close a wrong guess was.
//   * Revocation wins: a key whose hash is on the revoked list is rejected even
//     if it is also configured as an active key.

const crypto = require("crypto");
const { teamsVisibleTo } = require("./permissions");

const sha256 = (text) => crypto.createHash("sha256").update(text).digest();

// Hex hash of a key. Used to build the REVOKED_KEY_HASHES list.
function hashKey(secret) {
  return sha256(secret).toString("hex");
}

/**
 * keys:             [{ id, team, secret }]   (from config.auth.keys)
 * revokedKeyHashes: ["<64 hex chars>", ...]  (from config.auth.revokedKeyHashes)
 */
function createKeyRegistry({ keys, revokedKeyHashes = [] }) {
  const active = keys.map((key) => {
    const allowedTeams = teamsVisibleTo(key.team);
    if (allowedTeams.length === 0) throw new Error(`API key "${key.id}" has an unknown team.`);
    return { id: key.id, team: key.team, allowedTeams, hash: sha256(key.secret) };
  });
  const revoked = revokedKeyHashes.map((hash) => Buffer.from(hash, "hex"));

  return {
    /**
     * Returns { ok: true, identity } or { ok: false, reason }.
     * `reason` ("missing" | "invalid" | "revoked") is for the AUDIT LOG only.
     * Callers must send the client the same generic 401 for all of them.
     */
    authenticate(token) {
      if (typeof token !== "string" || token.length === 0) return { ok: false, reason: "missing" };

      const candidate = sha256(token);

      // No early exit: always compare against everything.
      let match = null;
      for (const key of active) {
        if (crypto.timingSafeEqual(candidate, key.hash)) match = key;
      }
      let isRevoked = false;
      for (const hash of revoked) {
        if (crypto.timingSafeEqual(candidate, hash)) isRevoked = true;
      }

      if (isRevoked) return { ok: false, reason: "revoked" };
      if (!match) return { ok: false, reason: "invalid" };

      return {
        ok: true,
        identity: Object.freeze({ keyId: match.id, team: match.team, allowedTeams: match.allowedTeams }),
      };
    },
  };
}

module.exports = { createKeyRegistry, hashKey };

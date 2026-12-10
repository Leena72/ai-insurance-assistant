// The ONE place that decides which document teams a user team may read.
//
//   hr      -> documents tagged hr + all
//   finance -> documents tagged finance + all
//   general -> documents tagged all only
//
// "user team" comes from the authenticated API key (Phase 8). It is NEVER
// taken from a question, request body, query string or model output.
// An unknown team gets an empty list, which means: see nothing (fail closed).

const DOCUMENT_TEAMS = Object.freeze(["hr", "finance", "all"]);

const VISIBLE_DOCUMENT_TEAMS = Object.freeze({
  hr: Object.freeze(["hr", "all"]),
  finance: Object.freeze(["finance", "all"]),
  general: Object.freeze(["all"]),
});

function teamsVisibleTo(userTeam) {
  // Must be a real string. Without this check JavaScript would quietly turn
  // the array ["hr"] or an object into the text "hr" when used as a key.
  if (typeof userTeam !== "string") return Object.freeze([]);

  return Object.prototype.hasOwnProperty.call(VISIBLE_DOCUMENT_TEAMS, userTeam)
    ? VISIBLE_DOCUMENT_TEAMS[userTeam]
    : Object.freeze([]);
}

// Used by the vector store: refuses anything that is not a non-empty list of
// known document teams, so a bad value can never turn into "no filter".
function assertValidAllowedTeams(allowedTeams) {
  const valid =
    Array.isArray(allowedTeams) &&
    allowedTeams.length > 0 &&
    allowedTeams.every((team) => DOCUMENT_TEAMS.includes(team));

  if (!valid) {
    throw new Error("Access check failed: allowedTeams must be a non-empty list of known teams.");
  }
}

module.exports = { DOCUMENT_TEAMS, teamsVisibleTo, assertValidAllowedTeams };

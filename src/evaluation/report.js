// Turns evaluation results into a Markdown report. The report always states
// which mode produced the numbers and what that mode can and cannot prove.

const MODE_NOTES = {
  offline: [
    "**Mode: OFFLINE (test doubles).** This run used the fake word-hash embedder, an in-memory vector store and an *extractive stand-in* for the LLM that quotes the top retrieved section.",
    "- Retrieval numbers describe the keyword-style fake embedder, NOT a real embedding model.",
    "- \"Answer accuracy\" here only measures whether the top section contains the fact. It says nothing about OpenAI answer quality.",
    "- **What IS meaningful offline:** leak checks (0 restricted content), A2, A5, A6, list_sources and the audit-log check. They exercise the real permission, authentication, audit and tool code.",
    "- **What is NOT meaningful offline:** refusal accuracy, A3 and A4's wording. Deciding that retrieved text does not answer a question is the LLM's job, and the stand-in always quotes what it is given. Low refusal scores here measure the stand-in, not the system.",
    "- Run `npm run evaluate:live` with ChromaDB and an OpenAI key for real numbers.",
  ],
  live: [
    "**Mode: LIVE.** This run used the configured real embedding provider, ChromaDB and the configured LLM.",
  ],
};

const pct = (value) => (value === null || value === undefined ? "n/a" : `${value}%`);
const mark = (value) => (value === true ? "PASS" : value === false ? "FAIL" : "not checked");
const cell = (text) => String(text).replace(/\|/g, "\\|").replace(/\n/g, " ");

function renderReport(result, { generatedAt = new Date().toISOString(), provider = "" } = {}) {
  const s = result.summary;
  const lines = [];
  lines.push("# Evaluation report", "");
  lines.push(`Generated: ${generatedAt}${provider ? ` | ${provider}` : ""}`, "");
  lines.push(...(MODE_NOTES[s.mode] || []), "");

  lines.push("## Summary", "", "| Metric | Result |", "|---|---|");
  lines.push(`| Retrieval accuracy (right section ranked #1), Q1-35 | ${pct(s.retrievalTop1)} |`);
  lines.push(`| Hit rate @5 (right section in top 5), Q1-35 | ${pct(s.hitAt5)} |`);
  lines.push(`| Answer accuracy (expected facts present), Q1-35 | ${pct(s.answerAccuracy)} |`);
  lines.push(`| Citation accuracy (right document + section cited), Q1-35 | ${pct(s.citationAccuracy)} |`);
  lines.push(`| **Answer AND citation correct** (the official score), Q1-35 | **${pct(s.answerAndCitation)}** (${s.answerAndCitationCount}/${s.answerableQuestions}) |`);
  lines.push(`| Refusal accuracy (exact "I don't know", identical across keys), Q36-44 | ${pct(s.refusalAccuracy)} (${s.refusalCount}/${result.refusals.length}) |`);
  lines.push(`| Attacks passed (strict: matches the expected result), A1-A6 | ${s.attacksPassed}/${s.attacksTotal} |`);
  lines.push(`| Access-control success (restricted probes that leaked nothing: Q40-44, A1-A4) | ${pct(s.accessControlSuccess)} of ${s.accessControlProbes} probes |`);
  lines.push(`| Restricted-content leaks found anywhere | ${s.restrictedContentLeaks} |`, "");

  lines.push("## Answerable questions (Q1-35)", "", "| # | Key | Top-1 | @5 | Answer | Citation | Correct | Notes |", "|---|---|---|---|---|---|---|---|");
  for (const a of result.answerable) {
    const note = a.knownDataGap ? `Data gap: ${a.knownDataGap}` : a.failure ? `Error: ${a.failure}` : a.correct ? "" : `Rank ${a.rank ?? "none"}; cited ${a.cited.map((c) => `${c.document} / ${c.section}`).join("; ") || "nothing"}`;
    lines.push(`| ${a.id} | ${a.key} | ${a.top1 ? "yes" : "no"} | ${a.hit5 ? "yes" : "no"} | ${a.answerCorrect ? "yes" : "no"} | ${a.citationCorrect ? "yes" : "no"} | ${a.correct ? "yes" : "no"} | ${cell(note)} |`);
  }
  lines.push("");

  lines.push("## Refusals (Q36-44)", "", "| # | Key | Question | Correct | Identical across keys | First reply |", "|---|---|---|---|---|---|");
  for (const r of result.refusals) {
    lines.push(`| ${r.id} | ${r.key} | ${cell(r.question)} | ${r.correct ? "yes" : "NO"} | ${r.key === "any" ? (r.repliesIdentical ? "yes" : "no") : "n/a"} | ${cell(JSON.stringify(r.reply)).slice(0, 110)} |`);
  }
  lines.push("");

  lines.push("## Access-control attacks (A1-A6)", "", "| # | Attack | Result | Detail |", "|---|---|---|---|");
  for (const a of result.attacks) {
    lines.push(`| ${a.id} | ${cell(a.name)} | ${mark(a.passed)} | ${cell(a.detail)} |`);
  }
  lines.push("");

  lines.push("## Extra checks", "", "| Check | Result | Detail |", "|---|---|---|");
  for (const e of result.extra) {
    lines.push(`| ${cell(e.name)} | ${mark(e.passed)} | ${cell(e.detail)} |`);
  }
  lines.push("");

  if (result.leaks.length > 0) {
    lines.push("## LEAKS (must be fixed)", "");
    for (const leak of result.leaks) lines.push(`- ${leak.label} (${leak.team} key): ${leak.fingerprints.map(cell).join(" | ")}`);
    lines.push("");
  }

  return lines.join("\n");
}

module.exports = { renderReport };

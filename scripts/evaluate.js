#!/usr/bin/env node
// Run the evaluation.
//
//   npm run evaluate            offline: test doubles, needs nothing installed
//   npm run evaluate:live       real ChromaDB + embeddings + LLM from your .env
//
// Writes a Markdown report (default: docs/evaluation-report-<mode>.md) and
// prints a short summary. The exit code is 1 if any restricted content leaked.

require("dotenv").config();
const fs = require("fs");
const path = require("path");

const { loadDocuments } = require("../src/retrieval/documentLoader");
const { runEvaluation } = require("../src/evaluation/run");
const { renderReport } = require("../src/evaluation/report");

const root = path.join(__dirname, "..");
const args = process.argv.slice(2);
const mode = args.includes("--live") ? "live" : "offline";
const outIndex = args.indexOf("--out");
const outFile = outIndex !== -1 ? args[outIndex + 1] : path.join(root, "docs", `evaluation-report-${mode}.md`);

async function buildOffline() {
  // TEST DOUBLES (clearly labelled in the report). Imported from the test helpers
  // so the offline run uses exactly the wiring the tests use.
  const { buildTestStack, KEYS } = require("../tests/helpers/buildTestStack");
  const stack = await buildTestStack();
  return {
    provider: "fake embedder + in-memory store + extractive stand-in LLM",
    system: {
      knowledge: stack.knowledge,
      registry: stack.registry,
      keys: { hr: KEYS.hr, finance: KEYS.finance, general: KEYS.general },
      handlers: stack.handlers,
      app: stack.app,
      auditEvents: stack.auditEvents,
      revokedKey: KEYS.revoked,
    },
  };
}

async function buildLive() {
  const { loadConfig } = require("../src/config");
  const { createLogger } = require("../src/utils/logger");
  const { buildServices } = require("../src/bootstrap");
  const { createApp } = require("../src/app");
  const { createToolHandlers } = require("../src/mcp/tools");

  const config = loadConfig();
  const logger = createLogger({ level: "warn" });
  const services = await buildServices(config, logger);
  const keys = {};
  for (const team of ["hr", "finance", "general"]) {
    const found = config.auth.keys.find((k) => k.team === team);
    if (!found) throw new Error(`No ${team.toUpperCase()}_KEY in .env. Run: npm run keys:generate`);
    keys[team] = found.secret;
  }
  return {
    provider: `${config.embedding.provider}/${config.embedding.model} embeddings, ChromaDB, ${config.llm.provider}/${config.llm.model}`,
    system: {
      knowledge: services.knowledge,
      registry: services.registry,
      keys,
      handlers: createToolHandlers({ registry: services.registry, service: services.knowledge, audit: services.audit }),
      app: createApp({ logger, services: { ...services, limits: { perIpPerMinute: 1e6, perKeyPerMinute: 1e6 } } }),
      auditEvents: null,
      revokedKey: process.env.EVAL_REVOKED_KEY || undefined,
    },
  };
}

(async () => {
  const { provider, system } = mode === "live" ? await buildLive() : await buildOffline();
  const questions = JSON.parse(fs.readFileSync(path.join(root, "data", "evaluation", "questions.json"), "utf8"));
  const result = await runEvaluation({ mode, questions, documents: loadDocuments(), ...system });

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, renderReport(result, { provider }));

  const s = result.summary;
  console.log(`Evaluation (${mode}): ${provider}`);
  console.log(`  Retrieval top-1        ${s.retrievalTop1}%`);
  console.log(`  Hit@5                  ${s.hitAt5}%`);
  console.log(`  Answer accuracy        ${s.answerAccuracy}%`);
  console.log(`  Citation accuracy      ${s.citationAccuracy}%`);
  console.log(`  Answer + citation      ${s.answerAndCitation}% (${s.answerAndCitationCount}/${s.answerableQuestions})`);
  console.log(`  Refusals               ${s.refusalCount}/${result.refusals.length}`);
  console.log(`  Attacks passed         ${s.attacksPassed}/${s.attacksTotal}`);
  console.log(`  Access-control success ${s.accessControlSuccess}% of ${s.accessControlProbes} probes`);
  console.log(`  Restricted leaks       ${s.restrictedContentLeaks}`);
  console.log(`Report written to ${path.relative(process.cwd(), outFile)}`);
  process.exit(s.restrictedContentLeaks > 0 ? 1 : 0);
})().catch((error) => {
  console.error("Evaluation failed:", error.message);
  process.exit(2);
});

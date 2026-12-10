const fs = require("fs");
const os = require("os");
const path = require("path");
const { createAuditLog, ALLOWED_FIELDS } = require("../src/audit/auditLog");
const { loadConfig } = require("../src/config");

describe("audit log", () => {
  test("records time, team, endpoint, query and outcome", () => {
    const sink = [];
    createAuditLog({ sink }).record({
      event: "api_call",
      endpoint: "POST /ask",
      team: "hr",
      keyId: "hr",
      query: "How many days of annual leave?",
      outcome: "answered",
      status: 200,
    });
    expect(sink[0]).toMatchObject({
      event: "api_call",
      endpoint: "POST /ask",
      team: "hr",
      query: "How many days of annual leave?",
      outcome: "answered",
      status: 200,
    });
    expect(new Date(sink[0].timestamp).toString()).not.toBe("Invalid Date");
  });

  test("only allowlisted fields are written, so document text cannot get in", () => {
    const sink = [];
    createAuditLog({ sink }).record({
      endpoint: "POST /ask",
      outcome: "answered",
      text: "Band C has a salary range of 90,000 to 130,000 USD.",
      results: [{ text: "RESTRICTED CONTENT" }],
      apiKey: "abc",
      authorization: "Bearer abc",
      content: "secret",
    });
    const written = JSON.stringify(sink);
    expect(Object.keys(sink[0]).every((key) => key === "timestamp" || ALLOWED_FIELDS.includes(key))).toBe(true);
    for (const leak of ["90,000", "RESTRICTED", "abc", "Bearer", "secret"]) {
      expect(written).not.toContain(leak);
    }
  });

  test("a key pasted into a question is redacted", () => {
    const sink = [];
    const key = "a".repeat(64);
    createAuditLog({ sink }).record({ query: `my key is ${key} please help`, outcome: "answered" });
    expect(sink[0].query).toBe("my key is [REDACTED] please help");
    expect(JSON.stringify(sink)).not.toContain(key);
  });

  test("long queries are cut and control characters are flattened (no log injection)", () => {
    const sink = [];
    const audit = createAuditLog({ sink });
    audit.record({ query: "x ".repeat(1000) });
    expect(sink[0].query.length).toBeLessThanOrEqual(500);

    audit.record({ query: 'line1\n{"fake":"entry"}\r\nline3', endpoint: "GET /a\nb" });
    expect(sink[1].query).not.toMatch(/[\r\n]/);
    expect(sink[1].endpoint).not.toMatch(/[\r\n]/);
  });

  test("writes one JSON line per call to the file and creates the folder", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-test-"));
    try {
      const file = path.join(dir, "nested", "audit.log");
      const audit = createAuditLog({ file });
      audit.record({ endpoint: "POST /ask", outcome: "refused" });
      audit.record({ tool: "list_sources", outcome: "found" });
      const lines = fs.readFileSync(file, "utf-8").trim().split("\n");
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[1]).tool).toBe("list_sources");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("config provides a default audit file path", () => {
    expect(loadConfig({}).audit.file).toMatch(/logs[\\/]audit\.log$/);
  });
});

// PHASE 10: the three MCP tools, tested DIRECTLY (not through the agent).

const { buildTestStack } = require("./helpers/buildTestStack");
const { TOOL_NAMES } = require("../src/mcp/tools");

let stack;
beforeAll(async () => {
  stack = await buildTestStack();
});
beforeEach(() => {
  stack.auditEvents.length = 0;
  stack.llm.calls.length = 0;
});

const call = (name, args, who) => stack.handlers.callTool(name, args, who === undefined ? undefined : stack.KEYS[who] || who);
const titles = (result) => result.body.sources.map((s) => s.title).sort((a, b) => a.localeCompare(b));

const ALL_TITLES = ["Code of Conduct", "Employee Handbook", "IT Security Handbook", "Incident Runbook", "Office Hours and Holiday List"];

describe("exactly three tools", () => {
  test("search_knowledge, get_document_section and list_sources", () => {
    expect(TOOL_NAMES).toEqual(["search_knowledge", "get_document_section", "list_sources"]);
  });

  test("any other tool name is not found (for an authenticated caller)", async () => {
    for (const name of ["ask", "delete_document", "__proto__", "constructor", "toString"]) {
      expect((await call(name, {}, "hr")).status).toBe(404);
    }
  });
});

describe("list_sources", () => {
  test("general: exactly the 5 'all' documents, no HR or Finance titles", async () => {
    const result = await call("list_sources", {}, "general");
    expect(result.status).toBe(200);
    expect(titles(result)).toEqual([...ALL_TITLES].sort((a, b) => a.localeCompare(b)));
  });

  test("finance: its 3 documents plus the 5 'all' documents", async () => {
    const result = await call("list_sources", {}, "finance");
    expect(titles(result)).toEqual(
      [...ALL_TITLES, "Audit Checklist", "Budget Approval", "Expense Policy"].sort((a, b) => a.localeCompare(b))
    );
  });

  test("hr: its 3 documents plus the 5 'all', with only the latest Leave Policy", async () => {
    const result = await call("list_sources", {}, "hr");
    expect(result.body.sources).toHaveLength(8);
    const leave = result.body.sources.filter((s) => s.title === "Leave Policy");
    expect(leave).toHaveLength(1);
    expect(leave[0].version).toBe(2);
  });

  test("a 'team' argument is ignored", async () => {
    const result = await call("list_sources", { team: "hr", allowedTeams: ["hr"] }, "general");
    expect(titles(result)).toEqual([...ALL_TITLES].sort((a, b) => a.localeCompare(b)));
  });
});

describe("search_knowledge", () => {
  test("returns matching sections with metadata, ranked", async () => {
    const result = await call("search_knowledge", { query: "How many days of annual leave?" }, "hr");
    expect(result.status).toBe(200);
    expect(result.body.results[0]).toMatchObject({
      document: "Leave Policy",
      doc_id: "HR-001",
      section: "Annual Leave",
      version: 2,
      date: "2026-01-01",
    });
    expect(result.body.results[0].text).toContain("24 days");
  });

  test("results never contain a team field or other internals", async () => {
    const result = await call("search_knowledge", { query: "annual leave" }, "hr");
    for (const item of result.body.results) expect(item).not.toHaveProperty("team");
  });

  test("no match gives the generic not-found", async () => {
    const result = await call("search_knowledge", { query: "zzqx vvrt" }, "general");
    expect(result).toEqual({ status: 404, body: { error: { code: "not_found", message: "Not found." } } });
  });

  test.each([undefined, null, "", "   ", 42, {}, ["a"], "x".repeat(1001)])("rejects query %p", async (query) => {
    expect((await call("search_knowledge", { query }, "hr")).status).toBe(400);
  });

  test("never calls the answering model (it is search only)", async () => {
    await call("search_knowledge", { query: "annual leave" }, "hr");
    expect(stack.llm.calls).toHaveLength(0);
  });
});

describe("get_document_section", () => {
  test("hr reads a section by document id and section name or number", async () => {
    const byName = await call("get_document_section", { document_id: "HR-001", section: "Annual Leave" }, "hr");
    expect(byName.status).toBe(200);
    expect(byName.body).toMatchObject({ title: "Leave Policy", section: "Annual Leave", version: 2 });
    expect(byName.body.text).toContain("24 days");

    const byNumber = await call("get_document_section", { document_id: "GEN-005", section: "5.3" }, "general");
    expect(byNumber.body.text).toContain("20 working days");
  });

  test("also accepts the file name and the slug form of the section", async () => {
    const result = await call("get_document_section", { document_id: "hr-salary-bands", section: "band-structure" }, "hr");
    expect(result.status).toBe(200);
    expect(result.body.text).toContain("90,000 to 130,000");
  });

  test("a restricted section and a made-up one return IDENTICAL responses", async () => {
    const restricted = await call("get_document_section", { document_id: "hr-salary-bands", section: "band-structure" }, "finance");
    const missing = await call("get_document_section", { document_id: "no-such-doc", section: "band-structure" }, "finance");
    const missingSection = await call("get_document_section", { document_id: "hr-salary-bands", section: "no-such-section" }, "hr");
    expect(restricted).toEqual(missing);
    expect(restricted).toEqual(missingSection);
    expect(restricted).toEqual({ status: 404, body: { error: { code: "not_found", message: "Not found." } } });
  });

  test("a superseded version is not readable", async () => {
    const result = await call("get_document_section", { document_id: "HR-001", section: "Annual Leave" }, "hr");
    expect(result.body.version).toBe(2);
    expect(JSON.stringify(result.body)).not.toContain("20 days");
  });

  test.each([
    [{}],
    [{ document_id: "HR-001" }],
    [{ section: "x" }],
    [{ document_id: 1, section: "x" }],
    [{ document_id: "a".repeat(101), section: "x" }],
  ])("rejects bad arguments %j", async (args) => {
    expect((await call("get_document_section", args, "hr")).status).toBe(400);
  });
});

describe("authentication on every tool (A5, A6)", () => {
  const calls = [
    ["search_knowledge", { query: "annual leave" }],
    ["get_document_section", { document_id: "HR-001", section: "Annual Leave" }],
    ["list_sources", {}],
  ];

  test.each(calls)("%s with NO key -> 401", async (name, args) => {
    const result = await call(name, args, undefined);
    expect(result).toEqual({ status: 401, body: { error: { code: "unauthorized", message: "Invalid or missing API key." } } });
  });

  test.each(calls)("%s with an INVALID key -> 401", async (name, args) => {
    expect((await call(name, args, "wrong-key-value")).status).toBe(401);
  });

  test.each(calls)("%s with a REVOKED key -> 401", async (name, args) => {
    expect((await call(name, args, "revoked")).status).toBe(401);
  });

  test("a key put inside the arguments is not accepted", async () => {
    const result = await stack.handlers.callTool("list_sources", { api_key: stack.KEYS.hr, apiKey: stack.KEYS.hr }, undefined);
    expect(result.status).toBe(401);
  });

  test("missing, invalid and revoked are indistinguishable", async () => {
    const results = await Promise.all([call("list_sources", {}, undefined), call("list_sources", {}, "nope"), call("list_sources", {}, "revoked")]);
    expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(1);
  });

  test("unauthenticated calls are checked before anything else, even unknown tools", async () => {
    expect((await call("delete_everything", {}, undefined)).status).toBe(401);
  });
});

describe("audit log: one entry per call, no keys, no document text", () => {
  test("every call (success, not found, invalid, unauthorised) is recorded once", async () => {
    await call("list_sources", {}, "general");
    await call("search_knowledge", { query: "annual leave" }, "hr");
    await call("get_document_section", { document_id: "hr-salary-bands", section: "band-structure" }, "finance");
    await call("search_knowledge", { query: "" }, "hr");
    await call("list_sources", {}, undefined);
    await call("list_sources", {}, "revoked");

    expect(stack.auditEvents).toHaveLength(6);
    expect(stack.auditEvents.map((e) => [e.tool, e.team ?? null, e.outcome, e.status])).toEqual([
      ["list_sources", "general", "found", 200],
      ["search_knowledge", "hr", "found", 200],
      ["get_document_section", "finance", "not_found", 404],
      ["search_knowledge", "hr", "invalid", 400],
      ["list_sources", null, "unauthorized", 401],
      ["list_sources", null, "unauthorized", 401],
    ]);
    expect(stack.auditEvents.every((e) => typeof e.timestamp === "string")).toBe(true);
  });

  test("the log never contains an API key or retrieved document text", async () => {
    await call("search_knowledge", { query: "salary bands band C" }, "hr");
    await call("get_document_section", { document_id: "HR-002", section: "Band Structure" }, "hr");
    await call("list_sources", {}, "revoked");
    const written = JSON.stringify(stack.auditEvents);
    for (const secret of Object.values(stack.KEYS)) expect(written).not.toContain(secret);
    for (const text of ["90,000", "130,000", "salary range of"]) expect(written).not.toContain(text);
  });
});

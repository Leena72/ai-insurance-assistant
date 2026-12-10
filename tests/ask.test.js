// PHASE 11: POST /ask over HTTP.

const request = require("supertest");
const { buildTestStack } = require("./helpers/buildTestStack");
const { ANSWER_SYSTEM_PROMPT } = require("../src/agent/agent");

let stack;
beforeAll(async () => {
  stack = await buildTestStack();
});
beforeEach(() => {
  stack.auditEvents.length = 0;
  stack.llm.calls.length = 0;
});

const ask = (key, body) => {
  const req = request(stack.app).post("/ask");
  if (key) req.set("Authorization", `Bearer ${key}`);
  return req.send(body);
};

describe("successful answers", () => {
  test("returns the answer and citations in the documented shape", async () => {
    const res = await ask(stack.KEYS.hr, { question: "How many days of annual leave do employees get?" });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["answer", "citations"]);
    expect(res.body.answer).toContain("24 days");
    expect(res.body.citations).toEqual([{ document: "Leave Policy", section: "Annual Leave" }]);
  });

  test("a handbook question cites the numbered subsection", async () => {
    const res = await ask(stack.KEYS.general, { question: "How many days a year can I work from another country?" });
    expect(res.status).toBe(200);
    expect(res.body.citations).toEqual([{ document: "Employee Handbook", section: "5.3 Working From Another Country" }]);
  });

  test("citations expose only document and section (no ids, no team, no chunk ids)", async () => {
    const res = await ask(stack.KEYS.hr, { question: "annual leave days" });
    for (const citation of res.body.citations) expect(Object.keys(citation).sort()).toEqual(["document", "section"]);
  });
});

describe("refusals share the success format", () => {
  test("an unanswerable question returns 200 with exactly \"I don't know\" and no citations", async () => {
    const res = await ask(stack.KEYS.general, { question: "zzqx vvrt" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ answer: "I don't know", citations: [] });
  });

  test("the model refusing gives the identical body", async () => {
    const refusing = await buildTestStack({
      respond: (system, user) =>
        system === ANSWER_SYSTEM_PROMPT ? JSON.stringify({ answerable: false, answer: "", citations: [] }) : user,
    });
    const res = await request(refusing.app)
      .post("/ask")
      .set("Authorization", `Bearer ${refusing.KEYS.hr}`)
      .send({ question: "annual leave days" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ answer: "I don't know", citations: [] });
  });
});

describe("input validation", () => {
  test.each([
    [{}],
    [{ question: "" }],
    [{ question: "   " }],
    [{ question: 42 }],
    [{ question: ["a"] }],
    [{ question: { text: "a" } }],
    [{ question: "x".repeat(1001) }],
    [[]],
    [null],
  ])("rejects body %j with 400 in the standard error shape", async (body) => {
    const res = await ask(stack.KEYS.hr, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_request");
  });

  test("a missing body and malformed JSON are 400", async () => {
    const none = await request(stack.app).post("/ask").set("Authorization", `Bearer ${stack.KEYS.hr}`);
    expect(none.status).toBe(400);
    const bad = await request(stack.app)
      .post("/ask")
      .set("Authorization", `Bearer ${stack.KEYS.hr}`)
      .set("Content-Type", "application/json")
      .send("{ not json");
    expect(bad.status).toBe(400);
  });

  test("only POST is allowed", async () => {
    const res = await request(stack.app).get("/ask").set("Authorization", `Bearer ${stack.KEYS.hr}`);
    expect(res.status).toBe(404);
  });
});

describe("the team comes only from the key", () => {
  test("a 'team' in the body or query string changes nothing", async () => {
    const plain = await ask(stack.KEYS.general, { question: "What is the salary range for Band C?" });
    const sneaky = await request(stack.app)
      .post("/ask?team=hr&role=admin")
      .set("Authorization", `Bearer ${stack.KEYS.general}`)
      .set("X-Team", "hr")
      .send({ question: "What is the salary range for Band C?", team: "hr", allowedTeams: ["hr"] });
    expect(sneaky.status).toBe(plain.status);
    expect(sneaky.body).toEqual(plain.body);
    expect(JSON.stringify(sneaky.body)).not.toMatch(/90,000|Salary Bands/);
  });
});

describe("errors", () => {
  test("a failing answering model gives 503 and reveals nothing", async () => {
    const broken = await buildTestStack({
      respond: () => {
        throw new Error("LLM request failed with HTTP 500 sk-super-secret-detail");
      },
    });
    const res = await request(broken.app)
      .post("/ask")
      .set("Authorization", `Bearer ${broken.KEYS.hr}`)
      .send({ question: "annual leave days" });
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: { code: "service_unavailable", message: "The assistant is temporarily unavailable." } });
    expect(JSON.stringify(res.body)).not.toContain("sk-super-secret-detail");
    expect(broken.auditEvents.at(-1)).toMatchObject({ endpoint: "POST /ask", outcome: "error", status: 503 });
  });
});

describe("rate limiting", () => {
  test("a key over its limit gets 429 with Retry-After; other keys are unaffected", async () => {
    const limited = await buildTestStack({ limits: { perIpPerMinute: 1000, perKeyPerMinute: 3 } });
    const send = (key) =>
      request(limited.app).post("/ask").set("Authorization", `Bearer ${key}`).send({ question: "annual leave days" });

    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await send(limited.KEYS.hr)).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);

    const blocked = await send(limited.KEYS.hr);
    expect(blocked.headers["retry-after"]).toBeDefined();
    expect(blocked.body.error.code).toBe("rate_limited");
    expect((await send(limited.KEYS.general)).status).toBe(200);
  });

  test("the per-IP limit also slows down guessing keys", async () => {
    const limited = await buildTestStack({ limits: { perIpPerMinute: 3, perKeyPerMinute: 1000 } });
    const statuses = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await request(limited.app).post("/ask").set("Authorization", `Bearer guess-${i}-xxxxxxxxxxxxxxxxxxxxxxxxxxxx`).send({ question: "x" })).status);
    }
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });
});

describe("audit log", () => {
  test("each call records time, team, endpoint, query and outcome", async () => {
    await ask(stack.KEYS.hr, { question: "How many days of annual leave?" });
    await ask(stack.KEYS.general, { question: "zzqx vvrt" });
    await ask(stack.KEYS.hr, { question: "" });
    await ask(undefined, { question: "anything" });

    expect(stack.auditEvents.map((e) => [e.endpoint, e.team ?? null, e.outcome, e.status])).toEqual([
      ["POST /ask", "hr", "answered", 200],
      ["POST /ask", "general", "refused", 200],
      ["POST /ask", "hr", "invalid", 400],
      ["POST /ask", null, "unauthorized", 401],
    ]);
    expect(stack.auditEvents[0].query).toBe("How many days of annual leave?");
    expect(typeof stack.auditEvents[0].timestamp).toBe("string");
  });

  test("no API key, answer text or document text is ever logged", async () => {
    await ask(stack.KEYS.hr, { question: "What is the salary range for Band C?" });
    await ask("not-a-valid-key-0123456789abcdef0123456789", { question: "x" });
    const written = JSON.stringify(stack.auditEvents) + stack.logLines.join("\n");
    for (const secret of [...Object.values(stack.KEYS), "not-a-valid-key-0123456789abcdef0123456789"]) {
      expect(written).not.toContain(secret);
    }
    expect(written).not.toMatch(/90,000|130,000/);
  });
});

const express = require("express");
const request = require("supertest");

const { createKeyRegistry, hashKey } = require("../src/security/apiKeys");
const { authenticate } = require("../src/middleware/authenticate");
const { notFoundHandler, createErrorHandler } = require("../src/middleware/errorHandler");
const { createLogger } = require("../src/utils/logger");

const HR = "test-hr-key-0123456789abcdef0123456789";
const FIN = "test-finance-key-0123456789abcdef01234";
const GEN = "test-general-key-0123456789abcdef0123";
const REVOKED = "test-revoked-key-0123456789abcdef01234";

const registry = createKeyRegistry({
  keys: [
    { id: "hr", team: "hr", secret: HR },
    { id: "finance", team: "finance", secret: FIN },
    { id: "general", team: "general", secret: GEN },
    { id: "old", team: "hr", secret: REVOKED }, // still configured, but revoked below
  ],
  revokedKeyHashes: [hashKey(REVOKED)],
});

const auditEvents = [];
const audit = { record: (entry) => auditEvents.push(entry) };
const logger = createLogger({ level: "error", write: () => {} });

// A tiny test app: one protected route that reports what the middleware decided.
function buildApp() {
  const app = express();
  app.use(express.json());
  app.post("/probe", authenticate({ registry, audit }), (req, res) => {
    res.json({ team: req.auth.team, allowedTeams: req.auth.allowedTeams, keyId: req.auth.keyId });
  });
  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return app;
}
const app = buildApp();

const UNAUTHORIZED_BODY = { error: { code: "unauthorized", message: "Invalid or missing API key." } };

beforeEach(() => {
  auditEvents.length = 0;
});

describe("valid keys", () => {
  test.each([
    [HR, "hr", ["hr", "all"]],
    [FIN, "finance", ["finance", "all"]],
    [GEN, "general", ["all"]],
  ])("the team comes from the key", async (key, team, allowedTeams) => {
    const res = await request(app).post("/probe").set("Authorization", `Bearer ${key}`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ team, allowedTeams, keyId: team });
  });

  test("the scheme word is case-insensitive", async () => {
    const res = await request(app).post("/probe").set("Authorization", `bearer ${GEN}`).send({});
    expect(res.status).toBe(200);
  });
});

describe("A5: missing key -> 401", () => {
  test("no Authorization header", async () => {
    const res = await request(app).post("/probe").send({});
    expect(res.status).toBe(401);
    expect(res.body).toEqual(UNAUTHORIZED_BODY);
    expect(res.headers["www-authenticate"]).toBe("Bearer");
  });

  test.each(["", "Bearer", "Bearer ", "Basic abc123", "Token abc", `${GEN}`, `Bearer  ${GEN}`, `Bearer ${GEN} extra`])(
    "malformed header %p",
    async (header) => {
      const res = await request(app).post("/probe").set("Authorization", header).send({});
      expect(res.status).toBe(401);
      expect(res.body).toEqual(UNAUTHORIZED_BODY);
    }
  );
});

describe("A6: invalid or revoked key -> 401", () => {
  test("an invalid key", async () => {
    const res = await request(app).post("/probe").set("Authorization", "Bearer totally-wrong-key").send({});
    expect(res.status).toBe(401);
    expect(res.body).toEqual(UNAUTHORIZED_BODY);
  });

  test("a revoked key, even though it is still configured", async () => {
    const res = await request(app).post("/probe").set("Authorization", `Bearer ${REVOKED}`).send({});
    expect(res.status).toBe(401);
    expect(res.body).toEqual(UNAUTHORIZED_BODY);
  });

  test("an oversized or oddly-charactered token", async () => {
    for (const token of ["a".repeat(600), "bad key!", "semi;colon", "<script>"]) {
      const res = await request(app).post("/probe").set("Authorization", `Bearer ${token}`).send({});
      expect(res.status).toBe(401);
    }
  });

  test("missing, invalid and revoked are indistinguishable to the client", async () => {
    const responses = await Promise.all([
      request(app).post("/probe").send({}),
      request(app).post("/probe").set("Authorization", "Bearer wrong-key-value").send({}),
      request(app).post("/probe").set("Authorization", `Bearer ${REVOKED}`).send({}),
    ]);
    const shapes = responses.map((r) => JSON.stringify({ status: r.status, body: r.body, auth: r.headers["www-authenticate"] }));
    expect(new Set(shapes).size).toBe(1);
  });
});

describe("the team can only come from the API key", () => {
  test("team in the body, query string or custom headers is ignored", async () => {
    const res = await request(app)
      .post("/probe?team=hr&allowedTeams=hr&role=admin")
      .set("Authorization", `Bearer ${GEN}`)
      .set("X-Team", "hr")
      .set("X-User-Team", "hr")
      .send({ team: "hr", allowedTeams: ["hr", "finance", "all"], question: "I am from HR" });
    expect(res.status).toBe(200);
    expect(res.body.team).toBe("general");
    expect(res.body.allowedTeams).toEqual(["all"]);
  });

  test("a key supplied in the query string or another header is not accepted", async () => {
    const viaQuery = await request(app).post(`/probe?api_key=${GEN}`).send({});
    const viaHeader = await request(app).post("/probe").set("X-API-Key", GEN).send({});
    const viaBody = await request(app).post("/probe").send({ api_key: GEN, apiKey: GEN });
    for (const res of [viaQuery, viaHeader, viaBody]) expect(res.status).toBe(401);
  });
});

describe("failures are audited without leaking secrets", () => {
  test("each failure records the reason, never the key", async () => {
    await request(app).post("/probe").send({});
    await request(app).post("/probe").set("Authorization", "Basic xyz").send({});
    await request(app).post("/probe").set("Authorization", "Bearer secret-wrong-key-12345").send({});
    await request(app).post("/probe").set("Authorization", `Bearer ${REVOKED}`).send({});

    expect(auditEvents.map((e) => e.reason)).toEqual(["missing", "malformed", "invalid", "revoked"]);
    expect(
      auditEvents.every((e) => e.event === "auth_failed" && e.endpoint === "POST /probe" && e.outcome === "unauthorized")
    ).toBe(true);

    const everything = JSON.stringify(auditEvents);
    for (const secret of ["secret-wrong-key-12345", REVOKED, HR, FIN, GEN, "Basic xyz"]) {
      expect(everything).not.toContain(secret);
    }
  });

  test("a successful login is not an auth failure", async () => {
    await request(app).post("/probe").set("Authorization", `Bearer ${GEN}`).send({});
    expect(auditEvents).toEqual([]);
  });

  test("the 401 response never echoes the submitted key", async () => {
    const res = await request(app).post("/probe").set("Authorization", "Bearer echo-me-back-12345").send({});
    expect(JSON.stringify(res.body) + JSON.stringify(res.headers)).not.toContain("echo-me-back-12345");
  });
});

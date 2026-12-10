const request = require("supertest");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/utils/logger");

// Capture log lines instead of printing them during tests.
const lines = [];
const logger = createLogger({ level: "debug", write: (line) => lines.push(line) });
const app = createApp({ logger });

describe("app foundation", () => {
  beforeEach(() => {
    lines.length = 0;
  });

  test("GET /health returns ok", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  test("does not advertise Express", async () => {
    const res = await request(app).get("/health");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  test("unknown routes return the standard error shape", async () => {
    const res = await request(app).get("/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: "not_found", message: "Not found." } });
  });

  test("malformed JSON returns a 400 in the standard shape", async () => {
    const res = await request(app)
      .post("/health")
      .set("Content-Type", "application/json")
      .send("{ not json");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_request");
  });

  test("oversized bodies are rejected", async () => {
    const res = await request(app)
      .post("/health")
      .send({ question: "x".repeat(20000) });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("payload_too_large");
  });

  test("request log has no Authorization header or query string", async () => {
    await request(app)
      .get("/health?secret=1")
      .set("Authorization", "Bearer SUPER_SECRET");
    const joined = lines.join("\n");
    expect(joined).toContain("http_request");
    expect(joined).not.toContain("SUPER_SECRET");
    expect(joined).not.toContain("secret=1");
  });
});

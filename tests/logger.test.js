const { createLogger, redact } = require("../src/utils/logger");

describe("logger", () => {
  test("redacts secret-looking fields, including nested ones", () => {
    const result = redact({
      authorization: "Bearer SUPER_SECRET",
      nested: { apiKey: "abc123", safe: "hello" },
    });
    expect(result.authorization).toBe("[REDACTED]");
    expect(result.nested.apiKey).toBe("[REDACTED]");
    expect(result.nested.safe).toBe("hello");
  });

  test("never writes a secret value to the output", () => {
    const lines = [];
    const logger = createLogger({ level: "debug", write: (line) => lines.push(line) });
    logger.info("test", { authorization: "Bearer SUPER_SECRET" });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("SUPER_SECRET");
    expect(lines[0]).toContain("[REDACTED]");
  });

  test("respects the log level", () => {
    const lines = [];
    const logger = createLogger({ level: "warn", write: (line) => lines.push(line) });
    logger.info("ignored");
    logger.warn("kept");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).message).toBe("kept");
  });
});

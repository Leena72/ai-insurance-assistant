const { loadConfig } = require("../src/config");

describe("loadConfig", () => {
  test("uses safe defaults when nothing is set", () => {
    const config = loadConfig({});
    expect(config.port).toBe(3000);
    expect(config.nodeEnv).toBe("development");
    expect(config.logLevel).toBe("info");
    expect(config.chunkStrategy).toBe("subsection");
  });

  test("rejects an unknown chunk strategy", () => {
    expect(() => loadConfig({ CHUNK_STRATEGY: "huge" })).toThrow(/Invalid CHUNK_STRATEGY/);
    expect(loadConfig({ CHUNK_STRATEGY: "chapter" }).chunkStrategy).toBe("chapter");
  });

  test("reads values from the environment", () => {
    const config = loadConfig({ PORT: "4100", NODE_ENV: "test", LOG_LEVEL: "debug" });
    expect(config.port).toBe(4100);
    expect(config.nodeEnv).toBe("test");
    expect(config.logLevel).toBe("debug");
  });

  test("rejects an invalid port", () => {
    expect(() => loadConfig({ PORT: "abc" })).toThrow(/Invalid PORT/);
    expect(() => loadConfig({ PORT: "70000" })).toThrow(/Invalid PORT/);
  });

  test("rejects an invalid NODE_ENV or LOG_LEVEL", () => {
    expect(() => loadConfig({ NODE_ENV: "staging" })).toThrow(/Invalid NODE_ENV/);
    expect(() => loadConfig({ LOG_LEVEL: "loud" })).toThrow(/Invalid LOG_LEVEL/);
  });

  test("config object cannot be modified", () => {
    const config = loadConfig({});
    expect(Object.isFrozen(config)).toBe(true);
  });

  test("chroma settings have defaults and are validated", () => {
    const { chroma } = loadConfig({});
    expect(chroma).toEqual({ url: "http://localhost:8000", collection: "company_knowledge" });
    expect(() => loadConfig({ CHROMA_URL: "not a url" })).toThrow(/Invalid CHROMA_URL/);
    expect(() => loadConfig({ CHROMA_COLLECTION: "x" })).toThrow(/Invalid CHROMA_COLLECTION/);
  });

  test("retrieval settings have defaults and are validated", () => {
    expect(loadConfig({}).retrieval).toEqual({ candidates: 20, resultCount: 5, minScore: 0.3 });
    expect(loadConfig({ RETRIEVAL_MIN_SCORE: "0" }).retrieval.minScore).toBe(0);
    expect(loadConfig({ RETRIEVAL_MIN_SCORE: "" }).retrieval.minScore).toBe(0.3); // blank is not "0"
    expect(() => loadConfig({ RETRIEVAL_MIN_SCORE: "2" })).toThrow(/RETRIEVAL_MIN_SCORE/);
    expect(() => loadConfig({ RETRIEVAL_CANDIDATES: "0" })).toThrow(/RETRIEVAL_CANDIDATES/);
    expect(() => loadConfig({ RETRIEVAL_CANDIDATES: "5", RETRIEVAL_RESULTS: "9" })).toThrow(/RETRIEVAL_RESULTS/);
  });
});

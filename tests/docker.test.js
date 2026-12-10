const fs = require("fs");
const path = require("path");
const { shouldIndex, waitForChroma } = require("../scripts/docker-entrypoint");

const root = path.join(__dirname, "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");

describe("shouldIndex", () => {
  test("indexes when the collection is empty", () => {
    expect(shouldIndex({ count: 0, autoIndex: "true", reindex: undefined })).toBe(true);
    expect(shouldIndex({ count: 0, autoIndex: undefined, reindex: undefined })).toBe(true);
  });

  test("does not re-index a collection that already has chunks", () => {
    expect(shouldIndex({ count: 40, autoIndex: "true", reindex: undefined })).toBe(false);
  });

  test("AUTO_INDEX=false never indexes, and REINDEX=true always does", () => {
    expect(shouldIndex({ count: 0, autoIndex: "false", reindex: "true" })).toBe(false);
    expect(shouldIndex({ count: 40, autoIndex: "true", reindex: "true" })).toBe(true);
  });
});

describe("waitForChroma", () => {
  test("returns once the heartbeat answers OK", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      if (calls < 3) throw new Error("down");
      return { ok: true, status: 200 };
    };
    await waitForChroma("http://chroma:8000", { attempts: 5, pauseMs: 1, fetchImpl });
    expect(calls).toBe(3);
  });

  test("asks the v2 heartbeat URL and fails clearly when it never answers", async () => {
    const seen = [];
    const fetchImpl = async (url) => {
      seen.push(String(url));
      return { ok: false, status: 503 };
    };
    await expect(waitForChroma("http://chroma:8000", { attempts: 2, pauseMs: 1, fetchImpl })).rejects.toThrow(/did not become ready/);
    expect(seen).toEqual(["http://chroma:8000/api/v2/heartbeat", "http://chroma:8000/api/v2/heartbeat"]);
  });
});

describe("the image does not contain secrets", () => {
  test("Docker build context excludes .env, and the Dockerfile never copies it", () => {
    expect(read(".dockerignore")).toMatch(/^\.env$/m);
    expect(read("Dockerfile")).not.toMatch(/COPY[^\n]*\.env/);
    expect(read("Dockerfile")).toMatch(/USER node/);
  });

  test("Compose reads .env at run time and points the app at the chroma service", () => {
    const compose = read("docker-compose.yml");
    expect(compose).toMatch(/env_file:\s*\.env/);
    expect(compose).toMatch(/CHROMA_URL:\s*http:\/\/chroma:8000/);
    expect(compose).toMatch(/LLM_PROVIDER:\s*ollama/);
    expect(compose).toMatch(/OLLAMA_BASE_URL:\s*http:\/\/host\.docker\.internal:11434/);
    expect(compose).toMatch(/chromadb\/chroma:1\.3\.0/);
    expect(compose).toMatch(/\/dev\/tcp\/127\.0\.0\.1\/8000/);
    expect(compose).not.toMatch(/\n\s+- python\n/);
    expect(compose).toMatch(/127\.0\.0\.1:3000:3000/);
    expect(compose).not.toMatch(/sk-|HR_KEY:\s*\S+/);
  });
});

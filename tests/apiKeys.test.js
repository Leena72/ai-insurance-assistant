const crypto = require("crypto");
const { createKeyRegistry, hashKey } = require("../src/security/apiKeys");
const { loadConfig } = require("../src/config");

// Obviously fake keys, used only in tests.
const HR = "test-hr-key-0123456789abcdef0123456789";
const FIN = "test-finance-key-0123456789abcdef01234";
const GEN = "test-general-key-0123456789abcdef0123";

const keys = [
  { id: "hr", team: "hr", secret: HR },
  { id: "finance", team: "finance", secret: FIN },
  { id: "general", team: "general", secret: GEN },
];

describe("key registry", () => {
  const registry = createKeyRegistry({ keys });

  test.each([
    [HR, "hr", ["hr", "all"]],
    [FIN, "finance", ["finance", "all"]],
    [GEN, "general", ["all"]],
  ])("a valid key maps to its team and permissions", (secret, team, allowedTeams) => {
    const result = registry.authenticate(secret);
    expect(result.ok).toBe(true);
    expect(result.identity).toEqual({ keyId: team, team, allowedTeams });
  });

  test("the identity cannot be modified by callers", () => {
    const { identity } = registry.authenticate(GEN);
    expect(Object.isFrozen(identity)).toBe(true);
    expect(() => identity.allowedTeams.push("hr")).toThrow();
    expect(registry.authenticate(GEN).identity.allowedTeams).toEqual(["all"]);
  });

  test("a wrong key is rejected as invalid", () => {
    expect(registry.authenticate("not-a-real-key")).toEqual({ ok: false, reason: "invalid" });
    expect(registry.authenticate(HR + "x")).toEqual({ ok: false, reason: "invalid" });
    expect(registry.authenticate(HR.slice(0, -1))).toEqual({ ok: false, reason: "invalid" });
  });

  test.each([undefined, null, "", 42, {}, ["x"], true])("%p is treated as missing", (token) => {
    expect(registry.authenticate(token)).toEqual({ ok: false, reason: "missing" });
  });

  test("keys are case sensitive", () => {
    expect(registry.authenticate(HR.toUpperCase()).ok).toBe(false);
  });

  test("a revoked key is rejected even though it is still configured", () => {
    const withRevocation = createKeyRegistry({ keys, revokedKeyHashes: [hashKey(HR)] });
    expect(withRevocation.authenticate(HR)).toEqual({ ok: false, reason: "revoked" });
    expect(withRevocation.authenticate(FIN).ok).toBe(true); // others unaffected
  });

  test("a revoked key that is no longer configured is also rejected", () => {
    const old = "old-retired-key-0123456789abcdef012345678";
    const withRevocation = createKeyRegistry({ keys, revokedKeyHashes: [hashKey(old)] });
    expect(withRevocation.authenticate(old)).toEqual({ ok: false, reason: "revoked" });
  });

  test("an empty registry authenticates nobody", () => {
    expect(createKeyRegistry({ keys: [] }).authenticate(HR).ok).toBe(false);
  });

  test("rejects a key registered with an unknown team", () => {
    expect(() => createKeyRegistry({ keys: [{ id: "x", team: "root", secret: HR }] })).toThrow(/unknown team/);
  });

  test("always compares against every stored hash (no early exit)", () => {
    const spy = jest.spyOn(crypto, "timingSafeEqual");
    const registry2 = createKeyRegistry({ keys, revokedKeyHashes: [hashKey("a"), hashKey("b")] });
    const expectedComparisons = keys.length + 2;

    for (const token of [HR, GEN, "wrong", "x"]) {
      spy.mockClear();
      registry2.authenticate(token);
      expect(spy).toHaveBeenCalledTimes(expectedComparisons);
    }
    spy.mockRestore();
  });

  test("hashKey is a stable 64-character SHA-256 hex string", () => {
    expect(hashKey("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("key configuration", () => {
  const env = { HR_KEY: HR, FINANCE_KEY: FIN, GENERAL_KEY: GEN };

  test("loads keys from the environment", () => {
    const { auth } = loadConfig(env);
    expect(auth.keys.map((k) => k.id)).toEqual(["hr", "finance", "general"]);
    expect(auth.keys[0]).toEqual({ id: "hr", team: "hr", secret: HR });
  });

  test("missing keys are allowed in development (they just cannot log in)", () => {
    expect(loadConfig({}).auth.keys).toEqual([]);
    expect(loadConfig({ HR_KEY: "" }).auth.keys).toEqual([]);
  });

  test("all three keys are required in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production", HR_KEY: HR, FINANCE_KEY: FIN })).toThrow(/GENERAL_KEY is required/);
    expect(() => loadConfig({ NODE_ENV: "production", ...env, EMBEDDING_PROVIDER: "openai" })).not.toThrow();
  });

  test("weak or oddly formatted keys are rejected, and the error never contains the key", () => {
    const weak = "password123";
    let error;
    try {
      loadConfig({ HR_KEY: weak });
    } catch (e) {
      error = e;
    }
    expect(error.message).toMatch(/HR_KEY is too weak/);
    expect(error.message).not.toContain(weak);
    expect(() => loadConfig({ HR_KEY: "has spaces and is long enough to pass the length check!!" })).toThrow(/too weak/);
  });

  test("two teams cannot share one key", () => {
    expect(() => loadConfig({ HR_KEY: HR, FINANCE_KEY: HR })).toThrow(/same value/);
  });

  test("revoked hashes must be valid SHA-256 hex", () => {
    expect(loadConfig({ REVOKED_KEY_HASHES: `${hashKey("a")}, ${hashKey("b").toUpperCase()}` }).auth.revokedKeyHashes).toHaveLength(2);
    expect(() => loadConfig({ REVOKED_KEY_HASHES: "not-a-hash" })).toThrow(/REVOKED_KEY_HASHES/);
  });
});

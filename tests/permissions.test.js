const { teamsVisibleTo, assertValidAllowedTeams, DOCUMENT_TEAMS } = require("../src/security/permissions");

describe("teamsVisibleTo", () => {
  test("hr sees hr + all", () => {
    expect(teamsVisibleTo("hr")).toEqual(["hr", "all"]);
  });

  test("finance sees finance + all", () => {
    expect(teamsVisibleTo("finance")).toEqual(["finance", "all"]);
  });

  test("general sees only all", () => {
    expect(teamsVisibleTo("general")).toEqual(["all"]);
  });

  test.each([undefined, null, "", "admin", "HR", "all", "__proto__", "constructor", {}, ["hr"], { toString: () => "hr" }])(
    "unknown or tricky team %p sees nothing (fail closed)",
    (team) => {
      expect(teamsVisibleTo(team)).toEqual([]);
    }
  );

  test("the returned lists cannot be modified by callers", () => {
    expect(() => teamsVisibleTo("general").push("hr")).toThrow();
    expect(teamsVisibleTo("general")).toEqual(["all"]);
  });

  test("finance can never see hr documents and general can never see finance or hr", () => {
    expect(teamsVisibleTo("finance")).not.toContain("hr");
    expect(teamsVisibleTo("hr")).not.toContain("finance");
    expect(teamsVisibleTo("general")).not.toContain("hr");
    expect(teamsVisibleTo("general")).not.toContain("finance");
  });
});

describe("assertValidAllowedTeams", () => {
  test("accepts lists of known document teams", () => {
    expect(() => assertValidAllowedTeams(["hr", "all"])).not.toThrow();
    expect(() => assertValidAllowedTeams(DOCUMENT_TEAMS)).not.toThrow();
  });

  test.each([undefined, null, [], "hr", ["admin"], ["hr", "bogus"], [null], { 0: "hr" }])(
    "rejects %p",
    (value) => {
      expect(() => assertValidAllowedTeams(value)).toThrow(/Access check failed/);
    }
  );
});

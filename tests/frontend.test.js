// The demo chat page (public/) and how the server serves it.

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const request = require("supertest");

const { createApp } = require("../src/app");
const { createLogger } = require("../src/utils/logger");
const messages = require("../public/messages");
const { buildTestStack } = require("./helpers/buildTestStack");
const { createFakePage } = require("./helpers/fakeDom");

const publicDir = path.join(__dirname, "..", "public");
const read = (name) => fs.readFileSync(path.join(publicDir, name), "utf8");
const app = createApp({ logger: createLogger({ level: "error", write: () => {} }) });

describe("serving the page", () => {
  test("GET / returns the chat page", async () => {
    const res = await request(app).get("/");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/html/);
    expect(res.text).toContain("Secure Knowledge Assistant");
    expect(res.text).toContain('id="ask-form"');
  });

  test.each([["/chat.js", /javascript/], ["/messages.js", /javascript/], ["/styles.css", /css/]])("%s is served with the right type", async (url, type) => {
    const res = await request(app).get(url);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(type);
  });

  test("strict security headers: no inline scripts, no other origins, no framing", async () => {
    const res = await request(app).get("/");
    const csp = res.headers["content-security-policy"];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|\*|https?:/);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
  });

  test("the page works under that policy: no inline script, style, or event handler", () => {
    const html = read("index.html");
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/https?:\/\//i); // nothing loaded from other sites
    expect(read("styles.css")).not.toMatch(/@import|url\(\s*["']?https?:/i);
  });

  test("does not serve files outside public/ or dotfiles", async () => {
    for (const url of ["/..%2fpackage.json", "/%2e%2e/package.json", "/../.env", "/.env", "/..%2f.env"]) {
      const res = await request(app).get(url);
      expect(res.status).not.toBe(200);
      expect(res.text).not.toMatch(/"dependencies"|OPENAI_API_KEY/);
    }
  });

  test("unknown paths still give the standard JSON 404", async () => {
    const res = await request(app).get("/nope");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("not_found");
  });

  test("the page and the API live side by side on the real system", async () => {
    const stack = await buildTestStack();
    expect((await request(stack.app).get("/")).status).toBe(200);
    const asked = await request(stack.app)
      .post("/ask")
      .set("Authorization", `Bearer ${stack.KEYS.hr}`)
      .send({ question: "How many days of annual leave do employees get?" });
    expect(asked.status).toBe(200);
    expect(asked.body.citations[0]).toEqual({ document: "Leave Policy", section: "Annual Leave" });
    expect((await request(stack.app).post("/ask").send({ question: "x" })).status).toBe(401);
  });
});

// Checks look at CODE only: comments may legitimately say "never use localStorage".
const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("page source follows the security rules", () => {
  const scripts = ["chat.js", "messages.js"].map((name) => [name, stripComments(read(name))]);

  test.each(scripts)("%s never injects HTML or runs dynamic code", (_name, source) => {
    expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function|setTimeout\s*\(\s*["']/);
  });

  test.each(scripts)("%s never stores anything in the browser", (_name, source) => {
    expect(source).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB/);
  });

  test("no secret-looking tokens are shipped in the page files", () => {
    for (const name of ["index.html", "chat.js", "messages.js", "styles.css"]) {
      const code = stripComments(read(name));
      expect(code).not.toMatch(/[A-Za-z0-9_-]{32,}/);
      expect(code).not.toMatch(/\bsk-[A-Za-z0-9_-]{16,}/); // an OpenAI-style key, as its own token
    }
  });

  test("the request body carries only the question (the server derives the team from the key)", () => {
    const source = read("chat.js");
    expect(source).toMatch(/body:\s*JSON\.stringify\(\{ question: question \}\)/);
    expect(source).not.toMatch(/team\s*:/);
  });
});

describe("messages.js", () => {
  test("validateQuestion trims, and rejects empty or over-long text", () => {
    expect(messages.validateQuestion("  hello  ")).toEqual({ ok: true, value: "hello" });
    for (const bad of ["", "   ", undefined, null, 5, {}, "x".repeat(1001)]) expect(messages.validateQuestion(bad).ok).toBe(false);
    expect(messages.validateQuestion("x".repeat(1000)).ok).toBe(true);
  });

  test("the limit matches the server's", () => {
    expect(messages.MAX_QUESTION_LENGTH).toBe(require("../src/retrieval/retriever").MAX_QUESTION_LENGTH);
  });

  test("isRefusal needs the exact text and no citations", () => {
    expect(messages.isRefusal({ answer: "I don't know", citations: [] })).toBe(true);
    expect(messages.isRefusal({ answer: "I don't know", citations: [{ document: "a", section: "b" }] })).toBe(false);
    expect(messages.isRefusal({ answer: "I don't know.", citations: [] })).toBe(false);
    expect(messages.isRefusal(null)).toBe(false);
  });

  test("isValidReply accepts only the documented shape", () => {
    expect(messages.isValidReply({ answer: "x", citations: [{ document: "D", section: "S" }] })).toBe(true);
    for (const bad of [null, "x", {}, { answer: 1, citations: [] }, { answer: "x" }, { answer: "x", citations: [{ document: "D" }] }, { answer: "x", citations: [null] }]) {
      expect(messages.isValidReply(bad)).toBe(false);
    }
  });

  test("describeFailure gives friendly, non-revealing text for each failure", () => {
    expect(messages.describeFailure({ status: 401 })).toMatch(/API key was not accepted/);
    expect(messages.describeFailure({ status: 429, retryAfter: "17" })).toMatch(/17 seconds/);
    expect(messages.describeFailure({ status: 429 })).toMatch(/wait a moment/);
    expect(messages.describeFailure({ status: 503, body: { error: { message: "secret detail" } } })).not.toMatch(/secret detail/);
    expect(messages.describeFailure({ status: 400, body: { error: { message: '"question" must be non-empty text.' } } })).toBe('"question" must be non-empty text.');
    expect(messages.describeFailure({ status: 400, body: null })).toMatch(/could not be processed/);
    expect(messages.describeFailure({ networkError: true })).toMatch(/Could not reach the server/);
    expect(messages.describeFailure({ networkError: true, timedOut: true })).toMatch(/too long/);
    expect(messages.describeFailure({ status: 500 })).toMatch(/code 500/);
  });

  test("a 401 message does not say whether the key was missing, wrong or revoked", () => {
    expect(messages.describeFailure({ status: 401 })).not.toMatch(/revoked|missing|expired/i);
  });
});

// ---- run the real chat.js against a fake DOM -----------------------------------
describe("chat.js behaviour (fake DOM, fake fetch)", () => {
  const chatSource = read("chat.js");
  let page;
  let calls;
  let nextResponse;

  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  };

  const reply = (status, body, headers = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name] ?? null },
    json: async () => {
      if (body === undefined) throw new Error("no json");
      return body;
    },
  });

  beforeEach(() => {
    page = createFakePage();
    calls = [];
    nextResponse = () => reply(200, { answer: "24 days", citations: [{ document: "Leave Policy", section: "Annual Leave" }] });
    const sandbox = {
      document: page.document,
      fetch: async (url, options) => {
        calls.push({ url, options });
        const out = nextResponse();
        if (out instanceof Error) throw out;
        return out;
      },
      AbortController,
      setTimeout,
      clearTimeout,
      console,
    };
    sandbox.window = sandbox;
    sandbox.AskMessages = messages;
    vm.runInNewContext(chatSource, sandbox);
  });

  const send = async (text) => {
    page.byId.question.value = text;
    page.byId["ask-form"].dispatch("submit");
    await flush();
  };
  const enterKey = (team, key) => {
    page.selectTeam(team);
    page.byId.apikey.value = key;
    page.byId.apikey.dispatch("input");
  };
  const messagesInLog = () => page.byId.log.children.filter((c) => c.tagName === "article");
  const lastMessage = () => messagesInLog().at(-1);

  test("renders example question buttons that fill the box", () => {
    const buttons = page.byId.examples.find((n) => n.tagName === "button");
    expect(buttons.length).toBeGreaterThan(2);
    buttons[0].dispatch("click");
    expect(page.byId.question.value).toBe(buttons[0].textContent);
  });

  test("sending without a key shows an error and makes NO request", async () => {
    await send("How many days of leave?");
    expect(calls).toHaveLength(0);
    expect(lastMessage().hasClass("error")).toBe(true);
    expect(lastMessage().textContent).toMatch(/Enter the API key for General/);
  });

  test("an empty question is rejected without a request", async () => {
    enterKey("hr", "some-key-value");
    await send("   ");
    expect(calls).toHaveLength(0);
    expect(lastMessage().textContent).toMatch(/Type a question/);
  });

  test("sends POST /ask with the key as a Bearer token and ONLY the question in the body", async () => {
    enterKey("hr", "hr-demo-key");
    await send("  How many days of annual leave?  ");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/ask");
    expect(calls[0].options.method).toBe("POST");
    expect(calls[0].options.headers.Authorization).toBe("Bearer hr-demo-key");
    expect(JSON.parse(calls[0].options.body)).toEqual({ question: "How many days of annual leave?" });
  });

  test("the team menu only chooses WHICH key is sent; it is never sent itself", async () => {
    enterKey("hr", "hr-demo-key");
    enterKey("finance", "finance-demo-key");
    page.selectTeam("hr");
    expect(page.byId.apikey.value).toBe("hr-demo-key");
    await send("q one");
    page.selectTeam("finance");
    expect(page.byId.apikey.value).toBe("finance-demo-key");
    await send("q two");
    expect(calls.map((c) => c.options.headers.Authorization)).toEqual(["Bearer hr-demo-key", "Bearer finance-demo-key"]);
    for (const call of calls) expect(call.options.body).not.toMatch(/team|hr|finance/i);
  });

  test("shows the answer and each citation as 'Document \u2014 Section'", async () => {
    enterKey("hr", "k");
    await send("How many days of annual leave?");
    const bot = lastMessage();
    expect(bot.hasClass("bot")).toBe(true);
    expect(bot.textContent).toContain("24 days");
    const chips = bot.find((n) => n.hasClass("chip"));
    expect(chips.map((c) => c.textContent)).toEqual(["Leave Policy \u2014 Annual Leave"]);
  });

  test("a refusal is shown as such, with no sources", async () => {
    nextResponse = () => reply(200, { answer: "I don't know", citations: [] });
    enterKey("general", "k");
    await send("What is the CEO's salary?");
    const bot = lastMessage();
    expect(bot.hasClass("refusal")).toBe(true);
    expect(bot.find((n) => n.hasClass("chip"))).toHaveLength(0);
  });

  test("HTML in an answer is shown as plain text, never as elements", async () => {
    const evil = '<img src=x onerror="alert(1)"><script>steal()</script>';
    nextResponse = () => reply(200, { answer: evil, citations: [{ document: "<b>D</b>", section: "<i>S</i>" }] });
    enterKey("hr", "k");
    await send("anything");
    const bot = lastMessage();
    expect(bot.textContent).toContain(evil);
    expect(bot.find((n) => ["img", "script", "b", "i"].includes(n.tagName))).toHaveLength(0);
    expect(bot.find((n) => n.hasClass("chip"))[0].textContent).toBe("<b>D</b> \u2014 <i>S</i>");
  });

  test("the user's own text is also shown as plain text", async () => {
    enterKey("hr", "k");
    await send("<script>x()</script>");
    const mine = messagesInLog()[0];
    expect(mine.hasClass("user")).toBe(true);
    expect(mine.find((n) => n.tagName === "script")).toHaveLength(0);
    expect(mine.textContent).toContain("<script>x()</script>");
  });

  test("shows a loading message while waiting, then replaces it", async () => {
    let release;
    page.document.getElementById("question").value = "";
    nextResponse = () => reply(200, { answer: "done", citations: [] });
    const gate = new Promise((resolve) => (release = resolve));
    const original = nextResponse;
    nextResponse = () => ({ ...original(), json: async () => (await gate, { answer: "done", citations: [] }) });

    enterKey("hr", "k");
    page.byId.question.value = "slow question";
    page.byId["ask-form"].dispatch("submit");
    await flush();
    expect(page.byId.send.disabled).toBe(true);
    expect(page.byId.send.textContent).toMatch(/Asking/);
    expect(lastMessage().hasClass("thinking")).toBe(true);
    expect(lastMessage().getAttribute("aria-busy")).toBe("true");

    release();
    await flush();
    expect(page.byId.send.disabled).toBe(false);
    expect(page.byId.send.textContent).toBe("Ask");
    expect(page.byId.log.find((n) => n.hasClass("thinking"))).toHaveLength(0);
    expect(lastMessage().textContent).toContain("done");
  });

  test("a second question is ignored while one is in flight", async () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    nextResponse = () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => (await gate, { answer: "a", citations: [] }) });
    enterKey("hr", "k");
    page.byId.question.value = "first";
    page.byId["ask-form"].dispatch("submit");
    await flush();
    page.byId.question.value = "second";
    page.byId["ask-form"].dispatch("submit");
    await flush();
    expect(calls).toHaveLength(1);
    release();
    await flush();
  });

  test.each([
    [401, undefined, {}, /API key was not accepted/],
    [429, { error: { code: "rate_limited" } }, { "Retry-After": "12" }, /12 seconds/],
    [400, { error: { code: "invalid_request", message: "Bad question." } }, {}, /Bad question\./],
    [503, { error: { code: "service_unavailable", message: "internal detail" } }, {}, /temporarily unavailable/],
    [500, undefined, {}, /code 500/],
  ])("HTTP %i is shown as a friendly error", async (status, body, headers, expected) => {
    nextResponse = () => reply(status, body, headers);
    enterKey("hr", "k");
    await send("question");
    expect(lastMessage().hasClass("error")).toBe(true);
    expect(lastMessage().textContent).toMatch(expected);
    expect(lastMessage().textContent).not.toMatch(/internal detail/);
    expect(page.byId.send.disabled).toBe(false); // the page recovers
  });

  test("a network failure and a timeout are reported, and the page recovers", async () => {
    nextResponse = () => new TypeError("fetch failed");
    enterKey("hr", "k");
    await send("question");
    expect(lastMessage().textContent).toMatch(/Could not reach the server/);

    nextResponse = () => Object.assign(new Error("aborted"), { name: "AbortError" });
    await send("question again");
    expect(lastMessage().textContent).toMatch(/too long/);
    expect(page.byId.send.disabled).toBe(false);
  });

  test("a malformed 200 reply is never displayed as an answer", async () => {
    nextResponse = () => reply(200, { unexpected: "<b>shape</b>" });
    enterKey("hr", "k");
    await send("question");
    expect(lastMessage().hasClass("error")).toBe(true);
    expect(lastMessage().textContent).not.toMatch(/shape/);
  });

  test("Enter sends, Shift+Enter does not", async () => {
    enterKey("hr", "k");
    page.byId.question.value = "via enter";
    const shift = page.byId.question.dispatch("keydown", { key: "Enter", shiftKey: true });
    await flush();
    expect(shift.defaultPrevented).toBeUndefined();
    expect(calls).toHaveLength(0);

    const plain = page.byId.question.dispatch("keydown", { key: "Enter", shiftKey: false });
    await flush();
    expect(plain.defaultPrevented).toBe(true);
    expect(calls).toHaveLength(1);
  });

  test("'Forget all keys' empties every stored key", async () => {
    enterKey("hr", "hr-key");
    enterKey("finance", "fin-key");
    page.byId["clear-keys"].dispatch("click");
    expect(page.byId.apikey.value).toBe("");
    page.selectTeam("hr");
    expect(page.byId.apikey.value).toBe("");
    await send("question");
    expect(calls).toHaveLength(0);
  });

  test("'Clear chat' removes the messages", async () => {
    enterKey("hr", "k");
    await send("question");
    expect(messagesInLog().length).toBeGreaterThan(0);
    page.byId["clear-chat"].dispatch("click");
    expect(messagesInLog()).toHaveLength(0);
  });

  test("the key status line reflects whether a key is set", () => {
    expect(page.byId["key-status"].textContent).toMatch(/No key entered for General/);
    enterKey("general", "abc");
    expect(page.byId["key-status"].textContent).toMatch(/A key is entered for General/);
  });

  test("the character counter follows the text", () => {
    page.byId.question.value = "hello";
    page.byId.question.dispatch("input");
    expect(page.byId.counter.textContent).toBe("5 / 1000");
  });
});

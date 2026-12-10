const { createWorkflow, createAgent, END, ANSWER_SYSTEM_PROMPT } = require("../src/agent/agent");
const { createScriptedChat } = require("../src/agent/llm");
const { createRetriever } = require("../src/retrieval/retriever");
const { createChromaStore } = require("../src/vectorstore/chromaStore");
const { createInMemoryCollection } = require("./helpers/inMemoryCollection");
const { createEmbeddingProvider } = require("../src/embeddings/providers");
const { embedChunks } = require("../src/embeddings/embedChunks");
const { chunkDocuments } = require("../src/retrieval/chunker");
const { loadDocuments } = require("../src/retrieval/documentLoader");

const provider = createEmbeddingProvider({ provider: "fake", model: "fake-model" });
const chunks = chunkDocuments(loadDocuments(), { strategy: "subsection" });
let retriever;

beforeAll(async () => {
  const store = createChromaStore({ collection: createInMemoryCollection() });
  const { records } = await embedChunks({ chunks, provider });
  await store.syncChunks({ chunks, records });
  retriever = createRetriever({ store, provider });
});

const citeFirst = (system, user) =>
  system === ANSWER_SYSTEM_PROMPT
    ? JSON.stringify({ answerable: true, answer: "ok", citations: [user.match(/<document id="(S\d+)"/)[1]] })
    : "annual leave days";

describe("workflow structure (runs offline)", () => {
  const workflow = createWorkflow({ retriever: {}, llm: {} });

  test("starts at validate, and every edge points at a real node or END", () => {
    expect(workflow.start).toBe("validate");
    const names = new Set(Object.keys(workflow.nodes));
    expect(names).toEqual(new Set(["validate", "retrieve", "rewrite", "refuse", "generate", "verify"]));
    expect(Object.keys(workflow.edges).sort()).toEqual([...names].sort());

    const states = [
      { outcome: null, results: [], rewritten: false, searchQuery: null },
      { outcome: { status: "refused" }, results: [], rewritten: false, searchQuery: null },
      { outcome: null, results: [1], rewritten: false, searchQuery: null },
      { outcome: null, results: [], rewritten: true, searchQuery: "q" },
      { outcome: null, results: [], rewritten: true, searchQuery: null },
    ];
    for (const [name, edge] of Object.entries(workflow.edges)) {
      for (const state of states) {
        const next = edge(state);
        expect(next === END || names.has(next)).toBe(true);
      }
    }
  });

  test("routes exactly as the specification diagram says", () => {
    const { edges } = workflow;
    expect(edges.retrieve({ results: [1], rewritten: false })).toBe("generate"); // context sufficient
    expect(edges.retrieve({ results: [], rewritten: false })).toBe("rewrite"); // not sufficient: rewrite once
    expect(edges.rewrite({ searchQuery: "x" })).toBe("retrieve"); // then retrieve again
    expect(edges.retrieve({ results: [], rewritten: true })).toBe("refuse"); // second miss: refuse
    expect(edges.generate({})).toBe("verify");
    expect(edges.verify({})).toBe(END);
  });
});

// Turns on automatically once "npm install --save-exact @langchain/langgraph" has been run.
let langgraphInstalled = true;
try {
  require.resolve("@langchain/langgraph");
} catch {
  langgraphInstalled = false;
}
const maybe = langgraphInstalled ? describe : describe.skip;

maybe("LangGraph graph gives the same results as the plain runner (needs @langchain/langgraph)", () => {
  const { createGraphAgent } = require("../src/agent/graph");

  const cases = [
    ["hr", "How many days of annual leave do employees get?"],
    ["general", "zzqx vvrt"],
    ["finance", "What is the salary range for Band C?"],
  ];

  test.each(cases)("%s: %s", async (team, question) => {
    const plainLlm = createScriptedChat(citeFirst);
    const graphLlm = createScriptedChat(citeFirst);
    const plain = createAgent({ retriever, llm: plainLlm });
    const graphAgent = createGraphAgent(createWorkflow({ retriever, llm: graphLlm }));

    const identity = { team };
    expect(await graphAgent.answer({ question, identity })).toEqual(await plain.answer({ question, identity }));
    expect(graphLlm.calls.length).toBe(plainLlm.calls.length);
  });
});

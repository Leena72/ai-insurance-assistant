// PHASE 9: The same workflow as a LangGraph.js StateGraph.
//
// !!! NOT YET VERIFIED !!!
// This file was written against the @langchain/langgraph API but could not be
// run, because the package could not be installed where it was written.
// To verify:   npm install --save-exact @langchain/langgraph
//              npm test -- graph          (tests/graph.test.js turns on automatically)
// If the test fails, the plain runner in agent.js (fully tested) still works.
//
// It adds NO new logic: every node and edge comes from createWorkflow().

const { END } = require("./agent");

function buildGraph(workflow) {
  let langgraph;
  try {
    langgraph = require("@langchain/langgraph");
  } catch {
    throw new Error('The "@langchain/langgraph" package is not installed. Run: npm install --save-exact @langchain/langgraph');
  }
  const { StateGraph, Annotation, START, END: LG_END } = langgraph;

  // Each field of the state; "last value wins" when a node updates it.
  const field = (initial) => Annotation({ reducer: (_old, value) => value, default: () => initial });
  const State = Annotation.Root({
    question: field(null),
    identity: field(null),
    results: field([]),
    searchQuery: field(null),
    rewritten: field(false),
    rawAnswer: field(null),
    outcome: field(null),
  });

  const graph = new StateGraph(State);
  for (const [name, run] of Object.entries(workflow.nodes)) graph.addNode(name, run);

  graph.addEdge(START, workflow.start);

  // Every edge function returns the next node's name (or END). Declare all
  // possible targets so LangGraph can draw and check the graph.
  const targets = { validate: ["retrieve", END], retrieve: ["generate", "rewrite", "refuse"], rewrite: ["retrieve", "refuse"] };
  for (const [name, route] of Object.entries(workflow.edges)) {
    if (targets[name]) {
      const pathMap = Object.fromEntries(targets[name].map((target) => [target, target === END ? LG_END : target]));
      graph.addConditionalEdges(name, route, pathMap);
    } else {
      graph.addEdge(name, route({}) === END ? LG_END : route({}));
    }
  }

  return graph.compile();
}

// Same signature as agent.answer(), so callers can swap one for the other.
function createGraphAgent(workflow) {
  const compiled = buildGraph(workflow);
  return {
    async answer(input) {
      const finalState = await compiled.invoke(workflow.initialState(input));
      return finalState.outcome;
    },
  };
}

module.exports = { createGraphAgent, buildGraph };

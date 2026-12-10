// PHASE 10: MCP server (stdio), exposing exactly three tools.
//
// !!! THE SDK WRAPPER IS NOT YET VERIFIED !!!
// The tool logic (tools.js) is fully tested. This file only connects it to the
// MCP SDK, which could not be installed where this was written. To verify:
//   npm install --save-exact @modelcontextprotocol/sdk zod@3
//   then follow "Testing the MCP server" in the README.
//
// Authentication: an MCP client starts this program with the user's API key in
// the MCP_API_KEY environment variable. The key is checked on EVERY tool call by
// tools.js. It is never taken from tool arguments, and "team" is not an argument.
//
// IMPORTANT: on stdio, standard output carries the MCP protocol itself, so all
// logging here goes to standard error.

require("dotenv").config();

const { loadConfig } = require("../config");
const { createLogger } = require("../utils/logger");
const { buildServices } = require("../bootstrap");
const { createToolHandlers } = require("./tools");

function respond(result) {
  return { content: [{ type: "text", text: JSON.stringify(result.body) }], isError: result.status !== 200 };
}

async function main() {
  let sdk;
  let zod;
  try {
    sdk = {
      McpServer: require("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      StdioServerTransport: require("@modelcontextprotocol/sdk/server/stdio.js").StdioServerTransport,
    };
    zod = require("zod");
  } catch {
    throw new Error("Run: npm install --save-exact @modelcontextprotocol/sdk zod@3");
  }
  const { z } = zod;

  const config = loadConfig();
  const logger = createLogger({ level: config.logLevel, write: (line) => console.error(line) });
  const services = await buildServices(config, logger);
  const handlers = createToolHandlers({
    registry: services.registry,
    service: services.knowledge,
    audit: services.audit,
  });
  const token = process.env.MCP_API_KEY;

  const server = new sdk.McpServer({ name: "secure-knowledge-assistant", version: "1.0.0" });

  server.tool(
    "search_knowledge",
    "Search the company documents you are allowed to see. Returns matching sections with their document and section names.",
    { query: z.string().describe("What to search for") },
    async (args) => respond(await handlers.callTool("search_knowledge", args, token))
  );

  server.tool(
    "get_document_section",
    "Read one section of a document you are allowed to see.",
    {
      document_id: z.string().describe("Document id, for example GEN-005"),
      section: z.string().describe("Section name or number, for example '5.3' or 'Annual Leave'"),
    },
    async (args) => respond(await handlers.callTool("get_document_section", args, token))
  );

  server.tool(
    "list_sources",
    "List the documents you are allowed to see.",
    async () => respond(await handlers.callTool("list_sources", {}, token))
  );

  await server.connect(new sdk.StdioServerTransport());
  logger.info("mcp_server_started", {});
}

main().catch((error) => {
  console.error("MCP server failed to start:", error.message);
  process.exit(1);
});

// PHASE 10: The three MCP tools, as plain functions.
//
//   search_knowledge       search authorised documents
//   get_document_section   read one section (authorisation checked first)
//   list_sources           list the documents this key may see
//
// The MCP server enforces authentication and authorisation ITSELF, here, on every
// call. It does not rely on the LangGraph agent for security; the agent is not
// even involved. server.js (the MCP SDK wrapper) only moves requests in and out.
//
// callTool() returns { status, body }:  200 + data, or an error with the same
// generic shapes the REST API uses. "Not found" is identical for restricted and
// missing documents.

const TOOL_NAMES = ["search_knowledge", "get_document_section", "list_sources"];

const TOKEN_PATTERN = /^[A-Za-z0-9._~+/=-]{1,512}$/;
const MAX_QUERY_LENGTH = 1000;
const MAX_ID_LENGTH = 100;

const errors = {
  unauthorized: { status: 401, body: { error: { code: "unauthorized", message: "Invalid or missing API key." } } },
  notFound: { status: 404, body: { error: { code: "not_found", message: "Not found." } } },
  invalid: (message) => ({ status: 400, body: { error: { code: "invalid_request", message } } }),
  failed: { status: 500, body: { error: { code: "internal_error", message: "Internal server error." } } },
};

function text(value, name, maxLength) {
  if (typeof value !== "string" || value.trim() === "") return { error: `"${name}" must be non-empty text.` };
  if (value.trim().length > maxLength) return { error: `"${name}" must be at most ${maxLength} characters.` };
  return { value: value.trim() };
}

// Each tool: how to check its arguments and how to run it.
function defineTools(service) {
  return {
    search_knowledge: {
      validate(args) {
        const query = text(args.query, "query", MAX_QUERY_LENGTH);
        return query.error ? { error: query.error } : { value: { query: query.value } };
      },
      auditQuery: (input) => input.query,
      async run(identity, input) {
        const results = await service.search(identity, input.query);
        // No results looks the same whether nothing matched or everything matching was restricted.
        return results.length === 0 ? null : { count: results.length, data: { results } };
      },
    },

    get_document_section: {
      validate(args) {
        const document = text(args.document_id, "document_id", MAX_ID_LENGTH);
        const section = text(args.section, "section", MAX_ID_LENGTH);
        if (document.error || section.error) return { error: document.error || section.error };
        return { value: { document_id: document.value, section: section.value } };
      },
      auditQuery: (input) => `${input.document_id} / ${input.section}`,
      async run(identity, input) {
        const found = await service.getSection(identity, input.document_id, input.section);
        return found ? { count: 1, data: found } : null;
      },
    },

    list_sources: {
      validate: () => ({ value: {} }),
      auditQuery: () => "",
      async run(identity) {
        const sources = await service.listSources(identity);
        return { count: sources.length, data: { sources } };
      },
    },
  };
}

function createToolHandlers({ registry, service, audit }) {
  const tools = defineTools(service);

  function record(tool, identity, query, outcome, status, extra = {}) {
    audit.record({
      event: "tool_call",
      tool,
      team: identity ? identity.team : null,
      keyId: identity ? identity.keyId : undefined,
      query,
      outcome,
      status,
      ...extra,
    });
  }

  return {
    toolNames: TOOL_NAMES,

    /**
     * name:  which tool
     * args:  the tool arguments (untrusted)
     * token: the API key (from the MCP client's configuration, never from `args`)
     */
    async callTool(name, args, token) {
      // 1. Authenticate. No key, a bad key and a revoked key all look the same.
      const checked =
        typeof token === "string" && TOKEN_PATTERN.test(token)
          ? registry.authenticate(token)
          : { ok: false, reason: typeof token === "string" && token ? "malformed" : "missing" };

      if (!checked.ok) {
        record(TOOL_NAMES.includes(name) ? name : "unknown", null, "", "unauthorized", 401, { reason: checked.reason });
        return errors.unauthorized;
      }
      const identity = checked.identity;

      // 2. Only the three known tools exist.
      const tool = Object.prototype.hasOwnProperty.call(tools, name) ? tools[name] : null;
      if (!tool) {
        record("unknown", identity, "", "invalid", 404, { reason: "unknown_tool" });
        return errors.notFound;
      }

      // 3. Validate arguments. Note: a "team" argument, if sent, is simply never read.
      const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};
      const parsed = tool.validate(safeArgs);
      if (parsed.error) {
        record(name, identity, "", "invalid", 400);
        return errors.invalid(parsed.error);
      }

      // 4. Run it, with the identity from the key.
      const query = tool.auditQuery(parsed.value);
      try {
        const outcome = await tool.run(identity, parsed.value);
        if (outcome === null) {
          record(name, identity, query, "not_found", 404, { resultCount: 0 });
          return errors.notFound;
        }
        record(name, identity, query, "found", 200, { resultCount: outcome.count });
        return { status: 200, body: outcome.data };
      } catch {
        record(name, identity, query, "error", 500);
        return errors.failed;
      }
    },
  };
}

module.exports = { createToolHandlers, TOOL_NAMES };

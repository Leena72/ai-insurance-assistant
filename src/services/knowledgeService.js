// The four things the system can do. The REST API and the MCP server both call
// these, so there is exactly one implementation of each.
//
// Every method takes `identity`, the object produced by API-key authentication
// ({ keyId, team, allowedTeams }). None of them accepts a team from anywhere else.

function createKnowledgeService({ store, retriever, agent }) {
  return {
    // Question answering (REST POST /ask).
    ask(identity, question) {
      return agent.answer({ question, identity });
    },

    // Search only: the matching sections, no generated answer (MCP search_knowledge).
    async search(identity, query) {
      const { results } = await retriever.retrieve({ question: query, team: identity.team });
      return results.map((result) => ({
        document: result.title,
        doc_id: result.doc_id,
        section: result.section,
        section_number: result.section_number,
        version: result.version,
        date: result.date,
        text: result.text,
        score: Math.round(result.score * 1000) / 1000,
      }));
    },

    // One section of one document, or null (MCP get_document_section).
    // null means "not found" for restricted and missing documents alike.
    getSection(identity, documentId, section) {
      return store.getSection({ docId: documentId, section }, identity.allowedTeams);
    },

    // The documents this identity may see (MCP list_sources).
    listSources(identity) {
      return store.listDocuments(identity.allowedTeams);
    },
  };
}

module.exports = { createKnowledgeService };

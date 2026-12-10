// The answering model (the LLM that writes the reply).
// This is separate from the embedding model, which only turns text into vectors.
//
// Interface:  model.complete({ system, user }) -> Promise<string>
//   system: our fixed rules (never contains user text)
//   user:   the question plus the retrieved document sections
//
// We use Node's built-in fetch, so no extra dependency is needed.

const REQUEST_TIMEOUT_MS = 30000;

class LlmError extends Error {
  constructor(message, { retryable = false, status } = {}) {
    super(message);
    this.name = "LlmError";
    this.retryable = retryable;
    this.status = status;
  }
}

// OpenAI chat model. Temperature 0 makes answers repeatable. JSON mode makes
// the reply machine-readable. Errors never include the key or the response body.
function createOpenAIChat({ apiKey, model }, fetchImpl = fetch) {
  if (!apiKey) {
    throw new Error('Missing API key for the OpenAI answering model. Set OPENAI_API_KEY in your .env file.');
  }

  return {
    name: "openai",
    model,
    async complete({ system, user }) {
      let response;
      try {
        response = await fetchImpl("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model,
            temperature: 0,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        throw new LlmError("LLM request failed: network error", { retryable: true });
      }

      if (!response.ok) {
        throw new LlmError(`LLM request failed with HTTP ${response.status}`, {
          retryable: response.status === 429 || response.status >= 500,
          status: response.status,
        });
      }

      let data;
      try {
        data = await response.json();
      } catch {
        throw new LlmError("LLM response was not valid JSON", { retryable: true });
      }
      return (data.choices && data.choices[0] && data.choices[0].message.content) || "";
    },
  };
}

// Local Ollama chat model. No API key. `json: true` is used for the final answer
// so the reply is machine-readable; the query rewrite stays plain text.
function createOllamaChat({ model, ollamaBaseUrl }, fetchImpl = fetch) {
  const base = (ollamaBaseUrl || "http://localhost:11434").replace(/\/+$/, "");
  return {
    name: "ollama",
    model,
    async complete({ system, user, json = false }) {
      let response;
      try {
        response = await fetchImpl(`${base}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            stream: false,
            think: false,
            ...(json ? { format: "json" } : {}),
            options: { temperature: 0 },
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
          }),
          signal: AbortSignal.timeout(120000),
        });
      } catch {
        throw new LlmError("LLM request failed: network error", { retryable: true });
      }

      if (!response.ok) {
        throw new LlmError(`LLM request failed with HTTP ${response.status}`, {
          retryable: response.status === 429 || response.status >= 500,
          status: response.status,
        });
      }

      let data;
      try {
        data = await response.json();
      } catch {
        throw new LlmError("LLM response was not valid JSON", { retryable: true });
      }
      return (data.message && data.message.content) || "";
    },
  };
}

// Creates the model chosen in configuration.
function createChatModel(llmConfig, fetchImpl) {
  switch (llmConfig.provider) {
    case "openai":
      return createOpenAIChat(llmConfig, fetchImpl);
    case "ollama":
      return createOllamaChat(llmConfig, fetchImpl);
    default:
      throw new Error(`Unknown LLM provider "${llmConfig.provider}".`);
  }
}

// TEST DOUBLE ONLY: a scripted model that returns whatever `respond` decides.
// It records every call so tests can prove what the model was (and was not) shown.
function createScriptedChat(respond) {
  const calls = [];
  return {
    name: "scripted-test-double",
    model: "scripted",
    calls,
    async complete({ system, user }) {
      calls.push({ system, user });
      return respond(system, user);
    },
  };
}

module.exports = { createChatModel, createScriptedChat, LlmError };

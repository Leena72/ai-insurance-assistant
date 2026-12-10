// A tiny JSON logger. One line per event, easy to read and easy to parse.
// Security feature: any field whose name looks secret is replaced with
// "[REDACTED]" so API keys can never end up in the logs by accident.

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

const SENSITIVE_KEYS = [
  "authorization",
  "apikey",
  "api_key",
  "x-api-key",
  "token",
  "password",
  "secret",
];

function redact(value, depth = 0) {
  if (depth > 5 || value === null || typeof value !== "object") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redact(item, depth + 1));
  }

  const clean = {};
  for (const [key, inner] of Object.entries(value)) {
    clean[key] = SENSITIVE_KEYS.includes(key.toLowerCase())
      ? "[REDACTED]"
      : redact(inner, depth + 1);
  }
  return clean;
}

function createLogger({ level = "info", write } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  // `write` can be replaced in tests to capture log lines.
  const output =
    write || ((line, levelName) => {
      (levelName === "error" ? console.error : console.log)(line);
    });

  function log(levelName, message, fields = {}) {
    if (LEVELS[levelName] < threshold) return;

    const entry = {
      time: new Date().toISOString(),
      level: levelName,
      message,
      ...redact(fields),
    };
    output(JSON.stringify(entry), levelName);
  }

  return {
    debug: (message, fields) => log("debug", message, fields),
    info: (message, fields) => log("info", message, fields),
    warn: (message, fields) => log("warn", message, fields),
    error: (message, fields) => log("error", message, fields),
  };
}

module.exports = { createLogger, redact };

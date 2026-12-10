const path = require("path");
const express = require("express");

const { requestLogger } = require("./middleware/requestLogger");
const { notFoundHandler, createErrorHandler } = require("./middleware/errorHandler");
const { createAskRouter } = require("./routes/ask");

// The demo chat page (plain HTML/CSS/JS in /public). It is only a convenience:
// it has no special access. Every question still goes through POST /ask and is
// authorised by the API key on the server.
const PUBLIC_DIR = path.join(__dirname, "..", "public");

// Strict headers for the page: only this server may supply scripts, styles and
// connections; no inline scripts; the page cannot be framed by other sites.
function setPageSecurityHeaders(res) {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; " +
      "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-cache");
}

/**
 * Builds the Express application WITHOUT starting a server.
 * Keeping "build the app" separate from "listen on a port" lets tests
 * call the app directly (no real network port needed).
 */
function createApp({ logger, services }) {
  const app = express();

  app.disable("x-powered-by"); // do not advertise the framework
  app.use(requestLogger(logger));
  app.use(express.json({ limit: "10kb" })); // reject oversized bodies

  // Health check: used by Docker later to know the service is alive.
  // It is public on purpose and reveals nothing about documents.
  app.get("/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // The API proper. Only mounted when the services are provided.
  // services = { registry, audit, knowledge, limits: { perIpPerMinute, perKeyPerMinute } }
  if (services) app.use(createAskRouter({ ...services, logger }));

  // Serves GET / and the page's files. Dotfiles are never served.
  app.use(express.static(PUBLIC_DIR, { dotfiles: "ignore", setHeaders: setPageSecurityHeaders }));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}

module.exports = { createApp };

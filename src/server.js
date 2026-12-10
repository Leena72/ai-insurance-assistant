// Entry point of the REST API: loads settings, builds the system, starts listening.
require("dotenv").config(); // reads the .env file into process.env

const { loadConfig } = require("./config");
const { createLogger } = require("./utils/logger");
const { buildServices } = require("./bootstrap");
const { createApp } = require("./app");

async function main() {
  const config = loadConfig();
  const logger = createLogger({ level: config.logLevel });
  const services = await buildServices(config, logger);
  const app = createApp({ logger, services });

  app.listen(config.port, () => {
    logger.info("server_started", { port: config.port, env: config.nodeEnv });
  });
}

main().catch((error) => {
  console.error("Failed to start:", error.message);
  process.exit(1);
});

import { createApp } from "./app.js";
import { config } from "./config.js";
import { migrate } from "./db/migrate.js";
import { pool } from "./db/pool.js";
import { log } from "./lib/log.js";
import { startScheduler } from "./lib/reminders.js";

async function main() {
  await migrate(false); // forward-only, additive migrations
  const server = createApp().listen(config.port, () => log.info({ port: config.port }, "OWNIT listening"));
  if (config.runScheduler) startScheduler();
  const shutdown = () => { log.info("shutting down"); server.close(() => pool.end().then(() => process.exit(0))); };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
main().catch((e) => { log.fatal({ err: e.message }, "startup failed"); process.exit(1); });

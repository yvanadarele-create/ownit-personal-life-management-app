import type { IncomingMessage, ServerResponse } from "node:http";
import { createApp } from "./app.js";
import { migrate } from "./db/migrate.js";

// Serverless entry (Vercel). Migrations are forward-only and run once per cold start.
const app = createApp();
let ready: Promise<void> | null = null;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  ready ??= migrate(false).catch((e) => { ready = null; throw e; });
  try {
    await ready;
  } catch {
    res.statusCode = 503;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Service is starting up. Please try again.", code: "unavailable" }));
    return;
  }
  return app(req as any, res as any);
}

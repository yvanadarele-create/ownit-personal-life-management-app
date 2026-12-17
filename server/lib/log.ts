import pino from "pino";
import { config } from "../config.js";

/**
 * Privacy-conscious logger: never log request bodies, cookies, auth headers,
 * journal content or emails. Only method, route, status, timing and opaque ids.
 */
export const log = pino({
  level: config.isTest ? "silent" : process.env.LOG_LEVEL ?? "info",
  redact: {
    paths: ["req.headers.cookie", "req.headers.authorization", "*.password", "*.email", "*.content", "*.body", "*.token"],
    censor: "[redacted]",
  },
});

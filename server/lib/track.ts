import { pool } from "../db/pool.js";
import { log } from "./log.js";

/** Content-free usage event (event name + user id only). Never blocks the request. */
export function track(userId: string | null, event: string) {
  pool.query(`INSERT INTO activity_events(user_id, event) VALUES ($1,$2)`, [userId, event]).catch((e) => log.warn({ err: e.message }, "track failed"));
}

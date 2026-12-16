import { z } from "zod";
import { HttpError } from "./errors.js";
import { isISODate, isValidTimezone } from "./dates.js";

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issues = r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    throw new HttpError(400, issues[0] ? `${issues[0].path || "input"}: ${issues[0].message}` : "Invalid input", "validation_error", issues);
  }
  return r.data;
}

export const zDate = z.string().refine(isISODate, "must be a date YYYY-MM-DD");
export const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must be HH:MM");
export const zTimezone = z.string().max(64).refine(isValidTimezone, "unknown time zone");
export const zUuid = z.string().uuid();
export const zText = (max: number) => z.string().trim().max(max);
export const zColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

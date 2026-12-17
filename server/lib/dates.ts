import { DateTime, IANAZone } from "luxon";

/** All calendar dates are ISO 'YYYY-MM-DD' strings in the user's local time zone. */
export type ISODate = string;

export const isValidTimezone = (tz: string) => IANAZone.isValidZone(tz);

export function todayIn(tz: string, now: Date = new Date()): ISODate {
  return DateTime.fromJSDate(now).setZone(tz).toISODate()!;
}

const d = (iso: ISODate) => DateTime.fromISO(iso, { zone: "UTC" });

export const addDays = (iso: ISODate, n: number): ISODate => d(iso).plus({ days: n }).toISODate()!;
/** ISO weekday: 1 = Monday ... 7 = Sunday */
export const weekday = (iso: ISODate): number => d(iso).weekday;
/** Monday of the ISO week containing the date */
export const weekStart = (iso: ISODate): ISODate => d(iso).startOf("week").toISODate()!;
export const monthStart = (iso: ISODate): ISODate => d(iso).startOf("month").toISODate()!;
export const monthEnd = (iso: ISODate): ISODate => d(iso).endOf("month").toISODate()!;
export const daysBetween = (a: ISODate, b: ISODate): number => Math.round(d(b).diff(d(a), "days").days);

export function eachDay(from: ISODate, to: ISODate): ISODate[] {
  const out: ISODate[] = [];
  for (let x = from; x <= to; x = addDays(x, 1)) out.push(x);
  return out;
}

/** Local wall-clock time 'HH:MM' for the user right now */
export function localTimeIn(tz: string, now: Date = new Date()): string {
  return DateTime.fromJSDate(now).setZone(tz).toFormat("HH:mm");
}

export const isISODate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && DateTime.fromISO(s).isValid;

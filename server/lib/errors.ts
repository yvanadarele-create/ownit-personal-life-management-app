export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: unknown) {
    super(message);
  }
}
export const notFound = (what = "Resource") => new HttpError(404, `${what} not found`, "not_found");
export const forbidden = (msg = "Forbidden") => new HttpError(403, msg, "forbidden");
export const paymentRequired = (msg: string, code = "upgrade_required") => new HttpError(402, msg, code);

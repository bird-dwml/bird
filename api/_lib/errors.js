export class ApiError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status; this.code = code; this.extra = extra || {};
  }
}
export const bad = (code, msg, extra) => new ApiError(400, code, msg, extra);
export const unproc = (code, msg, extra) => new ApiError(422, code, msg, extra);

export function upstreamError(err, prefix) {
  if (err instanceof ApiError) return err;
  if (err && err.rateLimited)
    return new ApiError(429, "upstream_rate_limited",
      (prefix || "上游服務") + "被 rate limit，請稍後再試：" + err.message,
      { retry_after: 60 });
  return new ApiError(502, "upstream_failed",
    (prefix ? prefix + "：" : "") + String((err && err.message) || err));
}

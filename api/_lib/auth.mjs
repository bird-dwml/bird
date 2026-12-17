import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError } from './errors.mjs';
export const sha256hex = s => createHash('sha256').update(String(s), 'utf8').digest('hex');
export function safeEqual(a, b) {
  const ba = Buffer.from(String(a || "")), bb = Buffer.from(String(b || ""));
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}
const RL = new Map();
export function rateCheck(key, limit, windowMs) {
  const now = Date.now();
  const arr = (RL.get(key) || []).filter(t => now - t < windowMs);
  RL.set(key, arr);
  if (arr.length >= limit)
    return Math.max(1, Math.ceil((windowMs - (now - arr[0])) / 1000));
  return 0;
}
export function rateHit(key) {
  const arr = RL.get(key) || [];
  arr.push(Date.now());
  RL.set(key, arr);
  if (RL.size > 5000) { /* 防 Map 無限長大 */
    const now = Date.now();
    for (const [k, v] of RL) if (!v.length || now - v[v.length - 1] > 3600000) RL.delete(k);
  }
}
export function clientIp(req) {
  const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return xff || String(req.headers["x-real-ip"] || "") || "unknown";
}
export function enforceRate(req, bucket, limit, windowMs) {
  const key = bucket + ":" + clientIp(req);
  const retry = rateCheck(key, limit, windowMs);
  if (retry) throw new ApiError(429, "rate_limited",
    "請求太頻繁，請稍後再試（約 " + retry + " 秒）", { retry_after: retry });
  rateHit(key);
}
const LEGACY_AUTH_HASH =
  "4fc53e8e2a35743bf0c215ac06b8be4c148af19baf3815ee4790ec8b5e3da94e";
export function expectedAuth() {
  const pw = process.env.WORKBENCH_PASSWORD;
  if (pw) return { hash: sha256hex(pw), mode: "env" };
  const h = String(process.env.WORKBENCH_PASSWORD_HASH || "").trim().toLowerCase();
  if (/^[a-f0-9]{64}$/.test(h)) return { hash: h, mode: "env" };
  if (h) console.warn("WORKBENCH_PASSWORD_HASH 格式不正確（需 64 字元 hex），fallback 舊密碼門");
  return { hash: LEGACY_AUTH_HASH, mode: "legacy-fallback" };
}
function sessionSecret(expected) {
  return process.env.WORKBENCH_SESSION_SECRET || expected.hash;
}
export function issueToken(expected) {
  const exp = Date.now() + 30 * 24 * 3600 * 1000;
  const sig = createHmac("sha256", sessionSecret(expected))
    .update("v1." + exp).digest("hex");
  return { token: "v1." + exp + "." + sig, exp };
}
function verifyToken(token, expected) {
  const m = /^v1\.(\d{10,16})\.([a-f0-9]{64})$/.exec(String(token || ""));
  if (!m || Number(m[1]) <= Date.now()) return false;
  const sig = createHmac("sha256", sessionSecret(expected))
    .update("v1." + m[1]).digest("hex");
  return safeEqual(sig, m[2]);
}
export function checkAuth(req, expected) {
  const pwHeader = req.headers["x-workbench-password"];
  if (pwHeader) return safeEqual(sha256hex(pwHeader), expected.hash);
  const auth = String(req.headers["x-workbench-auth"] || "");
  if (!auth) return false;
  if (auth.startsWith("v1.")) return verifyToken(auth, expected);
  return safeEqual(auth.toLowerCase(), expected.hash);
}

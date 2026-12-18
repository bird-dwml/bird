import { createSign } from "node:crypto";

let cachedAuth = { token: "", exp: 0, projectId: "" };

function parseServiceAccount() {
  const raw = String(process.env.FIREBASE_SERVICE_ACCOUNT || "").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8"));
  } catch (e) {
    return null;
  }
}

export function hasFirestore() {
  return !!parseServiceAccount();
}

function b64url(input) {
  return Buffer.from(input).toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function getAccessToken() {
  const sa = parseServiceAccount();
  if (!sa || !sa.client_email || !sa.private_key || !sa.project_id) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT 格式不完整");
  }
  const now = Math.floor(Date.now() / 1000);
  if (cachedAuth.token && cachedAuth.exp - 60 > now && cachedAuth.projectId === sa.project_id) {
    return cachedAuth;
  }
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const signer = createSign("RSA-SHA256");
  signer.update(header + "." + claim);
  const sig = signer.sign(sa.private_key, "base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" +
      encodeURIComponent(header + "." + claim + "." + sig),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error("Firebase OAuth2 取得權杖失敗：" + (data.error_description || data.error || res.status));
  }
  cachedAuth = { token: data.access_token, exp: now + (Number(data.expires_in) || 3600), projectId: sa.project_id };
  return cachedAuth;
}

export function encodeFsVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeFsVal) } };
  if (typeof v === "object") {
    const fields = {};
    for (const [k, val] of Object.entries(v)) {
      if (val !== undefined) fields[k] = encodeFsVal(val);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

export function decodeFsVal(v) {
  if (!v || typeof v !== "object") return null;
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("stringValue" in v) return v.stringValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decodeFsVal);
  if ("mapValue" in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) out[k] = decodeFsVal(val);
    return out;
  }
  return null;
}

function decodeDoc(doc) {
  const out = {};
  for (const [k, val] of Object.entries((doc && doc.fields) || {})) out[k] = decodeFsVal(val);
  out.__docId = doc && doc.name ? doc.name.split("/").pop() : "";
  return out;
}

async function fsFetch(path, options = {}) {
  const { token, projectId } = await getAccessToken();
  const base = "https://firestore.googleapis.com/v1/projects/" + projectId + "/databases/(default)/documents";
  const res = await fetch(base + path, {
    ...options,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error("Firestore " + path + " 失敗（HTTP " + res.status + "）：" + (data.error?.message || "unknown"));
  }
  return data;
}

export async function fsFindProjectByName(name) {
  const res = await fsFetch("/projects?pageSize=100");
  const docs = (res && res.documents) || [];
  for (const d of docs) {
    const obj = decodeDoc(d);
    if (obj.name === name) return obj;
  }
  return null;
}

export async function fsSaveProject(docId, obj) {
  const fields = {};
  for (const [k, val] of Object.entries(obj)) {
    if (k === "__docId" || val === undefined) continue;
    fields[k] = encodeFsVal(val);
  }
  return fsFetch("/projects/" + encodeURIComponent(docId), {
    method: "PATCH",
    body: JSON.stringify({ fields }),
  });
}

export async function fsSaveJob(jobId, obj) {
  const fields = {};
  for (const [k, val] of Object.entries(obj)) {
    if (val === undefined) continue;
    fields[k] = encodeFsVal(val);
  }
  return fsFetch("/jobs/" + encodeURIComponent(jobId), {
    method: "PATCH",
    body: JSON.stringify({ fields }),
  });
}

export async function gh(path, token, options = {}) {
  const res = await fetch("https://api.github.com" + path, {
    ...options,
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      "User-Agent": "handdrawn-workbench",
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      "GitHub API " + path + " 失敗（HTTP " + res.status + "）：" +
        (data.message || "unknown"));
    err.status = res.status;
    err.rateLimited = res.status === 429 ||
      (res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" ||
        /rate limit/i.test(data.message || "")));
    throw err;
  }
  return data;
}

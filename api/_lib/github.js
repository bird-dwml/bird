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

export async function batchDeleteGitPaths(repoBase, branch, token, paths) {
  const target = [...new Set((paths || []).filter(Boolean))];
  if (!target.length) return { deleted: [], skipped: [], committed: false };
  const ref = await gh(repoBase + "/git/ref/heads/" + encodeURIComponent(branch), token);
  const headSha = ref && ref.object && ref.object.sha;
  if (!headSha) throw new Error("無法取得分支 HEAD SHA");
  const commit = await gh(repoBase + "/git/commits/" + headSha, token);
  const baseTreeSha = commit && commit.tree && commit.tree.sha;
  if (!baseTreeSha) throw new Error("無法取得 base_tree SHA");
  const fullTree = await gh(repoBase + "/git/trees/" + baseTreeSha + "?recursive=1", token);
  const existing = new Set(((fullTree && fullTree.tree) || [])
    .filter(item => item.type === "blob")
    .map(item => item.path));
  const deleted = target.filter(p => existing.has(p));
  const skipped = target.filter(p => !existing.has(p));
  if (!deleted.length) return { deleted, skipped, committed: false };
  const newTree = await gh(repoBase + "/git/trees", token, {
    method: "POST",
    body: JSON.stringify({
      base_tree: baseTreeSha,
      tree: deleted.map(p => ({ path: p, mode: "100644", type: "blob", sha: null })),
    }),
  });
  const newCommit = await gh(repoBase + "/git/commits", token, {
    method: "POST",
    body: JSON.stringify({
      message: "trash: batch purge " + deleted.length + " assets",
      tree: newTree.sha,
      parents: [headSha],
    }),
  });
  await gh(repoBase + "/git/refs/heads/" + encodeURIComponent(branch), token, {
    method: "PATCH",
    body: JSON.stringify({ sha: newCommit.sha }),
  });
  return { deleted, skipped, committed: true, commit_sha: newCommit.sha };
}

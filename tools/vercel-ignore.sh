#!/usr/bin/env bash
# Vercel ignoreCommand: exit 0 = skip deployment, exit 1 = deploy.
# Skip only when every file changed since the previous deployed commit
# (VERCEL_GIT_PREVIOUS_SHA, covering multi-commit pushes) is under inbox/.
# Any doubt (no base, diff failure, empty diff) -> deploy, never miss a release.
BASE="$VERCEL_GIT_PREVIOUS_SHA"
if [ -n "$BASE" ] && ! git cat-file -e "$BASE^{commit}" 2>/dev/null; then
  git fetch --depth=1 origin "$BASE" >/dev/null 2>&1 || true
fi
if [ -z "$BASE" ] || ! git cat-file -e "$BASE^{commit}" 2>/dev/null; then
  # No usable previous commit: only trust HEAD^ for a single-commit check
  # when there is no previous SHA at all (first deployment builds anyway).
  if [ -n "$BASE" ]; then exit 1; fi
  BASE="HEAD^"
  git cat-file -e "$BASE^{commit}" 2>/dev/null || exit 1
fi
CHANGED="$(git diff --name-only "$BASE" HEAD 2>/dev/null)" || exit 1
[ -n "$CHANGED" ] || exit 1
if printf '%s\n' "$CHANGED" | grep -qv '^inbox/'; then
  exit 1
fi
echo "only inbox/ changes since $BASE, skip deployment"
exit 0

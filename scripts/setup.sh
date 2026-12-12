#!/usr/bin/env bash
# Install the git hooks, then dependencies in a fresh worktree (no-op when node_modules exists). Quiet on success,
# never fails. Run it by hand in a new worktree; the Claude Code SessionStart hook also calls it.
cd "$(dirname "$0")/.." || exit 0
# Repository git hooks (pre-push refuses pushes to main); shared by every worktree.
[ "$(git config core.hooksPath)" = scripts/git-hooks ] || git config core.hooksPath scripts/git-hooks
[ -d node_modules ] && exit 0
if ! command -v pnpm >/dev/null 2>&1; then
  echo "kwazat: node_modules is missing and pnpm is not on PATH; install pnpm, then run: pnpm install --frozen-lockfile"
  exit 0
fi
if out=$(pnpm install --frozen-lockfile --prefer-offline 2>&1); then
  echo "kwazat: installed dependencies (node_modules was missing)."
else
  echo "kwazat: pnpm install failed; run 'pnpm install --frozen-lockfile' by hand. Last output:"
  echo "$out" | tail -n 15
fi
exit 0

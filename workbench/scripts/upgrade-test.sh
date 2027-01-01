#!/usr/bin/env bash
# upgrade-test.sh — the branch's migrations applied over another branch's,
# on a database with rows in it (`pnpm database:upgrade-test [ref]`, and
# `pnpm check` and CI's `tests` jobs on each PR):
# source/database/tests/upgrade.test.ts. The ref defaults to origin/main,
# which PRs target, or, as `pnpm check` does in a copy that isn't on GitHub
# yet, main. With neither, before main has a commit, there's nothing to
# upgrade from, and it says so. On a Mac or Windows, outside GitHub, it
# refuses to start (local-limit.ts).
set -euo pipefail

cd "$(dirname "$0")/../.."
node --disable-warning=ExperimentalWarning workbench/scripts/local-limit.ts refuse "the upgrade test"

# Whether a ref names a commit: never outside a git repository
has_commit() {
    git rev-parse --verify --quiet "$1^{commit}" >/dev/null 2>&1
}

ref=${1:-}
if [ -z "$ref" ]; then
    if has_commit origin/main; then
        ref=origin/main
    elif has_commit main; then
        echo "There's no origin/main, as in a copy that isn't on GitHub yet, so this upgrades from main"
        ref=main
    else
        echo "There's no origin/main or main with a commit yet, so there's nothing to upgrade from"
        exit 0
    fi
fi

UPGRADE_FROM=$ref pnpm exec vitest run source/database/tests/upgrade.test.ts

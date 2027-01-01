#!/usr/bin/env bash
# check.sh — everything CI checks, as `pnpm check`: two parts, which CI's
# jobs run side by side (.github/workflows/ci.yml), and so does this, so a
# branch that passes here passes there.
#
#   static     biome, read-only (formatting, lint and imports), tests of
#              CI's result verifier and of the load order check, the tests'
#              stand-ins for the app's own files, tests of the limit on
#              someone's own computer, migration order, squawk and typecheck
#   production the build with its prerender, then the smoke test, migrated,
#              started and probed the way Railway runs it (smoke-test.mjs)
#   code       static and production together
#   tests      the tests, on this checkout's Postgres (source/database/local/),
#              the upgrade test among them: the branch's migrations over the
#              base branch's, with rows in between
#              (source/database/tests/upgrade.test.ts)
#
# `check.sh <part>` runs one part, as each of CI's jobs does, and
# `check.sh tests 1/3` one shard of the tests. With no part named, it runs
# them both at once, each into a log of its own, prints each part's log
# whole once it's done, then which passed and how long each took.
#
# The upgrade test upgrades from origin/main, or UPGRADE_FROM (CI's is the
# PR's base or the tip before the push). It's fetched first. Offline, it's
# what was fetched last. A copy that isn't on GitHub yet, with no
# origin/main, upgrades from its own main, and before main has a commit (a
# download isn't a git repository until its setup's step 3), the upgrade
# test is skipped. Either says so. A UPGRADE_FROM that's set is used as it
# is, never replaced.
#
# On a Mac or Windows, outside GitHub, it refuses to start (local-limit.ts).
set -euo pipefail

cd "$(dirname "$0")/../.."
node --disable-warning=ExperimentalWarning workbench/scripts/local-limit.ts refuse "the full check"
script="$(pwd)/workbench/scripts/check.sh"

part=${1:-all}
argument=${2:-}
upgrade_from=${UPGRADE_FROM:-origin/main}

case $part in
all | code | static | production | tests) ;;
*)
    echo "Usage: check.sh [code | static | production | tests [shard]], like check.sh tests 1/3" >&2
    exit 2
    ;;
esac

step() {
    printf '\n▸ %s\n' "$1"
}

# Fetches a branch on origin (`origin/main`) or a commit, unless the
# `pnpm check` that started this part already has, or there's no origin to
# fetch from yet. A shallow clone, like CI's, fetches just that commit. A
# whole one fetches it all, since --depth would make it shallow.
fetch() {
    if [ -n "${CHECK_FETCHED:-}" ] || ! git remote get-url origin >/dev/null 2>&1; then
        return
    fi
    local depth=""
    if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
        depth="--depth=1"
    fi
    # shellcheck disable=SC2086
    if ! git fetch --quiet --no-tags $depth origin "${1#origin/}"; then
        echo "Couldn't fetch $1, so this goes by what was fetched last" >&2
    fi
}

# A hosted runner discards its databases at the end of the job. Keep the
# many small files from Postgres's template copies in memory there, with
# the usual directory on disk everywhere else.
if [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] && [ -w /dev/shm ] &&
    [ ! -e .postgres ] && [ "$(df -Pk /dev/shm | awk 'NR == 2 { print $4 }')" -ge 1048576 ]; then
    ln -s "$(mktemp -d /dev/shm/postgres.XXXXXX)" .postgres
    echo "Using /dev/shm for temporary Postgres files."
fi

static_checks() {
    step "Biome"
    node_modules/.bin/biome ci .

    step "CI result verification"
    node --test workbench/scripts/reuse.test.mjs

    step "The load order check's own tests"
    node --test workbench/scripts/check-load-order.test.mjs

    step "The tests' stand-ins for the app's own files"
    node --test workbench/scripts/stand-ins.test.mjs
    node workbench/scripts/stand-ins.mjs

    step "The limit on someone's own computer"
    node --disable-warning=ExperimentalWarning --test workbench/scripts/local-limit.test.mjs

    step "Migrations"
    workbench/scripts/check-migrations.sh

    step "Typecheck"
    pnpm typecheck
}

production() {
    step "Build"
    node_modules/.bin/vite build

    step "Smoke test: the build, as Railway runs it"
    node --disable-warning=ExperimentalWarning workbench/scripts/smoke-test.mjs
}

tests() {
    local shard=$1
    local name="Tests${shard:+ (shard $shard)}"
    fetch "$upgrade_from"
    if [ -n "${UPGRADE_FROM:-}" ] || has_commit origin/main; then
        step "$name, the upgrade test over $upgrade_from"
        UPGRADE_FROM=$upgrade_from run_tests "$shard"
    elif has_commit main; then
        step "$name, the upgrade test over main"
        echo "There's no origin/main, as in a copy that isn't on GitHub yet, so the upgrade test goes from main"
        UPGRADE_FROM=main run_tests "$shard"
    else
        step "$name, without the upgrade test"
        echo "There's no origin/main or main with a commit yet, so there's nothing to upgrade from, and the upgrade test is skipped"
        unset UPGRADE_FROM
        run_tests "$shard"
    fi
}

# Whether a ref names a commit: never outside a git repository
has_commit() {
    git rev-parse --verify --quiet "$1^{commit}" >/dev/null 2>&1
}

# An empty suite or shard means discovery or the matrix needs fixing.
run_tests() {
    node_modules/.bin/vitest run ${1:+--shard="$1"}
}

if [ "$part" != all ]; then
    case $part in
    code) static_checks; production ;;
    static) static_checks ;;
    production) production ;;
    tests) tests "$argument" ;;
    esac
    exit 0
fi

# Both parts at once, each this script again with the part named. The tests
# start this checkout's Postgres, so it's started here, once, and the base is
# fetched here once.
node --disable-warning=ExperimentalWarning source/database/local/server.ts start >/dev/null
fetch "$upgrade_from"
export CHECK_FETCHED=1

logs=$(mktemp -d "${TMPDIR:-/tmp}/check.XXXXXX")
names=()
pids=()

# Parts started in the background ignore Ctrl-C, so stopping this stops
# them, and whatever they started, too
trap 'trap - INT TERM; kill 0' INT TERM

# Starts a part: its name, then the arguments it takes
launch() {
    local name=$1
    shift
    (
        started=$SECONDS
        status=0
        "$script" "$@" >"$logs/$name.log" 2>&1 || status=$?
        echo "$status $((SECONDS - started))" >"$logs/$name.result"
    ) &
    pids+=($!)
    names+=("$name")
}

# In about the order they finish, which is the order they're printed in
launch tests tests
launch code code

failed=0
results=()
for index in "${!names[@]}"; do
    name=${names[$index]}
    wait "${pids[$index]}"
    read -r status seconds <"$logs/$name.result"
    printf '\n━━ %s ━━\n' "$name"
    cat "$logs/$name.log"
    if [ "$status" = 0 ]; then
        results+=("✓ $name, ${seconds} s")
    else
        results+=("✗ $name, ${seconds} s: $logs/$name.log")
        failed=1
    fi
done

printf '\n━━ pnpm check ━━\n'
printf '%s\n' "${results[@]}"
if [ "$failed" = 0 ]; then
    rm -rf "$logs"
fi
exit "$failed"

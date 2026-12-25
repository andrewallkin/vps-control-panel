#!/usr/bin/env bash
# Unit tests for git_pull_repo in lib/common.sh (used by update.sh --pull).
# Run: bash tests/test_update_pull.sh
set -u

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/common.sh
. "${REPO_DIR}/lib/common.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT

failures=0

assert_eq() {
  local name="$1" want="$2" got="$3"
  if [[ "${want}" == "${got}" ]]; then
    printf 'ok   %s\n' "${name}"
  else
    printf 'FAIL %s\n     want: %s\n     got:  %s\n' "${name}" "${want}" "${got}"
    failures=$((failures + 1))
  fi
}

assert_contains() {
  local name="$1" haystack="$2" needle="$3"
  if grep -qF -- "${needle}" <<<"${haystack}"; then
    printf 'ok   %s\n' "${name}"
  else
    printf 'FAIL %s\n     output is missing: %s\n     output: %s\n' "${name}" "${needle}" "${haystack}"
    failures=$((failures + 1))
  fi
}

# --- 1. Root running against a non-root checkout uses runuser + owner HOME ---

out_non_root="$(
  (
    id() {
      if [[ "${1:-}" == "-u" && $# -eq 1 ]]; then
        echo 0
      elif [[ "${1:-}" == "-u" && "${2:-}" == "andrew" ]]; then
        echo 1000
      else
        return 1
      fi
    }
    repo_owner() { echo "andrew"; }
    user_home() { echo "/home/andrew"; }
    runuser() { printf 'RUNUSER:%s\n' "$*"; }
    git() { printf 'DIRECT_GIT:%s\n' "$*"; }
    git_pull_repo "/home/andrew/vps-control-panel"
  )
)"

assert_contains "non-root owner uses runuser as repo owner" \
  "${out_non_root}" "RUNUSER:-u andrew -- env HOME=/home/andrew USER=andrew LOGNAME=andrew GIT_TERMINAL_PROMPT=0"
assert_contains "non-root owner passes safe.directory and --ff-only" \
  "${out_non_root}" "git -c safe.directory=/home/andrew/vps-control-panel -C /home/andrew/vps-control-panel pull --ff-only"

# --- 2. Root running against a root-owned checkout runs git directly ---------

out_root_owned="$(
  (
    id() { echo 0; }
    repo_owner() { echo "root"; }
    runuser() { printf 'RUNUSER:%s\n' "$*"; }
    git() { printf 'DIRECT_GIT:%s\n' "$*"; }
    git_pull_repo "/opt/vps-control-panel"
  )
)"

assert_eq "root-owned repo runs git directly with safe.directory" \
  "DIRECT_GIT:-c safe.directory=/opt/vps-control-panel -C /opt/vps-control-panel pull --ff-only" \
  "${out_root_owned}"

# --- 3. Real git repo fast-forward pull succeeds -----------------------------

git init --bare "${TMP}/origin.git" >/dev/null 2>&1
git clone "${TMP}/origin.git" "${TMP}/seed" >/dev/null 2>&1
git -C "${TMP}/seed" config user.email "test@example.com"
git -C "${TMP}/seed" config user.name "Test User"
printf 'v1\n' > "${TMP}/seed/version.txt"
git -C "${TMP}/seed" add version.txt
git -C "${TMP}/seed" commit -m "initial" >/dev/null 2>&1
git -C "${TMP}/seed" push origin HEAD:main >/dev/null 2>&1
git -C "${TMP}/origin.git" symbolic-ref HEAD refs/heads/main

git clone "${TMP}/origin.git" "${TMP}/checkout" >/dev/null 2>&1
printf 'v2\n' > "${TMP}/seed/version.txt"
git -C "${TMP}/seed" commit -am "second" >/dev/null 2>&1
git -C "${TMP}/seed" push origin HEAD:main >/dev/null 2>&1

git_pull_repo "${TMP}/checkout" >/dev/null 2>&1
pull_rc=$?
assert_eq "real git pull exits 0" "0" "${pull_rc}"
assert_eq "real git pull updates working tree" "v2" "$(cat "${TMP}/checkout/version.txt")"

# -----------------------------------------------------------------------------

if [[ "${failures}" -gt 0 ]]; then
  printf '\n%d test(s) failed\n' "${failures}"
  exit 1
fi
printf '\nall tests passed\n'

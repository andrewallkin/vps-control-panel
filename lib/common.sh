# shellcheck shell=bash
# Shared helpers for install.sh and update.sh (source from repo root).
append_missing_env_keys() {
  local env_file="$1"
  local example_file="$2"
  local example_line key
  while IFS= read -r example_line || [[ -n "${example_line}" ]]; do
    [[ "${example_line}" =~ ^[A-Z_]+= ]] || continue
    key="${example_line%%=*}"
    if ! grep -q "^${key}=" "${env_file}"; then
      printf '%s\n' "${example_line}" >> "${env_file}"
    fi
  done < <(grep -E '^[A-Z_]+=' "${example_file}")
}

repo_owner() {
  local repo_dir="$1"
  stat -c '%U' "${repo_dir}" 2>/dev/null || stat -f '%Su' "${repo_dir}" 2>/dev/null || true
}

user_home() {
  local user="$1"
  if command -v getent >/dev/null 2>&1; then
    getent passwd "${user}" | cut -d: -f6
  else
    awk -F: -v u="${user}" '$1 == u { print $6; exit }' /etc/passwd 2>/dev/null || true
  fi
}

git_pull_repo() {
  local repo_dir="$1"
  local owner owner_home current_uid
  current_uid="$(id -u)"
  owner="$(repo_owner "${repo_dir}")"
  if [[ "${current_uid}" == "0" \
      && -n "${owner}" && "${owner}" != "root" && "${owner}" != "UNKNOWN" ]] \
      && id -u "${owner}" >/dev/null 2>&1 \
      && command -v runuser >/dev/null 2>&1; then
    owner_home="$(user_home "${owner}")"
    if [[ -n "${owner_home}" ]]; then
      runuser -u "${owner}" -- env \
        HOME="${owner_home}" \
        USER="${owner}" \
        LOGNAME="${owner}" \
        GIT_TERMINAL_PROMPT=0 \
        git -c "safe.directory=${repo_dir}" -C "${repo_dir}" pull --ff-only
      return $?
    fi
    runuser -u "${owner}" -- env \
      GIT_TERMINAL_PROMPT=0 \
      git -c "safe.directory=${repo_dir}" -C "${repo_dir}" pull --ff-only
    return $?
  fi
  GIT_TERMINAL_PROMPT=0 \
    git -c "safe.directory=${repo_dir}" -C "${repo_dir}" pull --ff-only
}

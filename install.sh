#!/usr/bin/env bash
# Bootstraps a fresh Ubuntu 24.04 host for vps-control-panel. Safe to re-run.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
. "${REPO_DIR}/lib/common.sh"
# shellcheck source=lib/ssh.sh
. "${REPO_DIR}/lib/ssh.sh"
STACK_DIR=/srv/vpscp/stack
PANEL_DIR=/srv/vpscp/panel
AGENT_DIR=/opt/vpscp/agent
APPS_DIR=/srv/apps
STATE_DIR=/var/lib/vpscp
AGENT_SOCKET=/run/vpscp/agent.sock
SWAP_SIZE="${VPSCP_SWAP_SIZE:-4G}"
ASSUME_YES="${VPSCP_ASSUME_YES:-0}"

log() { printf '\n==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

require_root() {
  [[ $EUID -eq 0 ]] || die "run with sudo: sudo ./install.sh"
}

require_ubuntu() {
  # shellcheck source=/dev/null
  . /etc/os-release
  [[ "${ID}" == "ubuntu" ]] || die "Ubuntu is required (found ${ID})"
}

install_packages() {
  log "Installing packages"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y ca-certificates curl gnupg jq rsync openssl ufw nginx \
    certbot python3-certbot-dns-cloudflare postgresql-client

  if ! command -v docker >/dev/null 2>&1; then
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    # shellcheck source=/dev/null
    . /etc/os-release
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
      > /etc/apt/sources.list.d/docker.list
    apt-get update -y
    apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi

  if ! command -v uv >/dev/null 2>&1; then
    curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh
  fi
}

configure_docker() {
  log "Configuring Docker: localhost-only published ports, log rotation"
  local desired='{"ip":"127.0.0.1","log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"3"}}'
  local current='{}'
  mkdir -p /etc/docker
  if [[ -s /etc/docker/daemon.json ]]; then
    current="$(cat /etc/docker/daemon.json)"
    if ! jq -e . >/dev/null 2>&1 <<<"${current}"; then
      die "/etc/docker/daemon.json is not valid JSON; fix it before re-running install"
    fi
  fi
  local merged
  merged="$(jq -S -s '.[0] * .[1]' <(printf '%s' "${current}") <(printf '%s' "${desired}"))"
  if [[ "$(jq -S . <<<"${current}")" != "${merged}" ]]; then
    printf '%s\n' "${merged}" > /etc/docker/daemon.json
    systemctl restart docker
  fi
  systemctl enable --now docker
}

configure_firewall() {
  log "Configuring UFW: allow 22, 80, 443 only"
  ufw default deny incoming
  ufw default allow outgoing
  ufw allow 22/tcp comment 'ssh'
  ufw allow 80/tcp comment 'http'
  ufw allow 443/tcp comment 'https'
  ufw --force enable
}

harden_ssh() {
  log "SSH hardening"
  local conf=/etc/ssh/sshd_config.d/10-vpscp.conf
  if [[ -f "${conf}" ]]; then
    echo "already applied (${conf})"
    return
  fi
  local user="${SUDO_USER:-}"
  if [[ -z "${user}" || "${user}" == "root" ]]; then
    echo "skipped: run via sudo from a non-root user so their SSH key can be checked"
    return
  fi
  local keys fps
  keys="$(getent passwd "${user}" | cut -d: -f6)/.ssh/authorized_keys"
  if ! fps="$(ssh_authorized_keys_fingerprints "${keys}")"; then
    echo "skipped: ${keys} has no valid SSH public key; add one first (e.g. ssh-copy-id ${user}@<server-ip>)"
    return
  fi
  echo "After hardening, only these keys can log in as ${user}:"
  printf '%s\n' "${fps}" | sed 's/^/  /'
  echo "Continue only if one of them matches a private key on your machine"
  echo "(compare with: ssh-keygen -lf ~/.ssh/*.pub)"
  if [[ "${ASSUME_YES}" != "1" ]]; then
    if [[ ! -t 0 ]]; then
      echo "skipped: not interactive (set VPSCP_ASSUME_YES=1 to apply)"
      return
    fi
    local answer
    read -r -p "Disable root SSH login and password authentication? [y/N] " answer
    [[ "${answer}" =~ ^[Yy]$ ]] || { echo "skipped"; return; }
  fi
  printf 'PermitRootLogin no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\n' > "${conf}"
  sshd -t
  systemctl reload ssh
  echo "applied (${conf})"
  echo "Keep this session open and verify a new key-based login before disconnecting."
}

setup_swap() {
  log "Swap"
  if [[ -n "$(swapon --show --noheadings)" ]]; then
    echo "already present"
    return
  fi
  if [[ ! -f /swapfile ]]; then
    fallocate -l "${SWAP_SIZE}" /swapfile
  fi
  chmod 600 /swapfile
  if [[ "$(blkid -o value -s TYPE /swapfile 2>/dev/null)" != "swap" ]]; then
    if [[ "$(file -b /swapfile 2>/dev/null)" != *"swap file"* ]]; then
      mkswap /swapfile
    fi
  fi
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo "swap active (/swapfile)"
}

setup_directories() {
  log "Directories, group, Docker network"
  getent group vpscp >/dev/null || groupadd --system vpscp
  install -d -m 0755 "${APPS_DIR}" /srv/vpscp /opt/vpscp
  install -d -m 0700 "${STATE_DIR}" "${STATE_DIR}/backup" "${STATE_DIR}/dumps" "${STATE_DIR}/restore"
  docker network inspect postgres-net >/dev/null 2>&1 || docker network create postgres-net
}

install_agent() {
  log "Installing agent"
  rsync -a --delete --exclude '.venv' --exclude '__pycache__' --exclude '.pytest_cache' \
    --exclude '.ruff_cache' "${REPO_DIR}/agent/" "${AGENT_DIR}/"
  (cd "${AGENT_DIR}" && uv sync --frozen --no-dev)
  install -m 0644 "${AGENT_DIR}/systemd/vpscp-agent.service" /etc/systemd/system/vpscp-agent.service
  systemctl daemon-reload
  systemctl enable vpscp-agent
  systemctl restart vpscp-agent
}

refresh_vpscp_gid() {
  local gid env_file tmp
  gid="$(getent group vpscp | cut -d: -f3)"
  env_file="${STACK_DIR}/.env"
  tmp="$(mktemp "${env_file}.XXXXXX")"
  if grep -q '^VPSCP_GID=' "${env_file}"; then
    sed "s/^VPSCP_GID=.*/VPSCP_GID=${gid}/" "${env_file}" > "${tmp}"
  else
    cat "${env_file}" > "${tmp}"
    printf 'VPSCP_GID=%s\n' "${gid}" >> "${tmp}"
  fi
  chown root:root "${tmp}"
  chmod 600 "${tmp}"
  mv "${tmp}" "${env_file}"
}

wait_for_panel_api() {
  # The CLI runs DB migrations at startup and the server migrates in its
  # lifespan; give the server its first turn before exec-ing into the
  # container (run_migrations is file-locked, but this also avoids
  # exec-ing into a half-started container).
  local attempt
  for attempt in $(seq 1 60); do
    if curl -fsS http://127.0.0.1:8080/api/health >/dev/null 2>&1; then
      return 0
    fi
    [[ "${attempt}" == 60 ]] && die "panel API did not become healthy; see: docker compose -f ${STACK_DIR}/docker-compose.yml logs panel"
    sleep 1
  done
}

bootstrap_panel_admin() {
  wait_for_panel_api
  if (cd "${STACK_DIR}" && docker compose exec -T panel python -m vpscp_panel.cli has-admin); then
    return
  fi
  if [[ -n "${VPSCP_ADMIN_USER:-}" && -n "${VPSCP_ADMIN_PASSWORD:-}" ]]; then
    (cd "${STACK_DIR}" && docker compose exec -T panel env VPSCP_ADMIN_PASSWORD="${VPSCP_ADMIN_PASSWORD}" \
      python -m vpscp_panel.cli create-admin --username "${VPSCP_ADMIN_USER}")
  elif [[ -t 0 ]]; then
    local username
    read -r -p "Panel admin username: " username
    (cd "${STACK_DIR}" && docker compose exec panel python -m vpscp_panel.cli create-admin --username "${username}")
  else
    echo "No panel admin was created; re-run install with a TTY or set VPSCP_ADMIN_USER and VPSCP_ADMIN_PASSWORD." >&2
  fi
}

setup_stack() {
  log "Starting central Postgres, backup, and panel stack"
  install -d -m 0750 "${STACK_DIR}"
  rsync -a --delete --exclude '.env' --exclude 'panel.env' "${REPO_DIR}/stack/" "${STACK_DIR}/"
  if [[ ! -f "${STACK_DIR}/.env" ]]; then
    local password
    password="$(openssl rand -base64 48 | tr -d '/+=\n' | cut -c1-40)"
    (umask 077 && sed "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${password}|" "${STACK_DIR}/.env.example" > "${STACK_DIR}/.env")
    echo "generated ${STACK_DIR}/.env"
  fi
  append_missing_env_keys "${STACK_DIR}/.env" "${STACK_DIR}/.env.example"
  refresh_vpscp_gid
  chown root:root "${STACK_DIR}/.env"
  chmod 600 "${STACK_DIR}/.env"
  if [[ ! -f "${STACK_DIR}/panel.env" ]]; then
    local panel_env_file tmp secret
    panel_env_file="${STACK_DIR}/panel.env"
    secret="$(openssl rand -hex 32)"
    tmp="$(mktemp "${panel_env_file}.XXXXXX")"
    printf 'PANEL_SECRET_KEY=%s\n' "${secret}" > "${tmp}"
    chown root:root "${tmp}"
    chmod 600 "${tmp}"
    mv "${tmp}" "${panel_env_file}"
    echo "generated ${STACK_DIR}/panel.env"
  fi
  chown root:root "${STACK_DIR}/panel.env"
  chmod 600 "${STACK_DIR}/panel.env"
  install -d -m 0755 "${PANEL_DIR}"
  rsync -a --delete \
    --exclude 'node_modules' --exclude 'dist' --exclude '.venv' --exclude '__pycache__' \
    "${REPO_DIR}/panel/" "${PANEL_DIR}/"
  (cd "${STACK_DIR}" && docker compose up -d --build)
  bootstrap_panel_admin
}

agent_curl() {
  curl -fsS --unix-socket "${AGENT_SOCKET}" "$@"
}

install_certbot_deploy_hook() {
  local hook=/etc/letsencrypt/renewal-hooks/deploy/vpscp-reload-nginx.sh
  local desired='#!/bin/sh
systemctl reload nginx
'
  if [[ -f "${hook}" && "$(stat -c '%a' "${hook}")" == "755" && "$(cat "${hook}")" == "${desired}" ]]; then
    return
  fi
  install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
  printf '%s' "${desired}" > "${hook}"
  chmod 755 "${hook}"
}

bootstrap_public_ip_and_nginx() {
  log "Server public IP and nginx base config"
  local settings_json public_ipv4 trace
  settings_json="$(agent_curl http://agent/v1/server/settings)"
  public_ipv4="$(jq -r '.public_ipv4 // empty' <<<"${settings_json}")"
  if [[ -z "${public_ipv4}" ]]; then
    trace="$(curl -4 -fsS https://1.1.1.1/cdn-cgi/trace)" || die "failed to detect public IPv4 (Cloudflare trace request failed)"
    public_ipv4="$(grep '^ip=' <<<"${trace}" | cut -d= -f2- | head -n1)"
    [[ -n "${public_ipv4}" ]] || die "failed to detect public IPv4 (no ip= line in Cloudflare trace)"
    agent_curl -X PUT -H 'Content-Type: application/json' \
      -d "$(jq -nc --arg ip "${public_ipv4}" '{public_ipv4: $ip}')" \
      http://agent/v1/server/settings \
      || die "failed to store detected public IPv4 in agent settings"
  fi
  agent_curl -X POST http://agent/v1/nginx/refresh-cloudflare-ips \
    || die "agent nginx refresh-cloudflare-ips failed"
  agent_curl -X POST http://agent/v1/nginx/ensure-base \
    || die "agent nginx ensure-base failed"
  install_certbot_deploy_hook
}

verify() {
  log "Verifying"
  local attempt
  for attempt in $(seq 1 30); do
    if curl -fsS --unix-socket "${AGENT_SOCKET}" http://agent/v1/health; then
      echo
      break
    fi
    [[ "${attempt}" == 30 ]] && die "agent did not become healthy; see: journalctl -u vpscp-agent"
    sleep 1
  done
  bootstrap_public_ip_and_nginx
  (cd "${STACK_DIR}" && docker compose ps)
}

main() {
  require_root
  require_ubuntu
  install_packages
  configure_docker
  configure_firewall
  harden_ssh
  setup_swap
  setup_directories
  install_agent
  setup_stack
  verify
  log "Done"
  echo "Agent socket: ${AGENT_SOCKET}"
  local panel_user server_ip keys
  panel_user="${SUDO_USER:-${USER:-root}}"
  server_ip="$(agent_curl http://agent/v1/server/settings 2>/dev/null | jq -r '.public_ipv4 // empty' 2>/dev/null || true)"
  if [[ -z "${server_ip}" ]]; then
    server_ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  fi
  if [[ -z "${server_ip}" ]]; then
    server_ip="<server-ip>"
  fi
  keys="$(getent passwd "${panel_user}" | cut -d: -f6)/.ssh/authorized_keys"
  ssh_tunnel_hints "${panel_user}" "${server_ip}" "${keys}"
  echo "then open http://localhost:8080"
  if [[ -f /etc/ssh/sshd_config.d/10-vpscp.conf ]]; then
    echo "SSH hardening is applied; to revert: sudo rm -f /etc/ssh/sshd_config.d/10-vpscp.conf && sudo systemctl reload ssh"
  fi
}

main "$@"

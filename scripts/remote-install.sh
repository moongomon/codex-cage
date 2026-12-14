#!/usr/bin/env bash
# Run manually from a checkout. Copy only the application, never home data.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# != 1 || ! $1 =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]]; then
  echo 'Usage: ./cage remote-install SSH_ALIAS' >&2
  exit 2
fi
{ git ls-files -z -- webui/; printf '%s\0' webui/remote-hosts.js webui/thread-projects.js; } | python3 -c '
import os,sys
for path in sorted(set(sys.stdin.buffer.read().split(b"\0"))):
    if not path: continue
    name=os.fsdecode(path)[6:]
    if ("/" not in name and (name.endswith((".js",".ts")) or name in ("package.json","bun.lock"))) or name.startswith("public/"):
        sys.stdout.buffer.write(path+b"\0")
' | tar --null -czf - scripts/network-retry.sh --files-from=- | ssh -T -o StrictHostKeyChecking=yes "$1" '
  set -eu
  umask 077
  export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"
  command -v bun >/dev/null && command -v codex >/dev/null && command -v git >/dev/null && command -v node >/dev/null || {
    echo "Install Bun, Node.js, Codex CLI and Git on the remote machine first." >&2; exit 1;
  }
  base="$HOME/.local/share/codex-cage"
  mkdir -p "$base"
  dir=$(mktemp -d "$base/release.XXXXXXXX")
  tar -xzf - -C "$dir"
  cd "$dir/webui"
  "$dir/scripts/network-retry.sh" bun install --production --frozen-lockfile --backend copy
  if ! node -e "require(\"node-pty\")" 2>/dev/null; then
    if [ -r /usr/include/node/node.h ]; then export npm_config_nodedir=/usr; fi
    (cd node_modules/node-pty && "$dir/scripts/network-retry.sh" bun run install)
    node -e "require(\"node-pty\")"
  fi
  bun run check
  ln -s "$dir/webui" "$dir/ready"
  mv -Tf "$dir/ready" "$base/current"
  echo "Remote worker installed. Sign in with codex login on this host before use."
'

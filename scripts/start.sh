#!/bin/sh
set -eu
for path in /home/dev /workspace /run/codex; do
  if [ ! -w "$path" ]; then
    sudo install -d -o dev -g dev "$path"
  fi
done
if [ "${CAGE_SHARED_HOME:-false}" = true ]; then
  for path in "$HOME/.codex" "$HOME/.config/mihomo"; do
    if [ ! -w "$path" ]; then
      sudo install -d -m 700 -o dev -g dev "$path"
    fi
  done
fi
mkdir -p "$HOME/.codex" "$HOME/proxy"
exec supervisord -n -c /etc/supervisor/supervisord.conf

#!/bin/sh
set -eu
for path in /home/dev /workspace /run/codex; do
  if [ ! -w "$path" ]; then
    sudo install -d -o dev -g dev "$path"
  fi
done
mkdir -p "$HOME/.codex" "$HOME/proxy"
exec supervisord -n -c /etc/supervisor/supervisord.conf

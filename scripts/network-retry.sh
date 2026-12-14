#!/usr/bin/env bash
# Run only repeatable dependency operations. Keep proxy settings local to each attempt.
set -euo pipefail
proxy=${CAGE_PROXY:-${https_proxy:-${HTTPS_PROXY:-${http_proxy:-${HTTP_PROXY:-${all_proxy:-${ALL_PROXY:-}}}}}}}
routes=(direct)
[[ -z $proxy ]] || routes=(proxy direct)
if [[ $1 == download ]]; then
  dest=$2 sum=$3 url=$4
  valid() { [[ -f $1 ]] && printf '%s  %s\n' "$sum" "$1" | sha256sum -c --quiet -; }
  if valid "$dest"; then exit 0; fi
  tmp=$(mktemp "$dest.part.XXXXXXXX")
  trap 'rm -f -- "$tmp"' EXIT
fi
attempt() (
  unset CAGE_PROXY http_proxy HTTP_PROXY https_proxy HTTPS_PROXY all_proxy ALL_PROXY npm_config_proxy npm_config_https_proxy NPM_CONFIG_PROXY NPM_CONFIG_HTTPS_PROXY
  if [[ $route == proxy ]]; then
    export https_proxy="$proxy" HTTPS_PROXY="$proxy" http_proxy="$proxy" HTTP_PROXY="$proxy" no_proxy= NO_PROXY=
  else
    export no_proxy='*' NO_PROXY='*'
  fi
  case $1 in
    download)
      curl -q -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 12 --max-time 180 \
        --speed-limit 1024 --speed-time 25 -o "$tmp" "$url" && valid "$tmp" && mv -f -- "$tmp" "$dest" ;;
    git)
      shift
      git -c "http.proxy=${https_proxy:-}" -c http.lowSpeedLimit=1024 -c http.lowSpeedTime=25 "$@" ;;
    *) timeout -k 5 180 "$@" ;;
  esac
)
for round in 1 2 3; do
  for route in "${routes[@]}"; do
    printf '%s via %s (%s/3)\n' "$1" "$route" "$round" >&2
    if attempt "$@"; then exit 0; fi
  done
  if ((round < 3)); then sleep "$((round*2))"; fi
done
exit 1

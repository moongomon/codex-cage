#!/usr/bin/env bash
# 拉取构建需要的 Codex 官方 release 二进制到 vendor/。
# 这些 tarball 不进仓库（三个文件合计 170MB 左右），构建时只读挂载它们，所以重建前先跑一次。
set -euo pipefail

VERSION="${1:-0.177.3}"
BASE="https://github.com/openai/codex/releases/download/rust-v${VERSION}"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/vendor"
mkdir -p "$DIR"
export CAGE_DOWNLOAD_CACHE=${CAGE_DOWNLOAD_CACHE:-"$DIR/.sha256"}

# 名字 → sha256（升级版本时三处一起换，并同步改 Dockerfile 里的 CODEX_VERSION）
declare -A SUMS=(
  ["codex-${VERSION}-x86_64-unknown-linux-musl.tar.gz"]="bd983f2a0525cef736287e86eccc741b51867252eea891ecc2967ad6c83e191a"
  ["codex-code-mode-host-x86_64-unknown-linux-musl.tar.gz"]="f3a06d6cbb093796a7bb05e4fd5bf49830f4f4f7c1ad1370bf3d6a19132512ce"
  ["codex-exec-server-x86_64-unknown-linux-musl.tar.gz"]="ef04bf17cbccc9b9f24e1d1df7d431f9e29d3872acc779ad009cd5d209cbce88"
)

for name in "${!SUMS[@]}"; do
  target="$DIR/$name"
  url="$BASE/$name"
  if [[ "$name" == codex-${VERSION}-* ]]; then
    url="$BASE/codex-x86_64-unknown-linux-musl.tar.gz"
  fi
  "$DIR/../scripts/network-retry.sh" download "$target" "${SUMS[$name]}" "$url"
  echo "校验通过 $name"
done

#!/bin/sh
# Provision optional local models explicitly. Runtime never downloads weights.
set -eu
dir=${1:?Specify the model directory}
mkdir -p "$dir"
cd "$dir"
get() {
  if printf '%s  %s\n' "$1" "$2" | sha256sum -c --status 2>/dev/null; then return; fi
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 2 --connect-timeout 12 --max-time 300 -o "$2.part" "https://huggingface.co/$3"
  printf '%s  %s\n' "$1" "$2.part" | sha256sum -c -
  mv "$2.part" "$2"
}
guard=QuantumNous/astrlink-guard/resolve/7216b6a3b897ef903d4b1ba367ae6fb95b0fa5e4/int8
det=PaddlePaddle/PP-OCRv6_small_det_onnx/resolve/28fe5895c24fd108c19eb3e8479f4ab385fbfc62
rec=PaddlePaddle/PP-OCRv6_small_rec_onnx/resolve/b8f84f0b80c529de40b4fbb3544b84fa7233a513
get 0a070d3113615e33ba3b84d6bd486f663a377c04c4b056e7381732179f51832a model_int8.onnx "$guard/model_int8.onnx"
get 0ba34216ceead01e0ae2dfd8e46d52b67e7aee80b04f722d9b758613a91c0067 model_int8.onnx_data "$guard/model_int8.onnx_data"
get 0cf3b235ef125658015a6c8026a5fe6f28088bf825101a990ec18a10200feef4 tokenizer.json "$guard/tokenizer.json"
get d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e det.onnx "$det/inference.onnx"
get 5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634 rec.onnx "$rec/inference.onnx"
get ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1 rec.yml "$rec/inference.yml"

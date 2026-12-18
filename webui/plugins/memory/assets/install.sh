#!/bin/sh
set -eu
dir=/opt/cage-memory
mkdir -p "$dir"
cp "$1"/memory-encoder.py "$1"/memory-requirements.txt "$dir/"
model=https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78
cage-retry /usr/bin/python3 -m pip install --no-cache-dir --no-deps --only-binary=:all: --require-hashes --target "$dir/lib" -r "$dir/memory-requirements.txt"
cage-retry download "$dir/model_quantized.onnx" f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193 "$model/onnx/model_quantized.onnx"
cage-retry download "$dir/tokenizer.json" 0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39 "$model/tokenizer.json"
chmod 644 "$dir/model_quantized.onnx" "$dir/tokenizer.json"

#!/bin/sh
set -eu
echo '["local inference"]' | /usr/bin/python3 -IS /opt/cage-memory/memory-encoder.py /opt/cage-memory >/dev/null

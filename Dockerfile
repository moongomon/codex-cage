FROM golang:1.27.5 AS redact-engine
WORKDIR /engine
COPY webui/plugins/redact/engine/go.mod webui/plugins/redact/engine/go.sum ./
RUN go mod download
COPY webui/plugins/redact/engine/ ./
RUN --network=none CGO_ENABLED=0 go build -mod=readonly -trimpath -o /cage-redact .

FROM ghcr.io/okxlin/codex-claude-workstation:latest AS workstation
USER root

# Only the assets subtree is an input to install/verify. Keep plugin names and
# allow an empty plugins directory, including on older BuildKit frontends.
FROM workstation AS plugin-inputs
RUN --network=none --mount=type=bind,source=webui/plugins,target=/tmp/plugins,ro \
    set -eu; mkdir /tmp/plugin-assets; cd /tmp/plugins; \
    for dir in */assets; do \
      if [ -d "$dir" ]; then cp -a --parents "$dir" /tmp/plugin-assets/; fi; \
    done

FROM workstation AS codex-bin
ARG CODEX_VERSION=0.177.3
RUN --network=none \
    --mount=type=bind,source=vendor/codex-${CODEX_VERSION}-x86_64-unknown-linux-musl.tar.gz,target=/tmp/codex.tar.gz,ro \
    --mount=type=bind,source=vendor/codex-code-mode-host-x86_64-unknown-linux-musl.tar.gz,target=/tmp/codex-code-mode-host.tar.gz,ro \
    --mount=type=bind,source=vendor/codex-exec-server-x86_64-unknown-linux-musl.tar.gz,target=/tmp/codex-exec-server.tar.gz,ro \
    set -eu; mkdir /tmp/bin; cd /tmp/bin; pids=""; \
    for name in codex codex-code-mode-host codex-exec-server; do \
      tar -xzf "/tmp/$name.tar.gz" --no-same-owner "$name-x86_64-unknown-linux-musl" & pids="$pids $!"; \
    done; \
    for pid in $pids; do wait "$pid"; done; \
    for name in codex codex-code-mode-host codex-exec-server; do \
      mv "$name-x86_64-unknown-linux-musl" "$name"; chmod 755 "$name"; \
    done; \
    ./codex --version | grep -Fq "${CODEX_VERSION}"

FROM workstation AS base
RUN set -eux; \
    locale-gen en_US.UTF-8; \
    sed -i 's/locale: zh-cn/locale: en/' /usr/local/bin/entrypoint.sh; \
    grep -q 'locale: en' /usr/local/bin/entrypoint.sh
COPY --chmod=755 scripts/network-retry.sh /usr/local/bin/cage-retry
RUN --mount=type=cache,id=cage-npm,target=/root/.npm,sharing=locked \
    cage-retry npm install -g node-gyp@13.2.0 --cache /root/.npm --prefix /usr/local --prefer-offline --no-audit --no-fund
RUN mkdir -p /app /var/lib/cage-masking && chown 1001:1001 /app /var/lib/cage-masking
WORKDIR /app

FROM base AS dependencies
USER dev
COPY --chown=1001:1001 webui/package.json webui/bun.lock ./
RUN --mount=type=cache,target=/home/dev/.bun/install/cache,uid=1001,gid=1001 \
    --mount=type=cache,target=/home/dev/.cache/node-gyp,uid=1001,gid=1001,sharing=locked \
    npm_config_disturl=https://npmmirror.com/mirrors/node cage-retry bun install --frozen-lockfile \
 && (cd node_modules/node-pty && npm_config_disturl=https://npmmirror.com/mirrors/node cage-retry bun run install) \
 && test -f node_modules/node-pty/build/Release/pty.node

FROM base AS runtime
ENV LANG=en_US.UTF-8 \
    LC_ALL=en_US.UTF-8

# Headless screenshots must also work with an empty HOME. Ubuntu Noble, fonts-noto-cjk.
COPY fonts/64-cage-cjk.conf /etc/fonts/conf.d/64-cage-cjk.conf
RUN --mount=type=cache,id=cage-fonts,target=/var/cache/cage-downloads,sharing=locked \
    set -eu; \
    CAGE_DOWNLOAD_CACHE=/var/cache/cage-downloads cage-retry download /tmp/noto-cjk.deb 7d64b985f6fe128c99eae5610d5c047338e572bdcfb2bb09736be01b824a7f6c https://archive.ubuntu.com/ubuntu/pool/main/f/fonts-noto-cjk/fonts-noto-cjk_20230817+repack1-3_all.deb; \
    dpkg -i /tmp/noto-cjk.deb; \
    rm /tmp/noto-cjk.deb; \
    fc-cache -f; \
    fc-match -f '%{family}' 'sans-serif:lang=zh-cn:charset=4e2d' | grep -Fq 'Noto Sans CJK SC'

# Trusted build-time assets. No workstation or home directory is mounted.
RUN --mount=type=cache,id=cage-plugin-downloads,target=/var/cache/cage-downloads,sharing=locked \
    --mount=type=cache,id=cage-pip,target=/var/cache/cage-pip,sharing=locked \
    --mount=type=bind,from=plugin-inputs,source=/tmp/plugin-assets,target=/tmp/cage-plugins,ro \
    set -eu; export CAGE_DOWNLOAD_CACHE=/var/cache/cage-downloads PIP_CACHE_DIR=/var/cache/cage-pip; \
    for dir in /tmp/cage-plugins/*/assets; do \
    if [ -f "$dir/install.sh" ]; then sh "$dir/install.sh" "$dir"; fi; \
    done
RUN --network=none --mount=type=bind,from=plugin-inputs,source=/tmp/plugin-assets,target=/tmp/cage-plugins,ro \
    set -eu; for dir in /tmp/cage-plugins/*/assets; do \
    if [ -f "$dir/verify.sh" ]; then sh "$dir/verify.sh" "$dir"; fi; \
    done

RUN rm -f /usr/bin/code-server /usr/local/bin/code-server && \
    for dir in /usr/lib/code-server /opt/code-server; do \
      if [ -d "$dir" ]; then find "$dir" ! -type d -delete || exit 1; fi; \
    done
COPY --from=redact-engine /cage-redact /usr/local/bin/
COPY --from=codex-bin /tmp/bin/ /usr/local/bin/
COPY --from=dependencies --chown=1001:1001 /app/node_modules/ /app/node_modules/
COPY scripts/recovery.py /usr/local/lib/
COPY scripts/recovery.supervisord.conf /etc/supervisor/conf.d/cage-recovery.conf
COPY scripts/shared_home.py scripts/storage_guidance.py scripts/storage-guidance.md /usr/local/lib/
COPY --chmod=755 scripts/start.sh /usr/local/bin/entrypoint.sh
COPY proxy/codex-webui.supervisord.conf /etc/supervisor/conf.d/codex-webui.conf
COPY proxy/paseo.supervisord.conf /etc/supervisor/conf.d/paseo.conf
USER dev
# Preflight mounts /app/tests separately. Its contract tests import these public examples.
COPY docs/cage-plugins/v1/ /docs/cage-plugins/v1/
COPY --chown=1001:1001 webui/ ./
CMD ["/usr/local/bin/entrypoint.sh"]

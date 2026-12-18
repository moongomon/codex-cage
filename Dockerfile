FROM ghcr.io/okxlin/codex-claude-workstation:latest

USER root
RUN set -eux; \
    locale-gen en_US.UTF-8; \
    sed -i 's/locale: zh-cn/locale: en/' /usr/local/bin/entrypoint.sh; \
    grep -q 'locale: en' /usr/local/bin/entrypoint.sh

COPY --chmod=755 scripts/network-retry.sh /usr/local/bin/cage-retry
RUN cage-retry npm install -g node-gyp --prefix /usr/local

# Trusted build-time assets. No workstation or home directory is mounted.
RUN --mount=type=bind,source=webui/plugins,target=/tmp/cage-plugins,ro \
    set -eu; for dir in /tmp/cage-plugins/*/assets; do \
    if [ -f "$dir/install.sh" ]; then sh "$dir/install.sh" "$dir"; fi; \
    done
RUN --network=none --mount=type=bind,source=webui/plugins,target=/tmp/cage-plugins,ro \
    set -eu; for dir in /tmp/cage-plugins/*/assets; do \
    if [ -f "$dir/verify.sh" ]; then sh "$dir/verify.sh" "$dir"; fi; \
    done

ARG CODEX_VERSION=0.177.3
COPY vendor/codex-${CODEX_VERSION}-x86_64-unknown-linux-musl.tar.gz /tmp/codex-release.tar.gz
COPY vendor/codex-code-mode-host-x86_64-unknown-linux-musl.tar.gz /tmp/codex-code-mode-host.tar.gz
COPY vendor/codex-exec-server-x86_64-unknown-linux-musl.tar.gz /tmp/codex-exec-server.tar.gz
RUN set -eux; \
    tar -xzf /tmp/codex-release.tar.gz -C /usr/local/bin --no-same-owner; \
    mv /usr/local/bin/codex-x86_64-unknown-linux-musl /usr/local/bin/codex; \
    tar -xzf /tmp/codex-code-mode-host.tar.gz -C /usr/local/bin --no-same-owner; \
    mv /usr/local/bin/codex-code-mode-host-x86_64-unknown-linux-musl /usr/local/bin/codex-code-mode-host; \
    tar -xzf /tmp/codex-exec-server.tar.gz -C /usr/local/bin --no-same-owner; \
    mv /usr/local/bin/codex-exec-server-x86_64-unknown-linux-musl /usr/local/bin/codex-exec-server; \
    chmod 755 /usr/local/bin/codex /usr/local/bin/codex-code-mode-host /usr/local/bin/codex-exec-server; \
    rm -f /tmp/codex-release.tar.gz /tmp/codex-code-mode-host.tar.gz /tmp/codex-exec-server.tar.gz; \
    /usr/local/bin/codex --version | grep -Fq "${CODEX_VERSION}"; \
    test -x /usr/local/bin/codex-code-mode-host; \
    test -x /usr/local/bin/codex-exec-server

RUN mkdir -p /app && chown 1001:1001 /app
WORKDIR /app
USER dev

COPY --chown=1001:1001 webui/package.json webui/bun.lock ./
RUN --mount=type=cache,target=/home/dev/.bun/install/cache,uid=1001,gid=1001 \
    --mount=type=cache,target=/home/dev/.cache/node-gyp,uid=1001,gid=1001,sharing=locked \
    npm_config_disturl=https://npmmirror.com/mirrors/node cage-retry bun install --frozen-lockfile \
 && (cd node_modules/node-pty && npm_config_disturl=https://npmmirror.com/mirrors/node cage-retry bun run install) \
 && test -f node_modules/node-pty/build/Release/pty.node

USER dev
ENV LANG=en_US.UTF-8 \
    LC_ALL=en_US.UTF-8

USER root
# Headless screenshots must also work with an empty HOME. Ubuntu Noble, fonts-noto-cjk.
COPY fonts/64-cage-cjk.conf /etc/fonts/conf.d/64-cage-cjk.conf
RUN set -eu; \
    cage-retry download /tmp/noto-cjk.deb 7d64b985f6fe128c99eae5610d5c047338e572bdcfb2bb09736be01b824a7f6c https://archive.ubuntu.com/ubuntu/pool/main/f/fonts-noto-cjk/fonts-noto-cjk_20230817+repack1-3_all.deb; \
    dpkg -i /tmp/noto-cjk.deb; \
    rm /tmp/noto-cjk.deb; \
    fc-cache -f; \
    fc-match -f '%{family}' 'sans-serif:lang=zh-cn:charset=4e2d' | grep -Fq 'Noto Sans CJK SC'

RUN rm -f /usr/bin/code-server /usr/local/bin/code-server && \
    for dir in /usr/lib/code-server /opt/code-server; do \
      if [ -d "$dir" ]; then find "$dir" ! -type d -delete || exit 1; fi; \
    done
COPY scripts/storage_guidance.py scripts/storage-guidance.md /usr/local/lib/
COPY --chmod=755 scripts/start.sh /usr/local/bin/entrypoint.sh
COPY proxy/codex-webui.supervisord.conf /etc/supervisor/conf.d/codex-webui.conf
COPY proxy/paseo.supervisord.conf /etc/supervisor/conf.d/paseo.conf
USER dev
# Preflight mounts /app/tests separately. Its contract tests import these public examples.
COPY docs/cage-plugins/v1/ /docs/cage-plugins/v1/
COPY --chown=1001:1001 webui/ ./
CMD ["/usr/local/bin/entrypoint.sh"]

# Optional host updater

This is a template for an operator-managed, two-container deployment on a dedicated Linux host. The default named-volume installation uses `./cage update` instead. Nothing in this directory is installed automatically.

Keep the installed Python script outside the checkout. Configure `DEPLOY_ROOT`, `DEPLOY_SOURCE`, `DEPLOY_USER` and `DEPLOY_HOST` in the service environment. The hostname must match the short host name and the source must match the exact origin URL. Provide a host-owned executable named `askpass` alongside the installed script to retrieve a read-only Git credential. Keep credentials out of the checkout.

This template expects fixed container names matching the service names, existing bind mounts, an initialized vendor cache, a clean main branch and a writable state directory under /var/lib. Set the same CAGE_IMAGE in the service and Compose environments. Configure DEPLOY_WEB_URL and DEPLOY_BROWSER_URL if using different ports. Use an ignored local Compose override for private settings. Only allow trusted maintainers to change the deployed branch.

Run with `--check` before enabling a host timer for `--sync`. The updater checks out runtime changes only after an isolated build, unit tests and a startup probe. The previous image and revision are retained for `--rollback`. A file named `paused` in the state directory suspends normal sync. Recovery of an interrupted switch takes precedence over that flag.

## Check temporary files before a deployment

Install `delivery_check.py` alongside the host copies of `deploy.py` and `continuation.py`. Update all three together. Run `--check` before a planned deployment so you can copy work to a persistent mount such as `/home/dev/Tasks/` or `/workspace`. The updater checks again before replacement, including rollback and recovery.

The check looks for regular files under `/mnt/data` and common document, media or archive formats modified in the past seven days under `/tmp` or `/var/tmp`. It skips symbolic links and separately mounted storage other than tmpfs. It checks metadata only, logs no filenames or contents, and neither copies files nor verifies backups. A warning or a failed check does not block deployment. The host allows five seconds for each check.

### 部署前检查临时文件

将 `delivery_check.py` 与宿主机上的 `deploy.py`、`continuation.py` 放在同一目录，三个文件一起更新。计划部署前先运行 `--check`，留出时间把重要文件复制到 `/home/dev/Tasks/` 或 `/workspace` 等持久挂载目录。实际替换容器前会再次检查，回滚和故障恢复也会检查。

检查范围包括 `/mnt/data` 下的普通文件，以及 `/tmp` 和 `/var/tmp` 下最近七天修改过的常见文档、媒体和压缩包。检查跳过符号链接和单独挂载的存储目录，仍检查临时文件系统 tmpfs。只读取元数据，不记录文件名或内容，不复制文件，也不核实备份。宿主机每次检查限时五秒，警告或检查失败均不阻止部署。

## Continue work across a deployment

Install `continuation.py` beside the host copy of `deploy.py`. The helper uses Docker exec to call the WebUI inside the workstation. It does not require a connected browser.

After the candidate passes preflight, the updater checks active, persisted WebUI conversations. Pending approvals, unanswered requests, queued messages and running scheduled tasks defer the switch. The updater interrupts each eligible turn by ID and records its thread, working directory and execution settings in the host state directory. It keeps no copy of the conversation.

After a healthy switch or automatic rollback, the updater checks that the exact interrupted turn is still the latest in an idle thread. It starts a new turn there with a visible continuation message. Running shell processes do not survive container replacement. The continuation asks Codex to verify existing results before taking further action.

The updater retries read failures for up to 30 minutes. If delivery of the continuation itself is uncertain, it logs the turn ID and does not resend it. Manual restarts and previously stopped conversations do not create recovery records.

## Network retries

Set `DEPLOY_PROXY` for host Git fetches and release downloads. Set `DEPLOY_BUILD_PROXY` to an HTTP proxy reachable from the build container, for example `http://host.docker.internal:7890` on a host that already allows the Docker bridge to use that port. Container loopback points to the container itself. Use an endpoint without embedded credentials. The updater supplies Docker's predefined proxy build arguments and the host gateway alias.

The updater tries the proxy and then a direct connection for up to three rounds. Without a proxy it tries direct three times. Git authentication, certificate and local repository errors stop the fetch. Release archives and fonts must match their pinned SHA-256 hashes. Direct fallback requires an environment that permits direct egress. Base image pulls use the Docker daemon's registry configuration.

For manual installations the host scripts use `CAGE_PROXY` or standard proxy environment variables. Docker builds use their own proxy build arguments or Docker client proxy settings. The remote installation script uses the remote shell's settings.

## Reusing preflight results

`--check` and normal sync share a single host-owned `candidate.json` in the state directory. The updater checks the commit, updater code, local base, Docker engine, pending tag, immutable image ID and image label. It records build completion separately from unit success. A failed test is retried. A missing image or invalid receipt forces a rebuild. Remove the receipt while the updater is idle to force a new preflight. Keep the state directory private. Only use this template with a single external base followed by local build stages.

For public GitHub mirrors, set `DEPLOY_CHECKS_REPO=owner/repository` in the service environment. The updater waits for a successful push run of `checks.yml` on `main` for the target SHA before advancing the checkout or replacing services. An unavailable API defers the update. Leave the variable unset for installations without a public mirror. The updater uses no GitHub credentials.

The deployment lock serializes writers. Checksummed vendor objects live under `vendor/.sha256/`. The updater evicts the oldest inactive hash objects above 1 GiB. Named archives and the rollback image are retained. The object cache can be cleared while idle. Docker manages eviction of its build caches. Keep the previous release image until the next successful cutover.

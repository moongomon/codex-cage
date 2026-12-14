# Optional host updater

This is a template for an operator-managed, two-container deployment on a dedicated Linux host. The default named-volume installation uses `./cage update` instead. Nothing in this directory is installed automatically.

Keep the installed Python script outside the checkout. Configure `DEPLOY_ROOT`, `DEPLOY_SOURCE`, `DEPLOY_USER` and `DEPLOY_HOST` in the service environment. The hostname must match the short host name and the source must match the exact origin URL. Provide a host-owned executable named `askpass` alongside the installed script to retrieve a read-only Git credential. Keep credentials out of the checkout.

This template expects fixed container names matching the service names, existing bind mounts, an initialized vendor cache, a clean main branch and a writable state directory under /var/lib. Set the same CAGE_IMAGE in the service and Compose environments. Configure DEPLOY_WEB_URL and DEPLOY_BROWSER_URL if using different ports. Use an ignored local Compose override for private settings. Only allow trusted maintainers to change the deployed branch.

Run with `--check` before enabling a host timer for `--sync`. The updater checks out runtime changes only after an isolated build, unit tests and a startup probe. The previous image and revision are retained for `--rollback`. A file named `paused` in the state directory suspends normal sync. Recovery of an interrupted switch takes precedence over that flag.

## Continue work across a deployment

Install `continuation.py` beside the host copy of `deploy.py`. The helper uses Docker exec to call the WebUI inside the workstation. It does not require a connected browser.

After the candidate passes preflight, the updater checks active, persisted WebUI conversations. Pending approvals, unanswered requests, queued messages and running scheduled tasks defer the switch. The updater interrupts each eligible turn by ID and records its thread, working directory and execution settings in the host state directory. It keeps no copy of the conversation.

After a healthy switch or automatic rollback, the updater checks that the exact interrupted turn is still the latest in an idle thread. It starts a new turn there with a visible continuation message. Running shell processes do not survive container replacement. The continuation asks Codex to verify existing results before taking further action.

The updater retries read failures for up to 30 minutes. If delivery of the continuation itself is uncertain, it logs the turn ID and does not resend it. Manual restarts and previously stopped conversations do not create recovery records.

## Network retries

Set `DEPLOY_PROXY` for host Git fetches and release downloads. Set `DEPLOY_BUILD_PROXY` to an HTTP proxy reachable from the build container, for example `http://host.docker.internal:7890` on a host that already allows the Docker bridge to use that port. Container loopback points to the container itself. Use an endpoint without embedded credentials. The updater supplies Docker's predefined proxy build arguments and the host gateway alias.

The updater tries the proxy and then a direct connection for up to three rounds. Without a proxy it tries direct three times. Git authentication, certificate and local repository errors stop the fetch. Release archives and fonts must match their pinned SHA-256 hashes. Direct fallback requires an environment that permits direct egress. Base image pulls use the Docker daemon's registry configuration.

For manual installations the host scripts use `CAGE_PROXY` or standard proxy environment variables. Docker builds use their own proxy build arguments or Docker client proxy settings. The remote installation script uses the remote shell's settings.

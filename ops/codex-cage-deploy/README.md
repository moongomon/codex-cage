# Optional host updater

This is a template for an operator-managed, two-container deployment on a dedicated Linux host. The default named-volume installation uses `./cage update` instead. Nothing in this directory is installed automatically.

Keep the installed Python script outside the checkout. Configure `DEPLOY_ROOT`, `DEPLOY_SOURCE`, `DEPLOY_USER` and `DEPLOY_HOST` in the service environment. The hostname must match the short host name and the source must match the exact origin URL. Provide a host-owned executable named `askpass` alongside the installed script to retrieve a read-only Git credential. Keep credentials out of the checkout.

This template expects fixed container names matching the service names, existing bind mounts, an initialized vendor cache, a clean main branch and a writable state directory under /var/lib. Set the same CAGE_IMAGE in the service and Compose environments. Configure DEPLOY_WEB_URL and DEPLOY_BROWSER_URL if using different ports. Use an ignored local Compose override for private settings. Only allow trusted maintainers to change the deployed branch.

Run with `--check` before enabling a host timer for `--sync`. The updater checks out runtime changes only after an isolated build, unit tests and a startup probe. The previous image and revision are retained for `--rollback`. A file named `paused` in the state directory suspends normal sync. Recovery of an interrupted switch takes precedence over that flag.

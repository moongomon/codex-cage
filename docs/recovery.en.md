# Restore project dependencies and a background service after a rebuild

[中文](recovery.md)

Recovery is off by default. The workstation never searches projects or home directories for startup scripts. An administrator can select one project per workstation. Each container start runs setup before launching a foreground service. Recovery runs independently of the WebUI, so the page may be ready while setup is still running.

## Prepare the configuration

Create a regular file in a trusted host directory, for example `/etc/codex-cage/demo-v1.json`. Use an absolute path without symlinks. The file should belong to root or the administrator running the deployment, with mode `0644`. Keep the file and parent directories under administrator control outside all writable mounts. Leave credentials out of the file.

```json
{
  "directory": "/workspace/demo",
  "setup": ["npm", "ci", "--ignore-scripts"],
  "service": ["node", "server.js"]
}
```

This example assumes the project has a `package-lock.json` and a `server.js`. Check that replacing `node_modules` with `npm ci` works for your project. Run the service in the foreground and bind to loopback as appropriate. No ports are published automatically.

- `directory` must be an existing directory inside the container that resolves under `/workspace` or `/home/dev`.
- Keep at least one of `setup` and `service`. Both take argument arrays without shell expansion. Setup must be safe to repeat after an interruption, upgrade or rollback. Keep one-time migrations and message delivery out of startup.
- Commands run as `dev` with `no_new_privs` and receive only basic user, language and executable path variables. They can still access this user's files. Output goes to container logs. Use trusted projects and review code other accounts can change in shared directories. Assign only one workstation to restore a shared project.

## Enable recovery

**Single account** — Merge the following mount into `docker-compose.override.yml` in your deployment directory and run `./cage up`.

```yaml
services:
  codex-workstation:
    volumes:
      - type: bind
        source: /etc/codex-cage/demo-v1.json
        target: /etc/cage/recovery.json
        read_only: true
        bind:
          create_host_path: false
```

**Multiple accounts** — On the host, add the field `"recovery": "/etc/codex-cage/demo-v1.json"` only to the intended account object in the private `.cage-accounts.json`. Preserve the other fields and keep the registry at mode `0600`. Run `./cage accounts up` to build and start, or `./cage accounts apply` if your current image already supports recovery. Account mode does not load Compose overrides. Other workstations, browsers and the gateway do not receive this mount.

For changes, use a new filename, update the mount source or registry path, and rerun the corresponding startup command so the replacement container gets the new file. To disable recovery, remove the mount or `recovery` field, reapply, and check that the service stopped before deleting the old file.

## Verify and retry

Check `cage-recovery` in `./cage logs` and verify the project's own health check. Invalid configuration, failed commands or setup exceeding 600 seconds prevent subsequent steps. A service exit does not trigger an automatic retry. Supervisor signals the process group when the container stops.

After fixing the issue, run `supervisorctl -c /etc/supervisor/supervisord.conf status cage-recovery` in the target workstation terminal. If the task has exited, `supervisorctl -c /etc/supervisor/supervisord.conf start cage-recovery` rereads the mounted file and repeats setup. A successful setup-only task also shows `EXITED`. Look for `setup complete` in the logs.

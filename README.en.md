# <img src="webui/public/favicon.svg" width="32" alt=""> Codex Cage

**Use Codex in your browser.** Open a project, mark the part of a web page you want to change, and send Codex the screenshot with your notes. Review the Git diff and run tests in the built-in terminal.

[简体中文](README.md) · [Quick start](#quick-start) · [Annotate a page](#annotate-a-page) · [Troubleshooting](#troubleshooting) · [GPL-3.0-only](LICENSE)

![Codex Cage showing project threads, a conversation, and a date selector marked on a dashboard screenshot](docs/images/workspace.png)

*The screenshot shows the Chinese interface with a sample project, a simulated conversation, and an imported dashboard image.*

Codex Cage is a self-hosted, single-user Docker workspace. The WebUI runs Codex CLI in one container. A separate Chromium container shares its network, so you can complete sign-in callbacks and preview local services even when the workspace runs on a remote server.

> [!IMPORTANT]
> Anyone with WebUI access can run shell commands, modify mounted projects and use `sudo` inside the container. Mount only the directories you need. The default ports bind to loopback. Keep them off the public internet.

## Quick start

Use a **Linux x86-64** host with Docker, Docker Compose v2 or later with support for `up --wait`, Bash 4+, Git, OpenSSL, curl and sha256sum. The first build needs internet access. To use Codex, you also need an account with model access.

### 1. Choose your workspace

Clone this repository. From the directory containing `cage`, run the following command.

```bash
./cage init
```

This generates two random passwords in `.env` and preserves any existing file. You can skip copying [the example file](.env.example). If you already copied it, set both passwords before continuing.

- **Start fresh** with the default named volume. You can clone a project into `/workspace` from the WebUI terminal later.
- **Use an existing project** by setting `CAGE_WORKSPACE` in `.env` to the absolute path of a dedicated directory on the host. Make sure the container user (UID 1001) can write to it. Edits will change the host files directly.

### 2. Start and verify

```bash
./cage up
./cage doctor
```

The first run [downloads and verifies three Codex components](scripts/fetch-vendor.sh), builds the workstation and starts both containers. Wait for `WebUI, Codex and browser ready`. You still need to sign in to Codex.

### 3. Sign in and open a project

| Service | Sign-in |
| --- | --- |
| [WebUI](http://localhost:8899) | Enter `WEBUI_PASSWORD` from `.env` |
| [Chromium](https://localhost:3001) | Check the local certificate on first use. The default username is `codex`. Use `BROWSER_PASSWORD` from `.env` |

Run `./cage login` from the repository on the host. Paste the authorization URL into the address bar **inside the container's Chromium window** and complete sign-in. Return to the WebUI, select your project under `/workspace`, and start a conversation. Try this first prompt.

> Find the commands to start this project and run its tests. Tell me which files document them. Leave the files unchanged.

## Annotate a page

Open the browser panel using the globe icon at the top right. Some annotation controls currently use Chinese labels.

| Situation | What to do |
| --- | --- |
| A page allows embedding | Enter the URL, click **截图标注** and share the current tab when prompted |
| A page blocks embedding or needs the container's login | Click **容器浏览器**, open the page inside Chromium and capture it |
| You own the development page | Click **接入开发页面** and follow the instructions to load the preview script in development only. Reload and use **标注元素** to include an element selector |
| Screen capture is unavailable | Use **导入截图** to import a PNG, JPEG or WebP image |

Click a point or drag a rectangle, then add a note such as “Change this button to Last 7 days and open a date picker on click.” Check the image for private information. **加入对话** uploads the image and adds your notes to a draft. Review the draft before sending it.

## Everyday commands

| Command | Purpose |
| --- | --- |
| `./cage status` | Show containers and ports |
| `./cage logs` | Read recent service logs |
| `./cage codex --version` | Check the installed Codex CLI version |
| `./cage codex` | Start the interactive CLI in `/workspace` |
| `./cage stop` | Stop both services and keep data |
| `./cage up` | Start services or apply configuration changes |
| `./cage update` | Fast-forward the current branch from a clean checkout and rebuild. Back up data and let active tasks finish first |

When `/workspace` itself is a trusted Git repository, you can also pipe a prompt to Codex.

```bash
printf '%s\n' 'Summarize the latest commit without modifying files.' | ./cage codex exec -
```

**Context windows.** The WebUI and `./cage codex` read the local catalog and use the largest window the selected model allows. If the catalog is unavailable, CLI settings apply. The model picker shows catalog limits. The composer shows usable capacity from the active session, which updates after the next turn when switching models. Codex controls automatic compaction. The conversation shows progress.

**Daily tasks.** Schedule read-only tasks such as a daily summary of recent commits. Keep the workstation running at the scheduled time. The default time zone is UTC. Set `TZ` in `.env` to change it.

## Storage and remote access

By default, Compose uses three named volumes and leaves the host home directory, SSH keys and Docker socket unmounted. Back up `.env` and the data you want to keep. The home directory and browser profile can contain login information.

| Variable | Default volume | Container path | Contents |
| --- | --- | --- | --- |
| `CAGE_HOME` | `home` | `/home/dev` | Codex settings, sign-in state, sessions and schedules |
| `CAGE_WORKSPACE` | `workspace` | `/workspace` | Projects and Git history |
| `CAGE_BROWSER` | `browser` | `/config` | Chromium profile and cookies |

For a remote installation, run this command on your own computer. Replace `user@server` with your SSH destination. Keep the connection open and use the localhost links above.

```bash
ssh -N -L 8899:127.0.0.1:8899 -L 3001:127.0.0.1:3001 user@server
```

If you use a reverse proxy, configure HTTPS and access controls for both services. Set `CODEX_WEBUI_BROWSER_URL` to the Chromium URL reachable from your browser. Keep private mounts and routing in a local `docker-compose.override.yml`. See the [Compose file](docker-compose.yml) for defaults.

| Variable | Example | Purpose |
| --- | --- | --- |
| `WEBUI_ORIGINS` | `https://ui.example.org` | Exact WebUI origins allowed to embed the desktop. Include the scheme, host and non-default port. Separate multiple origins with commas. Omit paths, trailing slashes and wildcards |
| `CODEX_WEBUI_BROWSER_URL` | `https://browser.example.org/` | Chromium URL opened in the panel |

By default, Selkies allows the HTTP WebUI on localhost and 127.0.0.1 at `WEBUI_PORT`. Setting `WEBUI_ORIGINS` replaces those two defaults. If only that variable changed, run `docker compose up -d --no-deps codex-browser` and refresh the WebUI.

For multiple workspaces, use separate clones with distinct `COMPOSE_PROJECT_NAME`, `WEBUI_PORT`, `BROWSER_PORT` and passwords. Use the default named volumes or separate data directories for each instance.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Blank Chromium panel | Open [Chromium](https://localhost:3001) separately, verify the certificate and sign in, then return to the panel |
| Signed in but blocked by `frame-ancestors` | Check that the WebUI’s `location.origin` is in `WEBUI_ORIGINS` and that the reverse proxy does not add another restriction |
| No tab sharing option | Use a current Chrome or Edge release on localhost or HTTPS, or import a screenshot |
| Sign-in callback stalls | Open the authorization link inside the container browser, which shares the CLI's network |
| Missing projects | Check `CAGE_WORKSPACE` and the Compose project name. Changing a mount does not migrate old data |
| Startup fails | Run `docker compose config -q` and check `./cage logs`. Redact credentials and authorization links before sharing logs |

## Development

The WebUI uses Bun. The optional host updater tests require Python 3.11 or later. Run these checks from the repository root.

```bash
(cd webui && bun install --frozen-lockfile && bun run check && bun run test:unit)
python3 -m unittest discover -s ops/codex-cage-deploy
```

[GitHub Actions](.github/workflows/checks.yml) runs checks only. Automatic deployment requires a separately configured [host updater](ops/codex-cage-deploy/README.md). See the [contribution guide](CONTRIBUTING.md) before submitting changes.

The workstation does not start code-server or publish a port for it. The upstream base image layers still contain its original files.

Codex Cage uses the [GPL-3.0-only](LICENSE). The WebUI is based on [lezi-fun/codex-webui](https://github.com/lezi-fun/codex-webui). The containers use [okxlin/release-factory](https://github.com/okxlin/release-factory) and [LinuxServer Chromium](https://github.com/linuxserver/docker-chromium). [Codex CLI](https://github.com/openai/codex), the images and their dependencies retain their own licenses. See [third-party notices](webui/THIRD_PARTY_NOTICES.md).

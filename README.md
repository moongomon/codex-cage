# Codex Cage

在浏览器中使用 Codex CLI，查看项目、审阅改动、运行终端和定时任务。侧栏可以打开网页、截图并标注。遇到禁止嵌入的页面，可以切换到独立的 Chromium 桌面。WebUI 和 Chromium 共享容器网络，方便完成登录回调。

This is a single-user Docker workspace for Codex CLI, with a web terminal, Git controls, review tools and an annotated browser panel. The UI is based on [lezi-fun/codex-webui](https://github.com/lezi-fun/codex-webui) under the [MIT license](webui/LICENSE.MIT). See [third-party notices](webui/THIRD_PARTY_NOTICES.md).

## 启动

需要 Linux x86-64、Docker Compose v2 或更高版本、Bash、OpenSSL、curl 和 sha256sum。在仓库根目录执行以下命令。

```sh
./cage init
./cage up
./cage doctor
```

首次初始化会生成两份随机密码，保存在本地 `.env`。已有文件不会覆盖。构建前会下载并校验三个 Codex CLI 组件。首次构建需要联网。

- [WebUI](http://localhost:8899) 使用 `WEBUI_PASSWORD`。
- [Chromium](https://localhost:3001) 使用用户名 `codex` 和 `BROWSER_PASSWORD`。首次使用请先单独打开浏览器页面，确认本地证书并登录。
- 用 `./cage login` 登录 Codex，按提示在容器浏览器完成授权。用 `./cage codex --version` 检查 CLI。管道调用可使用 `./cage codex exec -`。
- 用 `./cage status` 查看状态，`./cage logs` 查看最近日志，`./cage stop` 停止服务并保留数据。运行 `./cage update` 会快进当前分支并重新构建。升级前请备份。

## 文件与网络

默认使用三个独立的 Docker 卷，分别保存开发用户目录、工作区和浏览器配置。首次启动前可在 `.env` 里设置 `CAGE_WORKSPACE`，指向专用项目目录。容器用户的 UID 为 1001，请预先确保它能写入目录。默认不会挂载宿主机的个人目录、SSH 密钥或 Docker 套接字。

本项目只适合单用户。登录 WebUI 的人能运行终端命令，读取挂载目录，并通过容器内的 sudo 获得容器管理员权限。默认只监听本机。远程使用时可通过 SSH 转发两个端口。若使用反向代理，请为两个服务配置 HTTPS 和访问控制，并设置 `CODEX_WEBUI_BROWSER_URL` 为实际浏览器地址。请勿公开裸端口。

需要多个独立工作区时，每个工作区使用单独的克隆，分别设置 `COMPOSE_PROJECT_NAME`、`WEBUI_PORT`、`BROWSER_PORT` 和密码。使用默认命名卷即可隔离各实例数据。不要在多个实例中复用同一个用户目录。

默认使用 Docker 网络。需要代理、私有域名或额外挂载时，写入本地 `docker-compose.override.yml`。不要提交代理配置、密码和数据卷。迁移旧部署时务必先核对 `docker compose config` 解析出的卷路径。输出包含密码，请勿分享。

## 模型窗口

WebUI 和 `./cage codex` 从 Codex 的本地模型目录读取最大窗口。CLI 会按当前模型的上限限制窗口，自动压缩沿用原有设置。模型目录缺失或不可读时沿用 CLI 默认配置。压缩开始和结束时，对话中会显示提示。输入框里的用量取自当前会话。如果 CLI 没提供目录信息，界面只显示已知值。更换模型后，新一轮返回的用量才代表新模型。

## 开发和发布

进入 `webui`，依次运行 `bun install --frozen-lockfile`、`bun run check` 和 `bun run test:unit`。宿主机更新器的测试命令为 `python3 -m unittest discover -s ops/codex-cage-deploy`，需要 Python 3.11 或更新版本。GitHub Actions 只执行检查，不连接任何部署主机。

基础镜像来自 [okxlin/release-factory](https://github.com/okxlin/release-factory)，浏览器采用 LinuxServer Chromium。项目移除了 code-server 启动程序、服务和路由。上游基础镜像层仍含旧文件，构建产物不会重新打包为本仓库源码。Codex CLI 和各镜像遵循各自的许可条款。

Codex Cage · [GPL-3.0-only](LICENSE)

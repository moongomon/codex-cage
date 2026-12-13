# <img src="webui/public/favicon.svg" width="32" alt=""> Codex Cage

**在浏览器里用 Codex 改代码。** 打开项目，圈出网页上要改的地方，把截图和说明一起发给 Codex。改完后，在同一个窗口里看 Git 差异、开终端跑测试。

[English](README.en.md) · [快速开始](#快速开始) · [网页标注](#网页标注) · [常见问题](#常见问题) · [GPL-3.0-only](LICENSE)

![Codex Cage 示例工作区。左侧是项目和会话，中间是对话，右侧框出了数据看板的日期按钮。](docs/images/workspace.png)

*截图使用示例项目和模拟对话，右侧展示导入截图后的标注界面。*

Codex Cage 是一套单用户、自托管的 Docker 工作站。WebUI 调用容器里的 Codex CLI，独立的 Chromium 与它共享网络。即使工作站跑在远程服务器上，你也可以在容器浏览器里完成登录回调、预览开发服务。

> [!IMPORTANT]
> 能登录 WebUI 的人可以执行终端命令、读写挂载的项目，还能通过 `sudo` 取得容器管理员权限。请只挂载需要的目录。默认端口只监听本机，请勿直接暴露到公网。

## 快速开始

准备一台 **Linux x86-64** 主机，安装 Docker、支持 `up --wait` 的 Docker Compose v2 或更新版、Bash 4+、Git、OpenSSL、curl 和 sha256sum。首次构建需要联网。使用 Codex 还需要有权访问模型的账号。

### 1. 选择工作区

克隆仓库，进入包含 `cage` 的根目录，执行以下命令。

```bash
./cage init
```

它会在 `.env` 中生成 WebUI 和 Chromium 各自的随机密码，已有文件会保留。**不需要先复制 `.env.example`**。如果已经复制过，请先填好两个密码。

- **从空目录开始**，保留默认配置。稍后可以在 WebUI 终端里把项目克隆到 `/workspace`。
- **使用已有项目**，在 `.env` 中设置 `CAGE_WORKSPACE` 为宿主机项目目录的绝对路径。请先确认容器用户（UID 1001）有写权限。Codex 对这里的修改会直接写回宿主机。

### 2. 启动并检查

```bash
./cage up
./cage doctor
```

首次启动会[下载并校验 Codex 的三个组件](scripts/fetch-vendor.sh)，构建工作站镜像并启动两个容器。看到 `WebUI, Codex and browser ready` 表示服务就绪。接下来还要登录 Codex。

### 3. 登录并打开项目

| 入口 | 如何登录 |
| --- | --- |
| [WebUI](http://localhost:8899) | 输入 `.env` 中的 `WEBUI_PASSWORD` |
| [容器浏览器](https://localhost:3001) | 默认用户名为 `codex`，密码为 `BROWSER_PASSWORD`。首次打开时请核对本地证书 |

在宿主机仓库目录运行 `./cage login`，把终端给出的授权链接粘贴到**容器浏览器内的地址栏**，按提示完成登录。回到 WebUI，选择 `/workspace` 下的项目，新建会话。可以先让 Codex 做一次只读检查。

> 找出这个项目的启动命令和测试命令，给出依据，先不要改文件。

## 网页标注

点击右上角的 **浏览器**，根据页面选择一种方式。

| 场景 | 操作 |
| --- | --- |
| 网页允许嵌入 | 输入网址，点击 **截图标注**，按浏览器提示共享当前标签页 |
| 网页禁止嵌入，或需要容器里的登录状态 | 点击 **容器浏览器**，在 Chromium 内打开目标页面，再截图标注 |
| 你正在开发这个页面 | 点击 **接入开发页面**，按提示仅在开发环境加载预览脚本。刷新后点击 **标注元素**，可附带元素选择器 |
| 浏览器不支持截图，或已有图片 | 点击 **导入截图**，选择 PNG、JPEG 或 WebP |

点击或拖动框选目标，逐条写说明，例如「把这个按钮改成‘最近 7 天’，点击时展开日期选择器」。检查截图里有没有敏感信息，再点 **加入对话**。这一步会上传图片并填入草稿，你仍可修改说明，确认后再发送。

## 日常使用

| 命令 | 用途 |
| --- | --- |
| `./cage status` | 查看容器状态和端口 |
| `./cage logs` | 查看最近的服务日志 |
| `./cage codex --version` | 查看容器里的 Codex CLI 版本 |
| `./cage codex` | 在容器的 `/workspace` 启动交互式 CLI |
| `./cage stop` | 停止两个服务，保留数据 |
| `./cage up` | 启动服务或应用修改后的配置 |
| `./cage update` | 在工作区干净时快进当前分支并重新构建。请先备份，等正在执行的任务结束 |

也可以把文本通过管道交给 Codex。在 `/workspace` 本身是已受信任的 Git 仓库时，可以这样运行。

```bash
printf '%s\n' '总结最近一次提交，先不要改文件。' | ./cage codex exec -
```

**模型窗口**

WebUI 和 `./cage codex` 读取本地模型目录，按当前模型允许的最大窗口运行。目录不可用时沿用 CLI 配置。模型菜单显示目录上限，输入框显示当前会话的可用容量。切换模型后，下一轮用量返回时才会更新。自动压缩沿用 Codex 原有设置，对话里会显示压缩进度。

**每日任务**

可以安排 Codex 每天只读检查项目，例如汇总最近的提交。任务按容器时区执行，默认使用 UTC。请在 `.env` 中设置 `TZ`，并确保工作站在计划时间运行。

## 数据和远程访问

默认使用三个 Docker 命名卷，不会自动挂载宿主机的个人目录、SSH 密钥或 Docker 套接字。备份时请同时保存 `.env` 和下表中需要的数据。用户目录和浏览器配置可能包含登录信息。

| 配置项 | 默认卷名 | 容器目录 | 保存内容 |
| --- | --- | --- | --- |
| `CAGE_HOME` | `home` | `/home/dev` | Codex 配置、登录状态、会话、定时任务 |
| `CAGE_WORKSPACE` | `workspace` | `/workspace` | 项目文件和 Git 历史 |
| `CAGE_BROWSER` | `browser` | `/config` | Chromium 配置和 Cookie |

在远程服务器上运行时，可以从自己的电脑转发两个端口。将 `user@server` 换成你的 SSH 目标，保持连接，再打开上面的本机链接。

```bash
ssh -N -L 8899:127.0.0.1:8899 -L 3001:127.0.0.1:3001 user@server
```

如果使用反向代理，请为两个服务配置 HTTPS 和访问控制，按下表示例区分两个地址。额外挂载、代理或私有路由可以放在本地 `docker-compose.override.yml`。完整配置见 [环境变量示例](.env.example) 和 [Compose 文件](docker-compose.yml)。

| 变量 | 示例 | 用途 |
| --- | --- | --- |
| `WEBUI_ORIGINS` | `https://ui.example.org` | 允许嵌入桌面的 WebUI 来源，填写地址栏里的协议、主机和非默认端口，多个来源用英文逗号分隔，不带路径、尾斜杠或通配符 |
| `CODEX_WEBUI_BROWSER_URL` | `https://browser.example.org/` | 侧栏打开的 Chromium 地址 |

默认允许 localhost 和 127.0.0.1 上的 HTTP WebUI，端口跟随 `WEBUI_PORT`。自定义 `WEBUI_ORIGINS` 会替换这两个默认来源。仅修改该变量时，运行 `docker compose up -d --no-deps codex-browser`，再刷新 WebUI。

需要多个独立工作区时，请分别克隆仓库，为每份配置设置不同的 `COMPOSE_PROJECT_NAME`、`WEBUI_PORT`、`BROWSER_PORT` 和密码。使用默认命名卷，或为每套实例指定不同的数据目录。

## 常见问题

| 现象 | 先检查这里 |
| --- | --- |
| 侧栏里的 Chromium 一片空白 | 单独打开 [容器浏览器](https://localhost:3001)，核对证书并登录，再回到侧栏 |
| 已登录，控制台仍提示 `frame-ancestors` | 在 WebUI 页面核对 `location.origin` 是否列入 `WEBUI_ORIGINS`，并检查反向代理是否又添加了限制 |
| 截图时没有共享选项 | 使用最新版 Chrome 或 Edge，通过 localhost 或 HTTPS 访问。也可以直接导入图片 |
| 登录授权后一直等待 | 确认授权页面开在容器里的 Chromium 中。它和 Codex CLI 共用网络，能访问回调地址 |
| 看不到原有文件 | 核对 `CAGE_WORKSPACE` 和 Compose 项目名。更换挂载位置不会自动迁移旧卷的数据 |
| 初始化或启动失败 | 先运行 `docker compose config -q` 检查配置，再查看 `./cage logs`。分享日志前请隐藏账号、密码和授权链接 |

## 参与开发

WebUI 使用 Bun。宿主机更新器的测试需要 Python 3.11 或更新版本。在仓库根目录运行以下检查。

```bash
(cd webui && bun install --frozen-lockfile && bun run check && bun run test:unit)
python3 -m unittest discover -s ops/codex-cage-deploy
```

[GitHub Actions](.github/workflows/checks.yml) 只运行检查。需要自动部署时，请单独配置[宿主机更新器](ops/codex-cage-deploy/README.md)。提交前请阅读[贡献指南](CONTRIBUTING.md)。

工作站不启动 code-server，也不为它发布端口。上游基础镜像层仍包含原始文件。

本项目采用 [GPL-3.0-only](LICENSE)。WebUI 基于 [lezi-fun/codex-webui](https://github.com/lezi-fun/codex-webui)，工作站基础镜像来自 [okxlin/release-factory](https://github.com/okxlin/release-factory)，浏览器使用 [LinuxServer Chromium](https://github.com/linuxserver/docker-chromium)。[Codex CLI](https://github.com/openai/codex)、镜像和第三方组件遵循各自许可，详见[第三方声明](webui/THIRD_PARTY_NOTICES.md)。

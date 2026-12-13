# 多账号工作站（实验功能）

适用于一个人管理多个本人有权使用的 Codex 账号。每个账号有独立的工作站容器、Codex 进程、用户目录、会话记录、消息队列、每日任务、Chromium 容器和浏览器数据卷。所有账号共用一个 WebUI 入口，能登录该入口的人可以操作全部账号。

一共会启动一个入口容器和每个账号各两个容器。两个账号共五个容器。当前版本会同时运行所有已启用的账号，请按主机资源分配。项目没有设备身份伪装或按额度自动换号功能。

## 首次启用

需要 Python 3.11+ 和[常规安装依赖](../README.md)。首次测试建议使用独立克隆和空工作区。如果已有实例在同一台机器上运行，请先用 `./cage init` 创建 `.env`，为测试实例设置单独的 `COMPOSE_PROJECT_NAME`、`CAGE_IMAGE`、`WEBUI_PORT` 和 `BROWSER_PORT`，避免覆盖已有部署。额外浏览器也要使用空闲端口。

```bash
./cage accounts init
./cage accounts add work 工作 --port 3002
./cage accounts check
./cage accounts up
./cage doctor
```

在原项目目录启用时，`default` 沿用原来的数据卷和挂载。请先备份数据并等任务结束，首次启动会重建容器。当前版本遇到 `docker-compose.override.*` 会停止，避免丢失私有路由和挂载。不要直接在已有自动部署的实例上启用。

1. 打开 WebUI，输入 `.env` 中的 `WEBUI_PASSWORD`。点击左下角账号名称旁的 **⇄**。
2. 选择账号并点击 **登录 Codex**。复制授权链接，打开对应的容器浏览器，在里面完成登录。各 Chromium 入口共用 `.env` 中设置的浏览器密码，默认用户名是 `codex`。请核对授权页面的账号。
3. 返回 WebUI 查看套餐、额度和最近会话。也可以在宿主机运行 `./cage accounts login work`。每个工作站固定给一个账号使用。退出登录不会清除本地会话或浏览器数据，请勿将同一个工作站转给其他人。

## 切换与交接

同一浏览器的不同标签页可以分别打开 `/?account=default` 和 `/?account=work`。切换时页面重新载入，原账号的 Codex 任务继续运行，当前页面的终端连接会关闭。在新标签页打开另一个账号可保留原终端连接。

- 账号面板列出每个工作站最近的 50 条会话。选中历史会话会打开它所属的账号。界面、模型名称和推理强度偏好可复用，模型列表和窗口大小以各账号实际返回的数据为准。
- **交接当前对话** 会取当前页面最后四条用户或助手消息，每条最多 1500 个字符。编辑并确认后，文字才会进入目标账号的新会话草稿。草稿在本标签页暂存五分钟，只读取一次。不会自动提交，也不会复制原始会话、附件或登录信息。
- 网页处于前台时，每 20 秒检查其他工作站的任务状态。账号失去授权后，新请求会被拦下，受影响的队列和每日任务需要在重新登录后检查并恢复。
- 可在账号面板开启 **政策提醒**。网页打开时每天查询 OpenAI [使用条款](https://openai.com/policies/terms-of-use/) 和 [使用政策](https://openai.com/policies/usage-policies/) 的公开生效日期。日期发生变化时提醒。无法读取时显示未知。此功能不比较全文，也不保证发现所有修改。

## 添加、停用与共享项目

```bash
./cage accounts add design 设计 --port 3003 --share-workspace
./cage accounts rename work 工作项目
./cage accounts apply
./cage accounts list
./cage accounts codex work --version
```

新增账号默认使用独立项目卷。`--share-workspace` 让新账号读写默认账号的整个 `/workspace`，只对可信项目启用。避免多个账号同时写同一个工作目录。共享目录不会自动包含用户目录或浏览器配置。

`apply` 使用现有镜像，适合更新账号配置。更改源码后用 `up` 重建。停用前先结束任务，`./cage accounts disable work` 会停止对应容器并保留卷。用 `./cage accounts enable work` 重新启用。每次操作后运行 `./cage accounts apply`，刷新网页。

`.cage-accounts.json` 包含工作站内部连接密钥，文件权限应为 `600`。和 `.env` 一起私下保管，不要把它们放入共享工作区。请通过 `./cage` 管理多账号实例，直接运行仓库根目录的 `docker compose up` 会使用单账号配置。

## 远程使用

每个 Chromium 使用独立的 HTTPS 地址。通过 SSH 使用时同时转发 WebUI 和各浏览器端口。使用反向代理时，默认浏览器在 `.env` 中设置 `CODEX_WEBUI_BROWSER_URL`，新增工作站使用 `--url https://browser.example.org/`。将允许嵌入的 WebUI 来源写入 `WEBUI_ORIGINS`。所有入口都要限制访问。

现有宿主机更新器针对两个容器设计。多账号模式尚未接入这个更新器的自动部署和中断续接，升级前应等所有任务结束。

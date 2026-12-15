# <img src="webui/public/favicon.svg" width="32" alt=""> Codex Cage

[English](README.en.md) · [路线图](docs/roadmap.md) · [配置](.env.example) · [项目与远程主机](docs/projects.md) · [贡献指南](CONTRIBUTING.md) · [多账号（实验）](docs/accounts.md) · [GPL-3.0-only](LICENSE)

自托管的 Codex 网页工作站

![Codex Cage 工作区示例，左侧为演示会话，中间为对话，右侧为代码审查](docs/images/workspace.png)

从左下角切换账号，查看各账号的五小时和每周剩余额度。图中的账号、额度和会话均为虚构示例。

<details>
<summary>查看多账号切换面板</summary>

![查看多账号切换面板](docs/images/accounts.png)

</details>

## 启动

Linux x86-64 · Docker Compose v2+ · Bash 4+ · OpenSSL · curl · sha256sum

```bash
./cage init
# 使用已有项目时，在 .env 中把 CAGE_WORKSPACE 设为项目的绝对路径
./cage up
./cage login
```

`init` 会在 `.env` 里生成两份密码。用 `codex` 和 `BROWSER_PASSWORD` 打开[容器浏览器](https://localhost:3001)，在里面完成 Codex 授权。再用 `WEBUI_PASSWORD` 登录 [WebUI](http://localhost:8899)，选择 `/workspace` 下的项目。

> 仅供单人使用。WebUI 有终端权限，修改会直接写回挂载目录。默认只监听本机。

## 工作站文件保存

默认部署会保留 `/home/dev` 和 `/workspace` 挂载卷内的文件。独立任务使用 `/home/dev/Tasks/` 下的专属目录。重建容器时，`/tmp`、`/var/tmp` 和 `/mnt/data` 中未另行挂载的文件会丢失。请在更新前迁出已有文件。保留挂载卷不能代替备份。

工作站启动时将[默认保存规则](scripts/storage-guidance.md)写入 Codex 用户目录的 `AGENTS.md`。如果存在非空的 `AGENTS.override.md`，则写入该文件。只更新标记内的内容，其他指令原样保留。新会话读取规则，正在运行的会话可能仍使用旧指令。

## 远程访问

```bash
ssh -N -L 8899:127.0.0.1:8899 -L 3001:127.0.0.1:3001 user@server
```

使用反向代理时，在 `.env` 中设置 `WEBUI_ORIGINS` 为 WebUI 来源（例如 `https://ui.example.org`），`CODEX_WEBUI_BROWSER_URL` 为 Chromium 地址。两个入口都需要 HTTPS 和访问控制。

运行 `./cage doctor` 检查服务，`./cage update` 更新，`./cage stop` 停止并保留数据。

---

基于 [codex-webui](https://github.com/lezi-fun/codex-webui)、[Codex CLI](https://github.com/openai/codex)、[release-factory](https://github.com/okxlin/release-factory) 和 [LinuxServer Chromium](https://github.com/linuxserver/docker-chromium) 构建。见[第三方声明](webui/THIRD_PARTY_NOTICES.md)。

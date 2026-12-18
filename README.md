# <img src="webui/public/favicon.svg" width="32" alt=""> Codex Cage

[English](README.en.md) · [路线图](docs/roadmap.md) · [配置](.env.example) · [项目与远程主机](docs/projects.md) · [贡献指南](CONTRIBUTING.md) · [多账号（实验）](docs/accounts.md) · [工作站插件接口设计](docs/cage-plugins/README.md) · [GPL-3.0-only](LICENSE)

自托管的 Codex 网页工作站

![Codex Cage 工作区示例，左侧为演示会话，中间为对话，右侧为代码审查](docs/images/workspace.png)

从左下角切换账号，查看各账号的五小时和每周剩余额度。图中的账号、额度和会话均为虚构示例。

在网页中新建会话并成功发送首条文字消息后，工作站会用同一账号和所选模型，在只读临时会话中生成短标题。这会额外消耗一次模型请求的额度。手动改名优先，生成失败时继续显示消息预览。

任务运行时，点击「暂停任务」结束当前回合。确认暂停后，在同一标签页点击「继续任务」，Codex 会在原会话中收到一条继续请求，先核对已有结果。刷新页面后仍可继续。停止键只结束回合。

侧栏蓝点表示本浏览器还没看过的新回复。打开会话即清除，也可在右键菜单中手动标记。点击「项目」右侧的「全部已读」可清除本浏览器记录的所有蓝点，包括搜索结果以外和折叠分组中的会话。阅读进度在同一站点的标签页和账号间共享，清除网站数据会重置进度。

启用[内置本地共享记忆](docs/local-memory.md)后，可以直接说「请记住，以后示例使用公制单位」，也可以要求查看、修改或忘记这条偏好。共享家目录的账号读写同一个本地库。内置记忆结合关键词和本地多语模型排序，自动召回在后台运行，模型预热或检索超时时可按关键词和置顶条目继续。模型只能管理启用的全局条目，修改或删除时可能需要确认。

在输入框输入 `/` 选择 `/remember`，补上正文并发送，即可绕过模型直接保存全局记忆。限定范围可用 `/remember project 内容` 或 `/remember session 内容`。以「记住：」开头的文字会正常发给 Codex。

手动保存时，内置服务会把能独立识别的偏好分开保存。例如，已有「默认使用中文回复」时，输入 `/remember 始终使用中文回答，请保持内容简洁` 只会新增「请保持内容简洁」。相同范围内的冲突项会提示你处理，其他高度相似的内容会请你确认是否同时保留。

选用内置服务、开启召回且工作站确认五个记忆工具可用后，侧栏「任务中心」下方和快捷操作中会显示**记忆中心**。入口隐藏时，仍可在「设置 → 常规 → 本地共享记忆」调整服务。

内置插件 `cage.memory` 统一处理记忆设置、命令、召回和学习，已有记忆保留在原本地库中。详见[插件边界和验证方式](docs/cage-plugins/README.md)。

在「记忆库」搜索、按范围筛选、编辑、停用、删除或导入导出记忆，也可撤销自动学习保存的条目。在「自动记忆」控制自动召回、自动写入和跨会话学习，查看候选依据。只有主动选择历史回顾才会分析旧消息。「阈值」可调整内置服务的召回、相似提示和学习条件。共用本地库的账号共用这些设置。

「自动记忆」里的「持续整理」默认关闭。启用内置记忆、召回、自动写入和自动学习后，可开启整理。后台会在同一范围内拆分、统一措辞并合并能完整识别的回答语言、详略和结论顺序偏好。条件句、冲突、禁用和自动学习的条目保留原文。所有共享账号共用最近一批的撤销记录。修改或删除相关结果会使撤销失效，撤销后整理自动暂停。

侧栏会话旁的人像箭头按钮可「以目标用户打开」，目标账号是当前账号时也可用。共享会话还提供人像闪电按钮「以最多额度的用户打开」，实时按[额度优先规则](docs/accounts.md#工作站用量与公告)选择共享账号。两个按钮均可左键在新标签页打开，右键在当前标签页打开。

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

## 任务和交接恢复

每日和每周任务仅在连续观察到任务可执行时补偿不足 5 分钟的轮询延迟。子进程退出或连续 5 次无法核对执行结果时，任务暂停。请检查对应会话后再手动恢复。迟到的结果不会自动恢复调度。

交接时仅复用完全相同的历史前缀。旧快照可直接读取。降级前先停止网关并备份数据库，在新版仓库的 `webui` 目录执行 `bun history-format.js expand DATABASE`，将 DATABASE 替换为交接数据库路径。可选的 `compact` 模式可离线压缩存量快照。存在未确认交接时转换会拒绝执行。

## 工作站文件保存

默认部署会保留 `/home/dev` 和 `/workspace` 挂载卷内的文件。独立任务使用 `/home/dev/Tasks/` 下的专属目录。重建容器时，`/tmp`、`/var/tmp` 和 `/mnt/data` 中未另行挂载的文件会丢失。请在更新前迁出已有文件。保留挂载卷不能代替备份。

工作站启动时将[默认保存规则](scripts/storage-guidance.md)写入 Codex 用户目录的 `AGENTS.md`。如果存在非空的 `AGENTS.override.md`，则写入该文件。只更新标记内的内容，其他指令原样保留。新会话读取规则，正在运行的会话可能仍使用旧指令。

## 远程访问

```bash
ssh -N -L 8899:127.0.0.1:8899 -L 3001:127.0.0.1:3001 user@server
```

使用反向代理时，在 `.env` 中设置 `WEBUI_ORIGINS` 为 WebUI 来源（例如 `https://ui.example.org`），`CODEX_WEBUI_BROWSER_URL` 为 Chromium 地址。两个入口都需要 HTTPS 和访问控制。

运行 `./cage doctor` 检查服务，`./cage update` 更新，`./cage stop` 停止并保留数据。

### 构建缓存和测试

构建会校验并复用 `vendor/` 中的 Codex 安装包。BuildKit 分别缓存字体、模型、Python 依赖和前端依赖。首次构建或缓存被清理后需要联网。修改普通插件代码不会改变安装脚本的输入。

`python3 scripts/related_tests.py` 在同一工作区内复用 24 小时内成功的离线测试结果。源码、测试、已安装依赖、命令或环境变化时重新执行。使用 `--fresh` 强制复测。浏览器测试和 CI 独立运行。GitHub Actions 可只重跑失败的分组。

[可选宿主机部署器](ops/codex-cage-deploy/README.md) 可在预检和切换之间复用同一候选镜像及单测结果。设置 `DEPLOY_CHECKS_REPO=owner/repository` 可要求公开 GitHub 镜像仓库的同一提交通过主分支检查。启动、交接和健康检查仍会执行。

---

基于 [codex-webui](https://github.com/lezi-fun/codex-webui)、[Codex CLI](https://github.com/openai/codex)、[release-factory](https://github.com/okxlin/release-factory) 和 [LinuxServer Chromium](https://github.com/linuxserver/docker-chromium) 构建。见[第三方声明](webui/THIRD_PARTY_NOTICES.md)。

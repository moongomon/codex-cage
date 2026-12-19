# 重建后恢复项目依赖和后台服务

[English](recovery.en.md)

默认关闭。工作站不会在项目或家目录中搜索启动脚本。管理员可以为每个工作站指定一个项目，容器每次启动时先恢复依赖，再启动一个前台服务。恢复任务与 WebUI 分开运行，网页可用时项目可能仍在安装依赖。

## 准备配置

在宿主机的受信任目录中创建普通文件，例如 `/etc/codex-cage/demo-v1.json`。使用真实绝对路径，文件属主为 root 或运行部署的管理员，权限设为 `0644`。文件和父目录应由管理员控制，放在所有可写挂载之外。不要放入凭据。

```json
{
  "directory": "/workspace/demo",
  "setup": ["npm", "ci", "--ignore-scripts"],
  "service": ["node", "server.js"]
}
```

示例假设项目已有 `package-lock.json` 和 `server.js`。`npm ci` 会替换现有 `node_modules`。请先确认项目适合这种安装方式。服务应在前台运行，按需监听回环地址。不会自动发布端口。

- `directory` 必须是容器内已存在的目录，解析后位于 `/workspace` 或 `/home/dev` 下。
- `setup` 和 `service` 至少保留一个。两者都是参数数组，不展开 shell 变量。安装步骤须能在中断、更新和回滚后安全重跑。不要把不可重复的迁移或发送操作放进启动流程。
- 命令以 `dev` 身份运行，启用 `no_new_privs`，只传递基础用户、语言和可执行文件路径变量。命令仍可访问该用户的文件，输出会进入容器日志。只启用可信项目，审核共享目录中可被其他账号修改的代码。共享同一项目时，只指定一个工作站负责恢复。

## 启用

**单账号**　在部署目录的 `docker-compose.override.yml` 中合并以下挂载，然后执行 `./cage up`。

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

**多账号**　在宿主机私有的 `.cage-accounts.json` 中，仅为目标账号对象添加字段 `"recovery": "/etc/codex-cage/demo-v1.json"`，其余字段保持原样，注册表权限保持 `0600`。执行 `./cage accounts up` 构建并启动，已有支持恢复功能的镜像时可用 `./cage accounts apply`。多账号模式不加载 Compose 覆盖文件。其他工作站、浏览器和网关都不会挂载此文件。

修改配置时使用新文件名并更新挂载源或注册表路径，再执行上述启动命令，确保重建时挂载新文件。停用时先删除挂载配置或 `recovery` 字段，重新应用并确认服务已停止，再移除旧文件。

## 核对与重试

用 `./cage logs` 查看 `cage-recovery` 日志，并核对项目自身的健康检查。安装超过 600 秒、命令失败或配置无效时，不再执行后续步骤。服务退出后不会自动重试。容器停止时 Supervisor 向进程组发出停止信号。

修复后可在目标工作站终端运行 `supervisorctl -c /etc/supervisor/supervisord.conf status cage-recovery`。如果任务已退出，执行 `supervisorctl -c /etc/supervisor/supervisord.conf start cage-recovery` 会重新读取已挂载的配置，并再次执行安装。只有安装步骤的任务成功后也会显示 `EXITED`，请核对日志中的 `setup complete`。

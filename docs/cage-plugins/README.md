# Cage 工作站插件接口 v1

[English](README.en.md) | [清单](v1/memory.manifest.json) | [配置](v1/memory.config.json) | [类型](v1/contract.d.ts) | [修改请求](v1/example.configure.json)

[隐私脱敏插件](redaction.md)提供规则设置、预览和检查记录。工作站独立执行两道检查，默认仅预览。

**实现进度**　[工作站宿主](../../webui/cage-plugins.js)加载随版本发布的[记忆插件](../../webui/plugins/memory/memory-plugin.js)。`cage.memory` 已实现全部七个 v1 动作。[浏览器客户端](../../webui/public/plugin-client.js)通过[记忆操作适配器](../../webui/plugins/memory/memory-operations.js)管理设置、分页、增删改、回执与回顾作业。插件同时注册召回、采集、历史失效、学习和 MCP 服务。旧版 `host/memory` 共用同一适配器和存储。缺少必要版本或目标信息的旧写请求需要刷新。

目录项的 `configurable: true` 表示当前没有可用操作时仍可修改配置。记忆中心和斜杠命令分别携带 `source` 值 `center` 和 `remember`，仅用于追加校验，不能赋予权限。按候选原范围保存时省略全部三个目标字段，事务核对用户看到的数据版本后从库内取回原范围和目标。主动改范围时重新验证目标。

下文还包含更广泛的设计目标。当前工作站注册随版本发布的记忆插件和 [Agent 房间](../agent-rooms.md)。房间由工作站或共享账号网关调度，使用独立存储。时钟示例仅用于运行时测试。注册同步完成，处理器可异步执行，内部适配器类型与拟议 SDK 有差异。暂不加载外部模块。升级前应先停止共享同一库的全部工作站进程，当前没有强制阻止新旧版本混跑的升级锁。

可见页面每 5 秒刷新目录，设置变化通知会触发刷新。工作站将工具探测成功结果缓存 15 秒，失败结果缓存 5 秒。工具掉线后入口可能短暂可见，执行记忆中心操作前会重新探测。探测不阻塞普通对话。参见[记忆隔离说明](../local-memory.md)。

### 当前接口的边界与验证

[记忆插件目录](../../webui/plugins/memory/)包含记忆库、学习和召回进程、模型安装脚本、MCP 入口、操作指引、翻译及界面。[服务端注册表](../../webui/bundled-plugins.js)和[浏览器注册表](../../webui/public/bundled-views.js)在构建时选择受信任的插件。[授权清单](../../webui/bundled-grants.js)与插件申请的权限分开维护。工作站负责分派调用和合并上下文。浏览器只挂载本地渲染器，目录缺失、插件 ID 重复或版本不兼容时收回入口。

[注入记忆](../local-memory.md#查看注入记忆)使用只读操作 `injections`。工作站在收到原生回合确认后，按逻辑会话根和回合 ID 记录最终上下文中的记忆。浏览器按 `root` 和最多 64 个不同的 `turns` 查询条数，展开时只为一个回合传入 `detail: true` 读取原文。缺失的回合不返回，已确认的空记录返回 `count: 0`。

构建不含记忆的版本时，移除插件目录、对应注册项及授权，保留空的插件父目录供镜像构建使用。核心保留[受保护的标识符](../../webui/public/plugin-reservations.js)，用来拦截旧草稿、禁止覆盖受管服务和过滤历史中的私密工具结果。云端记忆和遥测始终禁用。移除插件不会删除用户数据。

在 `webui` 下执行 `bun tests/without-plugins.mjs`，可在完全没有插件源码的临时副本中构建、检查浏览器，并让真实 CLI 通过本地模拟模型完成一次对话。`bun test tests/cage-plugins.test.js tests/memory-plugin.test.js` 覆盖独立时钟插件、注册、调用、故障恢复和跨账号操作。[运行时](../../webui/plugin-runtime.js)支持无存储的只读插件。需要写入的插件自行实现事务、回执和恢复机制。记忆沿用原有的单一共享库。

旧版兼容接口在读取时返回 `expectedGeneration` 和 `expectedRevision`。写入时需要带上这两个值和读取时的 epoch，或匹配的受保护视图信息。过期表单需刷新。重新启用服务后，已有 MCP 连接仍可读取。设置代次变化后，必须先成功调用一次 `memory_list` 才能再次写入。单独刷新工具清单不会恢复写权限。

以下调查和故障复现记录基于改造前的 `b8f9ff6` 和当时的工作树。

首版采用**随 Cage 发布的可信模块、工作站内的插件宿主和声明式界面**。先迁移 `cage.memory`。用户在常规设置选择内置服务后，工作站确认内置记忆 MCP 可用，侧栏和快捷操作才同时出现「记忆中心」。停用后，常规设置仍能重新开启。这个条件也可在现有代码中独立修复。引入插件宿主的价值在于让同一份启停决策覆盖 UI、命令、工具、回合钩子和后台任务。

## 一、调查结论

| 边界 | 当前实现与设计影响 |
|---|---|
| 部署与账号 | [账号生成器](../../scripts/accounts.py#L68)把网关、工作站、浏览器分开。共享项目卷、共享 HOME、使用同一账号是三个不同概念。共享 HOME 时每个账号仍独立挂载 `.codex`。由单机、账号 worker 或远端 child 运行插件，Hub 只做现有鉴权、路由、交接和历史管理。 |
| 现有插件 | [目录](../../webui/extension-catalog.js)操作 Codex 原生市场。[导入文件](../../webui/public/extension-catalog.js#L5)已使用 `codex-cage-plugin-v1` 表示市场引用。保留 `/plugins`、`plugin/*`、`host/catalog` 与原格式，不让市场引用加载 Cage 代码。 |
| 浏览器协议 | [账号路由](../../webui/public/account-routing.js)在认证时绑定目标。[网关](../../webui/account-hub.js#L76)将普通 WS 请求经 [dispatch](../../webui/shared-conversations.js#L724) 转成 worker HTTP RPC。独立账号拒绝 `cage/*`。普通请求上限 256000 字节，默认 35 秒，原生 RPC 为 30 秒。新功能使用 `host/cagePlugins`，长任务返回作业 ID。 |
| 工具与权限 | [启动参数](../../webui/server.ts#L164)固定注册 `cage_memory` 和 `cage_station`。[站内 MCP](../../webui/station-mcp.js)通过私有 Unix socket 转发。[记忆 stdio](../../webui/plugins/memory/memory-stdio.js)会另建服务实例，绕过 WebUI 进程的内存开关。工具清单、业务开关和实际执行权限要分别验证。 |
| 回合与交接 | [项目切换](../../webui/thread-projects.js#L50)可修正 cwd。[交接](../../webui/shared-conversations.js#L609)区分逻辑根和当前可写线程。[出站](../../webui/server.ts#L297)和[原生通知](../../webui/server.ts#L391)分别处理回执和完成。不能从浏览器所选账号、标题或某个开始事件推断写入权。 |
| 记忆与任务 | [记忆服务](../../webui/plugins/memory/memory-mcp.js)、[后台召回](../../webui/plugins/memory/memory-background.js)、[学习队列](../../webui/plugins/memory/memory-learning.js)分别维护设置变更、召回代次、证据和任务租约。共享数据的一致性必须由存储事务保证。 |
| 界面 | [侧栏](../../webui/public/index.html#L70)、[快捷操作](../../webui/public/app.js#L3292)、[设置](../../webui/public/session-tools.js)、[命令提交](../../webui/public/app.js#L2453)分散挂载。由宿主统一投影可用入口，沿用现有记忆中心视图和控件。 |

**隔离实测。** 在空 HOME、真实 WebUI 和 Codex 子进程、本机合成模型下，通过 `mcpServerStatus/list` 指定 `serverName=cage_memory` 和 `detail=toolsAndAuthOnly`。初始、关自动写入、再关召回、关闭服务、重新选内置五次都返回相同的五个工具，工作站级 `runtimeStatus` 均为 `null`。这组调用耗时 171–538 ms，不能作为每个回合的前置探测。重新选内置后，之前关闭的召回仍为关闭。

**已复现的隔离缺口。** [临时管理器](../../webui/temporary-threads.js#L41)会禁用两个内置 MCP。[Git 生成说明](../../webui/public/git-panel.js#L160)直接发起 `ephemeral:true` 线程。按此调用序列发一条虚构差异，线程返回临时标记，仍能看到五个工具，唯一一次模型请求也包含测试置顶记忆。只检查 `temporary.has(id)` 会漏掉这条路径。此项需先修复并回归。

另外三项隔离检查直接影响 v1 接口。

| 现有路径 | 用虚构数据得到的结果 | 迁移验收 |
|---|---|---|
| [撤销自动保存](../../webui/plugins/memory/memory-learning.js#L106) | 向版本 1 的学习条目传入版本 2，仍然删除了它 | 事务内比较用户看到的版本，过期时保留条目和证据 |
| [本机服务搜索](../../webui/plugins/memory/memory-mcp.js#L150) | 模拟服务在空目录和空会话下返回三种范围，现有召回全部接受 | 模型搜索只接受全局结果。自动召回缺少目录或会话时排除对应范围。服务仍需核对每个目标，旧协议不返回目标供宿主复验 |
| [交接投影](../../webui/shared-activity.js#L48) | 普通展示不含测试工具的参数和文本结果，交接快照含两者 | 受管记忆工具只保留名称和状态。写入、读取旧快照和[再次交接](../../webui/shared-conversations.js#L571)都过滤参数、结果和错误正文 |

## 二、清单、配置与权限

| 文档 | 格式与归属 |
|---|---|
| [manifest.schema.json](v1/manifest.schema.json) | 插件包的 `cage.plugin.json`。声明身份、版本、数据范围、模式、申请权限和贡献点。只允许随构建登记的 ID，注册表静态绑定实现、设置校验器、操作输入输出校验器和视图。无脚本路径、URL、命令行或动态导入。 |
| [config.schema.json](v1/config.schema.json) | 每个插件一份完整的逻辑配置，用于读取、替换和导出。先验外层，再核对清单 ID、允许模式和设置版本，最后用已登记的专用 schema 验 `settings`。缺少任一层均拒绝。 |
| [memory.settings.schema.json](v1/memory.settings.schema.json) | 内置记忆设置。百分比用整数千分数传输，885 表示 88.5%，允许 700–1000。转现有百分数字段时除以 10，反向按一位小数精确转换。会话数 2–10，跨两个 UTC 日期的规则不变。 |

文件均用 UTF-8 JSON。清单和配置各限 64 KiB，最多嵌套 16 层。原始文件在首次解析时拒绝重复键。现有 WS 和 HTTP 已解析的对象无法检测重复键，接入时须在首次解析插件请求的边界检查。禁止自动类型转换、网络引用和私密值。只接受明确支持的 `schemaVersion`、`apiVersion` 和 `settingsVersion`。三者分别控制文件结构、运行接口和插件配置迁移。`version` 是包发布号。读取未来版本失败时保留原件，禁止写回默认值。

**注册顺序**为结构校验、跨字段校验、宿主授权、配置读取、激活、一次性发布。构建时拒绝重复插件 ID、同类重复局部 ID、重名斜杠命令、重名 MCP、宿主保留名冲突。视图以 `插件 ID / 视图 ID` 唯一标识。命令须指向已声明的操作且条件不能更宽。`when.modes` 是清单模式的非空子集。`requireMcp` 默认 false，若为 true 必须声明 MCP。图标、视图、作业及处理器均须在受信注册表里有唯一绑定。运行时发现不匹配则隔离该模块。

**授权**采用随版本发布的宿主许可表，绑定 ID、包摘要、能力上限和允许的运行位置。清单只申请权限，浏览器无权自授。缺必需权限时拒绝激活。回合订阅需 `turn.metadata`，原文另需 `turn.text`，上下文提供另需 `context.provide`。撤回、显式历史回顾、作业、MCP、本机替代服务分别需要 `history.invalidate`、`history.review`、`jobs.run`、`mcp.serve`、`provider.local`。持久化能力必须匹配 scope。同 UID 进程、Bun Worker 和同源脚本都有绕过接口的能力。首版禁止运行来自市场、项目、共享目录或上传包的代码。第三方执行须另行设计 OS 隔离、网络限制、签名与升级机制。

**数据归属**由宿主决定。普通插件默认选 `account`，配置存于 `$CODEX_HOME/codex-cage/plugins.sqlite`。只有明确获准的 `home` 模块可以跨同一挂载共享。首版只准记忆使用 `home`，配置和数据直接映射原 `~/.cage-memory/memory.sqlite`，不在账号库保存镜像。共享挂载缺失则停用，禁止自动回退、跨 HOME 同步、云记忆或遥测。项目和逻辑会话只用于宿主核定的数据范围，不能覆盖授权。配置示例仅供校验。配置持久化由宿主承担，插件业务数据才需要对应的存储权限。统一的存储入口须覆盖 [预热](../../webui/server.ts#L246)、[召回 worker](../../webui/plugins/memory/memory-worker.js#L9)、学习任务和 stdio。打开库前核对挂载，处理业务前核对运行许可。

### 记忆的唯一配置映射

| 字段 | 对应原状态 | 规则 |
|---|---|---|
| `mode` | `preferences.provider` | `off` 是全部插件保留的停用模式。记忆另支持 `builtin`、`socket`，切换不搬移记忆。 |
| `settings.recall` | `settings.enabled` | 内置召回及内置模型工具的总许可。关闭时仍可从常规设置手动管理。 |
| `settings.capture` | `preferences.capture` | 自动写入许可。关闭不影响主动保存。 |
| `settings.learning` | `learning_config.enabled` | 内置学习实际运行要求召回、写入、学习同时开启。 |
| `settings.thresholds` | `memory_thresholds` | `recallPermille / similarPermille / relatedPermille / conversations` 对应 `recall / similar / related / conversations`。保留阈值版本及已学习条目原有证据要求。 |
| `settings.recallLimits` | `memory_recall_limits` | 内置自动召回的 `total`、`priority`、`conditional`、`onDemand` 共用阈值版本。各项为 0–32 的整数，默认均为 8。写入时须提供完整四项，省略整个字段会保留原值。[计数规则](../local-memory.md#自动召回条数) |

默认值见[完整配置](v1/memory.config.json)。已有库优先，关闭状态也须直接读底表，不能用关闭时的展示快照替代原开关。停用学习、写入、召回或切离内置服务前，明确告知并确认清除未确认观察和任务，保留正式记忆。自定义服务沿用受信本机 `provider.sock` 和原接口。其召回状态由该服务管理，内置参数保留但暂停使用。不得把替代服务数据写回内置库。

## 三、入口、启停和 MCP

宿主在受信注册表里保留管理页 `/settings/cage-plugins` 和「常规 → 本地共享记忆」恢复入口。清单只声明可选入口。一个视图同时贡献到侧栏和快捷操作，位于任务中心之后，同槽按插件 ID 和视图 ID 排序。前端只渲染当前工作站 `catalog` 返回且本地构建有对应渲染器的 ID。初始、断连、权限未知、版本不符时默认隐藏。深链、快捷键和操作处理器都复核权限。关闭时保留可复制的编辑草稿，停止提交。

| 有效状态 | 记忆中心 | 自动召回 | 自动写入 / 学习 |
|---|---|---|---|
| 内置、召回开、五工具可用 | 显示 | 开 | 分别按开关判断 |
| 同上，仅学习或写入关闭 | 显示 | 开 | 写入关时学习也暂停 |
| 内置、召回关 | 隐藏 | 关 | 全暂停 |
| 内置可用但 MCP 不可用 | 隐藏 | 本地召回可继续 | 由内置服务和开关决定 |
| 仅向量模型故障，MCP 正常 | 显示 | 关键词与置顶降级 | 保留规则检查 |
| 自定义本机服务 | 隐藏 | 取决于服务 | 原捕获策略，内置学习暂停 |
| 停用、授权失败或挂载缺失 | 隐藏 | 关 | 全暂停 |

`requireMcp` 表示**当前工作站的该插件所声明工具全部可用**。宿主核对受管注册来源、唯一服务器名、当前运行代次、本地环境、业务许可、无工具错误、所需工具集。运行状态 ready、connected 或实测的空状态配合完整工具清单才可通过。禁用、失败、缺失或超时均不通过。服务端在启动、重新配置、MCP 重载及故障恢复时合并探测，清空失效结果。目录查询只读快照。跨工作站按共享配置修订号复查，活跃页面最长 5 秒核对一次轻量版本，恢复可见或重连立即重读。每次敏感操作仍即时核验。

`off → starting → active` 为正常启用。可选依赖失败进入 `degraded`，只公布仍可执行的贡献。必需依赖失败进入 `failed`，清理后显式重试。停用先在事务中撤销运行资格，再 `stopping → off`，撤消计时器、订阅、租约、编码器和回调。重新配置先废止旧代次，再按新模式启动。失败不能自动恢复旧权限。宿主保留管理页和失败原因。有效配置在 failed 状态可用相同配置显式重试，只更换运行代次。未知版本或损坏配置只显示诊断，拒绝覆盖。

内置记忆的 `add`、`edit` 和 `import` 支持可选的 `priorityWhen`。项目路径和关键词只用于调整可见条目的自动召回顺序，不可修改范围或作为访问凭据。[匹配规则](../local-memory.md#条件优先召回)适用于后台检索和超时降级。

保留 `cage_memory` 名称和五个工具的参数、审批提示与全局范围。切换到 socket 后，模型端只保留搜索。保留 `cage_station`、`history_*` 的所有权。stdio 启动时绑定工作站实例与激活代次，每次调用都核对同一存储中的许可和代次。旧进程不能自行采用新代次。停用时拒绝读写，兼容搜索返回空列表。工具目录下次重载可更新，旧模型上下文可能仍显示工具名。不得为刷新列表中断运行中的回合。没有可信线程身份的 stdio 请求不能指定项目、逻辑根或账号。临时线程必须在创建前禁用受管 MCP。

`/remember` 通过宿主本地命令分派，映射 `add`。在内置或本机替代服务可管理时可用。关闭后移除命令建议，保留命令词拦截和草稿，避免把私密正文发给模型、追加或排队。只匹配首个独立词，普通对话不被吞掉。语言使用 `zh-CN` 和 `en`，控件沿用 [panel-kit](../../webui/public/panel-kit.js)，原文和数值经 [ui-values](../../webui/public/ui-values.js) 独立显示。

## 四、插件接口

[contract.d.ts](v1/contract.d.ts) 是接口签名。注册表按 ID 和版本关联清单，前后端用同一构建的目录。浏览器从目录解析标题、图标、命令绑定和设置 schema，版本不匹配时禁止挂载。独立的[账号时钟](v1/clock.manifest.json)用[自己的配置](v1/clock.config.json)和[校验器](v1/clock.settings.schema.json)声明一个只读操作，无需 MCP 或回合权限。可直接查看[模块示例](v1/clock.ts)。

| 接口层 | 边界 |
|---|---|
| API 适配层 `Transport` | 绑定已认证的工作站，原样传递带版本的请求、结果、失效通知和安全错误码。处理 WS 与 HTTP/SSE 切换，无重试写入。 |
| 易用层 `PluginClient` | `catalog/get/configure/read/run/receipt/job/onChanged`。从快照提取并发条件，做表单校验、取消订阅和过期结果过滤。由上层在一次用户意图开始时生成并保留请求号。 |
| 工作站 `PluginModule` | `activate(host)` 登记声明过的 `provideContext/on/operation/job/mcp`，返回异步或同步清理函数。宿主按 plugin、generation 管理资源，激活失败也释放半注册资源。处理器只接收只读投影及本地的取消信号和绝对截止时间（Unix 毫秒）。 |
| 受信领域适配器 | `MemoryFactory` 只收到绑定本库的 `MemoryPorts`。宿主核定项目目录和逻辑根、审批历史回顾、限制证据投影、检查版本并在本库事务里提交。原始 RPC、SQL、文件系统、环境变量、浏览器 DOM 和 Hub 凭据均不在通用 API 内。 |

浏览器静态注册的 `BrowserBindings` 按本地视图 ID 和命令名查找。宿主仅向受信视图传入专用挂载节点和绑定当前插件的 `ViewContext`，切换账号、停用或关闭时先中止信号，再清理订阅、节点和待处理请求。迟到的成功响应不能更新新视图。命令解析器只生成输入，由宿主选择清单绑定的操作和效果。解析失败保留草稿。

### 浏览器协议

[请求 Schema](v1/request.schema.json) 校验 params，[结果 Schema](v1/result.schema.json) 校验 result，其 `#/$defs/invalidation` 校验失效通知。按文件名依次在本地登记配置、清单、请求和结果 Schema，使用 JSON Schema 2020-12，禁用远程解析。请求号用小写 UUIDv4。另行校验所选插件的设置和操作绑定。示例中的并发令牌为虚构值，实际保存前从 `get` 读取。

[目录示例](v1/example.catalog.json)中，内置库可手动管理，但 MCP 不可用，所以 `remember` 可用而 `center` 隐藏。时钟已停用，无任何可调用项。目录每个插件 ID 仅有一条记录。宿主校验交叉引用，客户端同时核对请求与响应动作、目标、请求号或作业号，拒绝不匹配的结果。

只在[浏览器白名单](../../webui/server-security.js#L5)增加一个方法 `host/cagePlugins`，在[通用分派](../../webui/server.ts#L526)中显式提前返回，避免结果流入线程路径收集或原生请求。沿用现有 `rpc/result` 和 `rpc/error`。下表为 `params`，每个请求必带 `apiVersion:1` 和 `action`。除 catalog 外均带插件 `id`。

| action | 其他输入 | 成功结果的主要字段 |
|---|---|---|
| `catalog` | 无 | `entries` 仅含状态、原因、作用域、版本和可用视图、命令、操作 ID。无记忆正文、配置或密钥 |
| `get` | 无 | `snapshot={entry,config}`。有效的停用配置仍可读 |
| `configure` | 并发条件、写入参数、完整 `config` | `receipt`，已提交时可附新快照。切换模式也用此接口 |
| `read` | 并发条件、`operation,input` | `output`，仅允许 read 操作 |
| `run` | 并发条件、写入参数、`operation,input` | `receipt` 和可选 `output`，仅允许 write 或 job 操作 |
| `receipt` / `job` | 分别传 `requestId` / `jobId` | 在当前工作站和插件范围查询操作结果或任务状态 |

[请求示例](v1/example.configure.json)关闭自动写入。并发条件为 `expectedGeneration` 和 `expectedRevision`。前者识别工作站实例和激活周期，后者是配置提交版本。它们只做相等比较，不能当凭据。写入参数为 UUID `requestId` 与布尔 `confirmed`。确认字段表达用户确认，不能越过宿主权限。身份、位置、操作类别和目标从已认证路由及可信绑定解析。拒绝额外字段、错误效果类型、越域 ID、同名未登记操作，输入输出各按登记 schema 校验。错误只返回类型声明中的稳定错误码和安全提示。

- **提交**　先核验调用者对目标的访问权。在事务中按插件、实际存储范围和请求号查重，核对原发起工作站，同号同参数只返原回执，同号异参拒绝。新请求再校验权限、代次、配置修订、条目版本，写入和回执原子落盘。成功的配置变更只递增一次修订号，未变字段不执行 UPDATE。旧 `host/memory` 和新入口都走同一适配器，旧的 epoch、阈值版本与条目版本校验继续保留。旧客户端缺失必要条件时要求刷新，禁止代填当前版本。配置修订覆盖所有开关、服务和阈值变化。
- **恢复**　回执只存请求摘要、结果、修订和必要的作业 ID。保留 24 小时，每个插件范围最多 4096 个，仅清理已过期的确定结果。容量用尽时暂停普通新写入，保留独立的停用事务通道，不能因回执满额而无法撤销权限。`pending/committed/rejected/unknown` 分别表示执行中、已提交、确认未执行、结果待核实。中断后先查回执再读状态。找不到或无权读取的回执统一返回 `plugin_unknown`，不能证明未执行，禁止自动重发。作业回执只确认入队。外部 socket 调用前先记待处理，响应丢失标记未知。若进程中断后回执仍待处理，满 60 秒后查询返回 `unknown`，保留请求号防止重复投递。`provider-switch` 单独调用替代服务的 switch。禁止跨本库与 socket 假定原子提交。
- **同步**　通知 `host/cagePlugins/changed` 只带 ID、接口版本、修订和代次。经现有 WS/SSE 通知通道失效后重读。旧页面冲突保留草稿并停止写入。大列表分页，普通请求连同封装不能越过网关限制；现有大批导入保留原接口及事务约束，超限整批拒绝。历史回顾通过 `run` 创建作业，必须显式确认，沿用[历史筛选](../../webui/plugins/memory/memory-review.js)。
- **操作映射**　以 `MemoryInputs` 为准，由适配器翻译成现有 `host/memory` 字段。禁止透传 `input.action`、`topic`、`observed` 或内部路由参数。`candidate-save/candidate-reject/candidate-clear/organization-switch/organization-undo/auto-undo/history-review` 映射原驼峰动作。模型端仍只操作全局有效条目。管理端允许查看全库，创建项目或会话条目时由宿主验证目标。导出基于完整分页快照。相似确认沿用条目 ID 与版本，用户确认后的第二次写入使用新请求号。

**范围和版本**　全局新增省略目标。项目与会话新增传入物理 `threadId` 和用户所见的 `target`，仅用于比对。共享模式下 Hub 按当前写端串行核验归属、交接状态和逻辑根，worker 复查物理线程、项目目录和本地绑定。单机直接在工作站核验。目标变动、无项目、临时线程或归属不明时拒绝对应写入。编辑与删除从条目读取原范围。旧导入文件由宿主将原目标解析为有效绑定，丢弃导出时的内部字段，任一项无法确认则整批拒绝，不自动改为全局。

`list` 默认每页 50 条，允许 1–100。返回 `{items,enabled,dataRevision,nextCursor}`，末页游标为 null，首屏另含管理所需的学习快照。游标绑定服务、排序位置和数据修订。条目、候选或证据变化时使旧分页失效，返回 `plugin_stale` 并重新读取。配置修订与数据修订独立。候选操作在事务中比较 `dataRevision`，编辑、删除和撤销比较条目版本。socket 没有数据修订时，按本次完整列表摘要检测分页变化，不提供内置学习操作。

**执行边界**　只读处理器返回经校验的数据。内置写操作通过宿主绑定的领域适配器在短事务中同时提交变更与回执，异步计算提前完成。遇到相似项先返回 `rejected` 回执与待确认条目，禁止写入。部分分句保存成功则返回 `committed` 和逐项结果。重复请求只核对回执，不持久化用户正文或重放操作结果。作业操作由宿主直接入队，不再调用同名普通操作处理器。

**作业和错误语义**　作业操作必须与清单内某个作业同名。宿主将任务和回执一同落盘，再调度已注册的作业处理器。学习等纯后台作业不开放直接触发接口。回执和历史回顾作业绑定发起工作站的稳定私有 ID，区别于激活代次和短期租约。重启后仅原工作站可核对和续领，其他共享 worker 只可领取已提取的共享学习任务。历史回顾只读取发起工作站最近 30 天符合条件的已完成用户文本，跳过归档、分支、临时和可识别的调度线程。通用 API 不提供原始历史页。过期条件在执行前返回 `plugin_stale`。派发后失联即便网关报拒绝也视为结果未知，必须用原请求号核对。

### 回合与数据一致性

| 来源 | `context.provide` | 写入资格 |
|---|---|---|
| 普通发送、实际出队、交接后首轮、编辑重发 | 真实 `turn/start` 前一次 | 绑定到明确接收的用户提交且终态成功 |
| `turn/steer` | 无 | 同一回合可多次追加，各自独立关联 |
| [定时任务](../../webui/schedules.js#L122) | 仅兼容原内置召回 | 不捕获、不学习 |
| [原生队列](../../webui/native-records.js)、其他客户端 | 没有可证明的 WebUI 出站点 | 不凭通知推断用户输入 |
| 临时、标题、Git 辅助、来源未知 | 跳过 | 不交给插件 |
| `/remember` | 无 | 本地显式操作，无模型回合 |

1. 宿主在创建、分叉、恢复时登记真实来源及临时性，拒绝浏览器伪造内部参数。统一禁用临时线程中的受管工具。经项目与交接校验后才创建 `Submission`，每次尝试有独立 `attemptId`，队列逻辑消息另有稳定 `messageId`。交接继承逻辑根，分支单独绑定。无文本授权时省略正文。只投影当前用户文本，内置召回沿用 6000 个 UTF-16 单元上限。捕获另核对原始输入确为单段合法文本，禁止把截断内容当完整偏好。
2. 提供器并行执行，按插件 ID 排序合并。内置后台召回沿用 220 ms 预算，另留最多 30 ms 给本地降级与校验，全部提供器共用 250 ms 上限。这是设计预算。超时、省略或异常只跳过该块，不拒绝用户回合。单块最多 32 KiB，总计最多 64 KiB，并受最终请求剩余容量限制。宿主序列化成独立的 `kind:"untrusted"` 块。键由注册表分配。记忆插件以 `localMemory` 记录本轮有序列表，向 Codex 提交时按条使用 `localMemory.` 前缀和由范围与正文生成的稳定标识。按各条序列化值的字节数之和核对预算。禁止覆盖已有交接、项目变更、编辑前文、响应偏好或模型权限。送出前再次核对代次、范围与有效条目。
3. `submission.resolved` 明确 accepted、rejected 或 unknown，只有 accepted 绑定 turnId。`turn.finished` 可能先到。按工作站运行代次、线程、回合、尝试关联，重复通知以 eventId 去重。未知结果由核心查证，确认后补发确定结果，禁止重复提交。重启后无法证明关联则放弃捕获。通用事件允许丢失，不能成为队列推进、写端转移或审批凭据。
4. [编辑重发](../../webui/edit-service.js#L34)在原线程进行。先用 `replacing` 暂时排除旧证据。明确拒绝且检查点恢复成功则保留原证据。回退已生效且未恢复时，宿主持久化撤销，再通知 `history.invalidated`。结果未知时封锁受影响证据并核对，禁止重复发送。停用时仍由核心记录必要的撤销标记，重启或重新启用前完成核对，不能让旧偏好复活。此路径不执行已停用插件的代码。
5. [Web 队列](../../webui/turn-queue.js)及交接控制权留在核心。记忆学习沿用事件唯一键、撤销标记、租约及短事务。每个作业提交前重新核对所有者、代次和有效权限。向量计算在事务外完成，迟到结果不能二次注入。插件错误不得改变发送确认或释放原工作站写锁。[交接记录](../../webui/shared-activity.js#L48)可能包含工具参数和文本结果，敏感字段须在写入记录前剔除。

## 五、迁移顺序和验收

1. 先补临时线程隔离测试。复测 Git 辅助、自动标题、侧问、普通线程，分别检查模型实际输入和可用工具。冻结现有记忆功能的行为基线。
2. 增加只读注册表、目录和权限判断，先比较投影结果，保持一个写入端。验证启动失败不阻塞对话、页面无闪现、设置恢复、移动端、双语、快捷操作及命令草稿。
3. 将设置和工具接入同一适配器。升级前停止共享同一库的旧 worker、stdio、学习任务，核对兼容版本。仅在原库添加必要修订与回执元数据，事务迁移可重复运行，不重写既有偏好或触发候选清理。旧写入端未退出时拒绝切换。测试两个共享账号和一个独立账号、切换后同 ID 误删、过期表单、双重断连、写锁、磁盘失败与重启。
4. 再迁移上下文、学习和后台任务。新旧钩子互斥，逐项验证来源矩阵、乱序回执、编辑恢复、交接未知结果和压力降级。回滚先停新写入端，验证旧版本能读取数据且停用保护有效，再切回唯一旧分派；不兼容时保持停用。
5. [镜像](../../Dockerfile)打包 webui，[远端脚本](../../scripts/remote-install.sh#L9)目前只选顶层 JS/TS、依赖文件和 public。接入时同步更新静态注册、远端文件清单、启动指引、构建、[相关选测](../../scripts/related_tests.py)及 CI，检查缺文件和混合版本。首版不开放在线安装、任意脚本、插件市场或通用 Hub 插件。

### 复核设计样例

安装仓库已有的 WebUI 依赖后，从仓库根目录运行 `node docs/cage-plugins/v1/verify.mjs`。该[离线检查](v1/verify.mjs)覆盖两份示例、权限相关的结构限制、阈值边界、七种请求和返回结构、通知与停用状态。用 `tsc --strict --noEmit --target es2022 docs/cage-plugins/v1/clock.ts` 检查类型。两者均无需启动服务或打开记忆库。宿主授权、原始 JSON 解析、事务与实际浏览器行为仍需在实现阶段验证。

参考 [VS Code 清单声明](https://code.visualstudio.com/api/references/extension-manifest)、[Tauri 能力授权](https://v2.tauri.app/security/capabilities/)及 [JSON Schema 2020-12](https://json-schema.org/draft/2020-12)。Cage 的格式、运行位置和权限语义由本文定义。

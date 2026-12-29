export const LOCALE_STORAGE_KEY = "codex-webui-locale";
export const LOCALE_PREFERENCES = Object.freeze(["system", "zh-CN", "en"]);

const ZH_CN = Object.create(null);

Object.assign(ZH_CN, {
  "Extract by feature": "按功能提取会话",
  "Source conversation": "原会话",
  "Workstation": "工作站",
  "Target feature": "目标功能",
  "For example, automatic account switching": "例如，自动切换账号",
  "Select with AI": "用 AI 筛选",
  "Show all messages": "显示全部消息",
  "Create conversation": "创建新会话",
  "The target becomes the new title. Local matching is automatic. AI sends visible text to the current model in batches and uses quota.": "输入后自动在本地匹配，目标将用作新会话标题。AI 筛选会把可见文字分批发给当前模型，并消耗额度。",
  "Selection stopped. The current batch may still use quota.": "已停止筛选，当前批次仍可能消耗额度。",
  "Privacy check failed. Sending paused.": "隐私检查未通过，发送已暂停。",
  "Only checked text is copied, in order. Files and tool activity stay in the original conversation.": "按原顺序复制勾选的文字，文件和工具记录留在原会话。",
  "Selected messages": "已选消息",
  "Total": "总计",
  "Stop selection": "停止筛选",
  "Show selected only": "只看已选",
  "Turn": "回合",
  "Load more messages": "加载更多消息",
  "No saved text messages.": "没有已保存的文字消息。",
  "Enter the feature you want to continue.": "请输入想要继续开发的功能。",
  "Review the matches before creating the conversation.": "请核对勾选的消息，确认后创建新会话。",
  "No local matches. Try AI or show all messages.": "未匹配到消息，可以用 AI 筛选或显示全部消息。",
  "Selecting with AI, batch": "AI 正在筛选，当前批次",
  "AI found no matches. Try another target or show all messages.": "AI 未找到相关消息，请修改目标或显示全部消息。",
  "AI selection failed. Your previous selection is unchanged.": "AI 筛选失败，已保留之前的选择。",
  "Creating conversation\u2026": "正在创建新会话…",
  "Could not read this conversation. Reopen it and try again.": "无法读取会话，请重新打开后重试。",
  "Creation unconfirmed. Check the conversation list before trying again.": "未确认创建结果，请先核对会话列表，避免重复创建。",
  "History changed. Reopen the extraction and check your selection.": "历史已变化，请重新提取并核对选择。",
  "Invalid message selection.": "所选消息无效，请重新提取。",
  "Choose a saved conversation.": "请选择已保存的会话。",
  "Select fewer messages from previous accounts.": "之前账号的消息过多，请减少勾选。",
  "Supervisor": "监工",
  "User": "用户",
  "Exports text from users, the supervisor and the assistant. Keep private information safe.": "导出用户、监工和助手的文字消息。导出文件可能包含隐私信息，请妥善保管。",
  "Use original": "用原图",
  "Use smaller image": "用缩小图",
  "Original exceeds 25 MB": "原图超过 25 MB",
  "Original": "原图",
  "Upload failed": "上传失败",
  "Retry or remove failed attachments before sending.": "请重试或移除失败的附件后再发送。",
  "Select this file again": "请重新选择文件",
  "Files must be 25 MB or smaller": "文件不能超过 25 MB",
  "Upload interrupted": "上传中断",
  "Only this conversation": "仅用于当前会话",
  "Use a separate permission for this conversation": "为当前会话单独设置权限",
  "Restore the account default": "恢复账号默认权限",
  "Save shortcuts": "保存快捷键",
  "Shortcuts saved": "快捷键已保存",
  "Mod means Ctrl or ⌘. Choose a modifier and a letter or digit. Clear a key to unbind.": "Mod 表示 Ctrl 或 ⌘。选择组合键并填写字母或数字，留空可取消绑定。",
  "Modifiers": "组合键",
  "Invalid or duplicate shortcut. Clear a key to unbind.": "快捷键无效或重复。留空可取消绑定。",
  "Choose permissions": "选择权限",
  "Focus composer": "聚焦输入框",
  "Copy latest reply": "复制最新回复",
  "Export conversation": "导出对话",
  "Manage groups": "管理分组",
  "Conversation timeline": "会话时间线",
  "Active minutes": "生效时长（分钟）",
  "Turn limit": "回合上限",
  "Unlimited": "不限",
  "Active seconds": "生效秒数",
  "Turns started": "已启动回合",
  "Counts new turns while active. At the limit the current turn can finish. Pausing freezes the timer.": "统计目标生效后启动的回合。达到上限后当前回合可继续执行，暂停期间不计时。",
  "Increase the goal limit before resuming.": "请提高上限后再恢复目标。",
  "Goal update pending": "正在确认目标变更",
  "Goal": "目标",
  "Conversation goal": "会话目标",
  "Objective and acceptance criteria": "目标与完成条件",
  "Describe the task and how to verify it": "描述要完成的任务和验收条件",
  "Token budget (optional)": "Token 预算（可选）",
  "Pausing or clearing a goal leaves the current turn running.": "暂停或清除目标不会中断正在执行的回合。",
  "Clear goal": "清除目标",
  "Pause goal": "暂停目标",
  "Resume goal": "恢复目标",
  "Save goal": "保存目标",
  "An active goal may start a new turn.": "启用目标可能自动开始新回合。",
  "Active goal": "进行中",
  "Paused goal": "已暂停",
  "Blocked goal": "受阻",
  "Usage limited": "额度受限",
  "Budget exhausted": "预算已用完",
  "Goal complete": "已完成",
  "Time unavailable": "耗时未知",
  "min": "分",
  "sec": "秒",
  "Compacting context…": "正在压缩上下文…",
  "Context compacted": "上下文已压缩",
  "Context compaction failed": "上下文压缩失败",
  "Context compaction interrupted": "上下文压缩已中断",
  "Checking compaction status…": "正在确认上下文压缩状态…",
  "Could not save permission settings.": "无法保存权限设置。",
  "Context compaction already requested.": "已请求压缩，请等待处理完成。",
  "Context compaction requested": "已请求压缩上下文",
  "Open the conversation in its working account to compact context.": "请在执行账号中压缩上下文。",
  "Unable to compact context": "无法压缩上下文",
  "Open a conversation first": "请先打开会话",
  "Privacy masking": "隐私脱敏",
  "No conversation history loaded. Send a message to continue.": "尚未加载会话记录。发送消息即可继续。",
  "Sync failed. Showing cached messages.": "同步失败，当前显示的是缓存记录。",
  "Conversation cache": "会话缓存",
  "Local previews": "本地预览",
  "Recent titles and message text stay in this browser for up to seven days. Clearing removes previews for all accounts on this site.": "本浏览器最多保留七天的近期标题和消息文本。清理会移除本站所有账号的预览。",
  "Clear cache": "清空缓存",
  "Cache hits": "缓存命中",
  "Preview time": "预览耗时",
  "Sync time": "同步耗时",
  "Last read": "上次读取",
  "Stored entries": "缓存条数",
  "Storage used": "已用空间",
  "Cached conversation": "缓存的会话",
  "Checking for updates…": "正在检查更新…",
  "Read again": "重新读取",
  "Could not load the conversation. Check your workstation connection.": "没有读到会话记录，请检查工作站连接。",
  "Cached conversation. Syncing…": "正在显示缓存，等待同步…",
  "Conversation cache unavailable": "会话缓存不可用",
  "Saving…": "正在保存…",
  "Keep copy": "保留副本",
  "Copy kept": "已保留",
  "Temporary file. Keep a copy across workstation rebuilds.": "临时文件，保留副本后可在工作站重建后访问。",
  "This link opens the saved version.": "此链接将打开已保存的版本。",
  "Keep the current file in the original account? Viewers of this conversation can access it after a rebuild. Exclude credentials and temporary-only files.": "将当前文件保留在原账号中？重建后，能查看此会话的人仍可访问副本。请勿保存凭据或仅供临时处理的文件。",
  "Copy not confirmed. Refresh to check before retrying.": "未确认副本是否保存，请刷新核对后再试。",
  "Plugin unavailable. Your draft was kept.": "插件不可用，已保留草稿。",
  "Only recent conversation text is included. Attachments, tool results and hidden memory context are excluded.": "仅带入最近的对话文字，不含附件、工具结果和隐藏的记忆上下文。",
  "Unsaved changes": "未保存的修改",
  "Service": "服务",
  "Enabled": "已启用",
  "Restore defaults": "恢复默认值",
  "Save": "保存",
  "Delete": "删除",
  "Disable": "停用",
  "Enable": "启用",
  "Refresh": "刷新",
  "Import": "导入",
  "Export": "导出",
  "Global": "全局",
  "Session": "会话",
  "Manual": "手动",
  "Disabled": "已停用",
  "File too large.": "文件过大。",
  "Worked for": "处理耗时",
  "changed file": "个文件已更改",
  "changed files": "个文件已更改",
  "side task": "个子任务",
  "side tasks": "个子任务",
  "Ask for follow-up changes": "补充要求或继续提问",
  "Untitled task": "未命名会话",
  "No branch": "尚无分支",
  "Load earlier messages": "加载更早的消息",
  "Log in": "登录",
  "Log out": "退出登录",
  "Password": "密码",
  "Confirm password": "确认密码",
  "Set a LAN password": "设置局域网密码",
  "New password": "新密码",
  "Set password": "设置密码",
  "Setting password…": "正在设置密码…",
  "Logging in…": "正在登录…",
  "Password must be at least 12 characters": "密码至少需要 12 个字符",
  "Passwords do not match": "两次输入的密码不一致",
  "A password was already set. Log in to continue.": "密码已设置，请登录后继续。",
  "Unable to set the password": "无法设置密码",
  "Unable to log in": "无法登录",
  "Codex WebUI login": "Codex WebUI 登录",
  "Codex WebUI password setup": "Codex WebUI 密码设置",
  "New task": "新任务",
  "Left-click for a new tab, right-click for this tab.": "左键在新标签页打开，右键在当前标签页打开。",
  "New conversation": "新会话",
  "New chat": "新对话",
  "New tab": "新标签页",
  "Search": "搜索",
  "Search chats": "搜索对话",
  "Close search": "关闭搜索",
  "Projects": "项目",
  "Subscription period ends": "订阅本期到期时间",
  "Subscription end unavailable": "订阅到期时间暂不可用",
  "No paid subscription": "无付费订阅",
  "Account workstations": "账号工作站",
  "Switching between shared workspaces keeps your chat and draft. Tasks keep running, but the terminal disconnects.": "共享工作区之间切换会保留当前会话和文字草稿。原任务继续运行，当前终端连接会关闭。",
  "Sort accounts": "账号排序",
  "Quota first": "额度优先",
  "Order added": "添加顺序",
  "Higher 5-hour quota comes first. Below 15.65% weekly quota, the score is capped at weekly quota ÷ 15.65%.": "按五小时剩余额度从高到低排列。周剩余额度低于 15.65% 时，排序分上限为周剩余额度 ÷ 15.65%。",
  "Sort": "排序",
  "Sign out": "退出账号",
  "Switch": "切换",
  "Add account": "添加账号",
  "WebUI access": "WebUI 访问状态",
  "Policy notices": "政策提醒",
  "Current": "当前",
  "Shared workspace": "共享工作区",
  "Task center": "任务中心",
  "Conversation tools": "对话工具",
  "Archived sessions": "已归档的会话",
  "Project": "项目",
  "Tasks": "任务",
  "Connecting": "正在连接",
  "Connecting to Codex": "正在连接 Codex",
  "Connecting to Codex…": "正在连接 Codex…",
  "Codex connected": "Codex 已连接",
  "Settings": "设置",
  "Profile": "个人资料",
  "Usage": "用量",
  "Loading files…": "正在加载文件…",
  "This folder is empty": "此文件夹为空",
  "Could not load files": "无法加载文件",
  "Download": "下载",
  "Close preview": "关闭预览",
  "View HTML source": "查看 HTML 源码",
  "Preview HTML": "预览 HTML",
  "HTML exceeds the 16 MiB preview limit. Download to view it.": "HTML 超过 16 MiB 预览上限，请下载后查看。",
  "File preview": "文件预览",
  "Loading preview…": "正在加载预览…",
  "Showing the first 512 KiB. Download for the full file.": "仅显示前 512 KiB。请下载完整文件。",
  "This file is empty": "此文件为空",
  "Access denied. This path or link is protected.": "访问被拒绝。该路径或链接受保护，无法通过网页读取。",
  "Permission denied. The workstation cannot read this file.": "权限不足。工作站没有读取此文件的权限。",
  "Please sign in again to open this file.": "请重新登录后再打开文件。",
  "Temporary file missing. It may have been removed when the workstation was rebuilt.": "找不到临时文件。工作站重建时可能已清除该文件，请检查持久目录中是否有副本。",
  "File not found on this workstation.": "文件所在的工作站找不到该文件。请检查路径，文件可能已移动或删除。",
  "Image exceeds the 25 MiB preview limit.": "图片超过 25 MiB，无法预览。",
  "File exceeds the 512 MiB download limit.": "文件超过 512 MiB，无法下载。",
  "File preview could not be loaded": "无法加载文件预览",
  "No project folder for this chat": "此对话没有项目文件夹",
  "5 hours": "5 小时",
  "Weekly": "每周",
  "{window}: {percent} remaining": "{window}：剩余 {percent}",
  "Keyboard shortcuts": "键盘快捷键",
  "Help": "帮助",
  "Open profile menu": "打开个人资料菜单",
  "Open settings": "打开设置",
  "Toggle sidebar": "切换侧边栏",
  "Toggle bottom panel": "切换底部面板",
  "Toggle terminal panel": "切换终端面板",
  "Toggle summary": "切换摘要",
  "Toggle side panel": "切换右侧面板",
  "What can I help?": "我能帮你做些什么？",
  "Do anything": "交给 Codex 处理",
  "Task prompt": "任务输入",
  "Composer suggestions": "输入建议",
  "Attached context": "已附加的上下文",
  "Attach files": "附加文件",
  "Start local dictation": "开始本地听写",
  "Starting microphone. Click to cancel.": "正在启动麦克风，点击取消",
  "Transcribing locally. Click to cancel.": "正在本地转写，点击取消",
  "Local dictation is unavailable. Check your connection and try again.": "本地听写服务不可用，请检查连接后重试。",
  "The Cage host transcribes audio locally and adds the text to your draft. Audio is not saved.": "音频由 Cage 宿主机在本地转写，文字会加入草稿。录音不会保存。",
  "Start dictation": "开始听写",
  "Voice input": "语音输入",
  "Stop recording": "停止录音",
  "Start or stop dictation": "开始或停止语音输入",
  "Recognition language": "识别语言",
  "Mandarin": "普通话",
  "English (US)": "英语（美国）",
  "Traditional Chinese": "繁体中文",
  "Speech recognition language": "语音识别语言",
  "Your browser may use an online speech service. The transcript is added to your draft.": "浏览器可能使用在线服务识别语音，结果会加入草稿。",
  "The browser could not reach its speech service. Check your network or use system dictation in the text box.": "浏览器无法连接语音识别服务。请检查网络，或在输入框里使用系统听写。",
  "Allow microphone access for this site in your browser and system settings.": "请在浏览器和系统设置中允许此网站使用麦克风。",
  "Microphone unavailable. Check the selected input device and try again.": "麦克风不可用，请检查输入设备后重试。",
  "No speech detected. Try speaking closer to the microphone.": "没有听到说话声，请靠近麦克风再试。",
  "This speech language is unavailable. Choose another in General settings.": "当前识别语言不可用，请在常规设置中切换语言。",
  "Browser speech recognition is unavailable. Use system dictation in the text box.": "浏览器语音识别不可用，请在输入框里使用系统听写。",
  "Speech recognition timed out. Try again or use system dictation.": "语音识别超时，请重试或使用系统听写。",
  "Speech recognition stopped. Try again or use system dictation.": "语音识别已中断，请重试或使用系统听写。",
  "Sending… Waiting for Codex confirmation": "正在发送，等待 Codex 确认接收",
  "Uploading": "正在上传",
  "Checking attachments…": "正在检查附件…",
  "Send message": "发送消息",
  "Steer": "插入消息",
  "Pause task": "暂停任务",
  "Auto-switch accounts and continue": "自动换号续跑",
  "When quota runs out, continue this chat on the shared account with the most available quota.": "额度耗尽后，自动切换到可用额度最多的共享账号继续此会话。",
  "Auto-switch is on for this chat.": "此会话已开启自动换号续跑。",
  "The new account is having response issues. Waiting for this turn to stop…": "接手账号疑似软封禁，正在等待当前回合停止…",
  "The new account had response issues. Looking for another account…": "接手账号疑似软封禁，正在查找其他可用账号…",
  "Checking shared accounts for available quota…": "正在检查共享账号的可用额度…",
  "Auto-switch stopped. No eligible account has quota left.": "自动换号已停止，没有可用且有剩余额度的账号。",
  "Could not confirm whether the task resumed. Check the latest message before retrying.": "无法确认是否已续跑，请先核对最新消息再重试。",
  "Could not resume automatically. Check this chat before continuing.": "自动续跑受阻，请先检查会话再继续。",
  "Could not confirm the auto-switch setting. Checking again…": "未能确认自动换号设置，正在重新查询…",
  "Continue paused task": "继续任务",
  "The selected permission is no longer available. Check permissions and try again.": "原先选择的权限已不可用，请检查权限后重试。",
  "Wait for this chat to sync before running a command.": "请等会话同步后再执行命令。",
  "Could not verify this chat. Check the conversation and send again.": "无法确认当前会话，请核对会话后重新发送。",
  "Wait for the model list to load, then send again.": "请等待模型列表加载完成后重新发送。",
  "Wait for the conversation to be idle.": "请等待会话空闲后再继续。",
  "Conversation changed. Check the latest message.": "会话已更新，请检查最新消息。",
  "Continue the paused task. Check existing results first and avoid repeating completed actions.": "请继续刚才暂停的任务。先核对已有结果，避免重复执行已完成的操作。",
  "Mark all read": "全部已读",
  "Mark all conversations as read in this browser": "将本浏览器中的所有会话标为已读",
  "All conversations marked as read.": "已将所有会话标为已读。",
  "No unread conversations.": "暂无未读会话。",
  "Unread": "未读",
  "Reading progress could not be saved in this browser.": "无法在此浏览器中保存阅读进度。",
  "Stop": "停止",
  "Change permissions": "更改权限",
  "Ask for approval": "请求审批",
  "How should Codex actions be approved?": "Codex 的操作应如何审批？",
  "Context usage": "上下文用量",
  "Reasoning effort": "思考强度",
  "Loading models…": "正在加载模型…",
  "None": "无",
  "Minimal": "最低",
  "Low": "低",
  "Medium": "中",
  "High": "高",
  "Extra High": "极高",
  "Max": "最大",
  "Ultra": "超高",
  "Review": "审阅",
  "Terminal": "终端",
  "Browser": "浏览器",
  "Files": "文件",
  "Side task": "子任务",
  "Side tasks": "子任务",
  "Summary": "摘要",
  "Environment": "环境",
  "Scheduled": "计划任务",
  "Open external desktop in browser": "在浏览器中打开外部桌面",
  "Computer unavailable": "电脑操作不可用",
  "Computer session limit": "电脑操作会话已达上限",
  "Computer Use": "电脑操作",
  "Computer use": "电脑操作",
  "Plan": "计划",
  "Sources": "来源",
  "Last activity": "最后活动时间",
  "Running tasks": "运行中",
  "No activity recorded": "暂无记录",
  "Activity unavailable": "活动信息暂不可用",
  "Thread ID": "会话 ID",
  "Local workspace": "本地工作区",
  "Remote workspace": "远程工作区",
  "No project": "无项目",
  "No changes yet": "暂无更改",
  "Changes made by Codex will appear here.": "Codex 所做的更改会显示在这里。",
  "Switch to split diff": "切换到并排差异",
  "Switch to unified diff": "切换到统一差异",
  "Toggle word wrap": "切换自动换行",
  "Enable word wrap": "启用自动换行",
  "Disable word wrap": "关闭自动换行",
  "Collapse all diffs": "折叠所有差异",
  "Expand all diffs": "展开所有差异",
  "Undo changes": "撤销更改",
  "Reapply changes": "重新应用更改",
  "Changes reverted": "更改已撤销",
  "Changes reapplied": "更改已重新应用",
  "This task is currently running in another Codex app or CLI. Close it there, then try again.": "此任务正在另一个 Codex 应用或 CLI 中运行。请先在那里关闭或结束任务，然后重试。",
  "This task could not be found. Refresh the task list and try again.": "找不到此任务。请刷新任务列表后重试。",
  "Delete thread": "删除任务",
  "Last updated {time}": "最后更新于 {time}",
  "Your draft will stay with the original account in this browser. Switch accounts?": "草稿仅保存在当前浏览器的原账号中，继续切换吗？",
  "Open as target user. Left-click for a new tab, right-click for this tab.": "以目标用户打开。左键在新标签页打开，右键在当前标签页打开。",
  "Open as the user with the most quota": "以最多额度的用户打开",
  "Open as the user with the most quota. Left-click for a new tab, right-click for this tab.": "以最多额度的用户打开。左键在新标签页打开，右键在当前标签页打开。",
  "Checking available quota…": "正在查询可用额度…",
  "Allow pop-ups to open a new tab.": "请允许弹出窗口以打开新标签页。",
  "No shared account with available quota could be verified.": "未找到能确认有剩余额度的共享账号。",
  "Open as target user": "以目标用户打开",
  "Last worked on by {account}": "最后工作账号为 {account}",
  "Delete thread “{title}”": "删除任务“{title}”",
  "Delete “{title}”? This permanently deletes the thread and its descendants.": "删除“{title}”？这将永久删除此任务及其子任务。",
  "Thread deleted": "任务已删除",
  "Could not delete thread": "无法删除任务",
});

Object.assign(ZH_CN, {
  "General": "通用",
  "Appearance": "外观",
  "Configuration": "配置",
  "Personal": "个人",
  "Integrations": "集成",
  "Coding": "编程",
  "Archived": "已归档",
  "Archived chats": "已归档的对话",
  "Plugins": "插件",
  "App center": "应用中心",
  "Skills": "技能",
  "Connections": "连接",
  "Cloud preferences": "云端偏好设置",
  "Cloud environments": "云端环境",
  "Code review": "代码审阅",
  "Git": "Git",
  "Hooks": "钩子",
  "Worktrees": "工作树",
  "Back to app": "返回应用",
  "Back to settings": "返回设置",
  "Search settings": "搜索设置",
  "Search settings…": "搜索设置…",
  "Clear settings search": "清除设置搜索",
  "No results found": "未找到结果",
  "Permissions": "权限",
  "Auto-review": "代我审批",
  "Show “Approve for me” in the composer": "在输入框中显示“代我审批”",
  "Full access": "完全访问权限",
  "Show unrestricted access in the composer": "在输入框中显示不受限制的访问权限",
  "Selected mode": "所选模式",
  "Permission mode used for new turns": "新任务使用的权限模式",
  "Working folder used for new chats": "新对话使用的工作文件夹",
  "Notifications": "通知",
  "Task notifications": "任务通知",
  "Show a browser notification when a task completes": "任务完成时显示浏览器通知",
  "Task completed": "任务完成",
  "Browser notifications are blocked": "浏览器通知已被阻止",
  "Theme": "主题",
  "System": "系统",
  "Language": "语言",
  "Interface language": "界面语言",
  "System default": "跟随系统",
  "Interface scale": "界面缩放",
  "Default": "默认",
  "Model": "模型",
  "Approval": "审批",
  "Web search": "网页搜索",
  "Automatic": "自动",
  "Installed plugins": "已安装的插件",
  "Plugin sources": "插件来源",
  "Installed skills": "已安装的技能",
  "Not configured": "未配置",
  "Browser access": "浏览器访问",
  "Network access": "网络访问",
  "Inherited from permissions": "继承自权限设置",
  "Connected services": "已连接的服务",
  "Diff view": "差异视图",
  "Unified": "统一",
  "Branch format": "分支格式",
  "Environments": "环境",
  "Review instructions": "审阅说明",
  "Git integration": "Git 集成",
  "Configured hooks": "已配置的钩子",
  "Worktree behavior": "工作树行为",
  "Turn on Full Access?": "启用完全访问权限？",
  "Codex will be able to run commands, use the internet, and create and edit files anywhere on this computer without your permission.": "Codex 无需再次获得许可，即可运行命令、使用互联网，并在这台电脑的任意位置创建和编辑文件。",
  "Files and folders": "文件和文件夹",
  "Read, create, modify, upload, or delete files anywhere on this computer": "读取、创建、修改、上传或删除这台电脑任意位置的文件",
  "Terminal commands": "终端命令",
  "Run commands, install software, and change system settings": "运行命令、安装软件和更改系统设置",
  "Internet and connected apps": "互联网和已连接的应用",
  "Access websites, send data, and use enabled plugins": "访问网站、发送数据并使用已启用的插件",
  "Cancel": "取消",
  "Save and resend": "保存并重发",
  "Drop files here to attach them": "把文件拖到这里作为附件",
  "Edit": "编辑",
  "Fork": "分叉",
  "Fork a new conversation through this turn": "保留到本轮为止的内容，新开会话",
  "Wait for this turn to finish before forking.": "请等本轮结束后再分叉。",
  "Wait for uploads to finish before forking.": "请等附件上传完成后再分叉。",
  "Could not confirm the fork. Check the conversation list.": "无法确认分叉结果，请检查会话列表。",
  "Edit this message and send it again": "修改这条消息并重新发送",
  "Confirm": "确认",
  "Ready": "就绪",
  "Browser navigation": "浏览器导航",
  "Go back": "后退",
  "Go forward": "前进",
  "Refresh page": "刷新页面",
  "Browser URL": "浏览器网址",
  "Unable to open the workspace": "暂时无法打开工作站",
  "Check your connection and retry.": "请检查网络和工作站状态，然后重试。",
  "Open folder": "进入文件夹",
  "Project folder": "项目目录",
  "Retry": "重试",
  "Enter URL": "输入网址",
  "Go to URL": "打开网址",
  "Open in new tab": "在新标签页打开",
  "Enter a URL to browse": "输入网址开始浏览",
  "Pages stay in their original site context. Some sites do not allow embedding.": "网页会保留原站点上下文，部分网站不允许嵌入显示。",
  "Loading page…": "正在加载页面…",
  "Page could not be embedded": "无法嵌入此页面",
  "Open externally": "在外部打开",
  "Embedded browser page": "嵌入式浏览器页面",
  "Bottom panel": "底部面板",
  "Close bottom panel": "关闭底部面板",
  "Close panel": "关闭面板",
  "Close summary": "关闭摘要",
  "Open side panel tab": "打开右侧面板标签页",
  "Task side panel": "任务右侧面板",
  "Image": "图片",
  "Image unavailable": "图片不可用",
  "Zoom in": "放大",
  "Zoom out": "缩小",
  "Reset view": "重置视图",
  "Open original": "打开原图",
  "Close image viewer": "关闭图片查看器",
  "Image could not be loaded.": "无法加载图片。",
});

Object.assign(ZH_CN, {
  "Working": "正在工作",
  "Completed": "已完成",
  "Result needs verification": "执行结果待核对",
  "Workstation restarted, verify the result": "工作站已重启，结果待核对",
  "Tool failed": "工具调用失败",
  "Back to latest": "回到最新",
  "View new messages": "查看新消息",
  "Working...": "正在工作...",
  "Thinking": "思考中",
  "Thought": "已思考",
  "Running command": "正在运行命令",
  "Ran command": "已运行命令",
  "Command failed": "命令运行失败",
  "Editing files": "正在编辑文件",
  "Edited a file": "已编辑 1 个文件",
  "Edited files": "已编辑文件",
  "File edit failed": "文件编辑失败",
  "Reading": "正在读取",
  "Read": "已读取",
  "Searching": "正在搜索",
  "Searched": "已搜索",
  "Listing": "正在列出",
  "Listed": "已列出",
  "Viewing images": "正在查看图片",
  "Viewed image": "已查看图片",
  "Viewed images": "已查看图片",
  "Image view failed": "图片查看失败",
  "Searching the web": "正在搜索网页",
  "Searched the web": "已搜索网页",
  "Search failed": "搜索失败",
  "Starting side task": "正在启动子任务",
  "Started side task": "已启动子任务",
  "Sending input to side task": "正在向子任务发送消息",
  "Sent input to side task": "已向子任务发送消息",
  "Resuming side task": "正在恢复子任务",
  "Resumed side task": "已恢复子任务",
  "Waiting for side tasks": "正在等待子任务",
  "Waited for side tasks": "已等待子任务",
  "Closing side task": "正在关闭子任务",
  "Closed side task": "已关闭子任务",
  "Updating side task": "正在更新子任务",
  "Updated side task": "已更新子任务",
  "Side task failed": "子任务失败",
  "Side task interrupted": "子任务已中断",
  "Side task active": "子任务正在运行",
  "Side task started": "子任务已启动",
  "Side task completed": "子任务已完成",
  "running": "运行中",
  "pendingInit": "正在启动",
  "completed": "已完成",
  "interrupted": "已中断",
  "errored": "失败",
  "Waiting for approval": "正在等待审批",
  "Worked": "处理过程",
  "Activity failed": "操作失败",
  "Read files": "已读取文件",
  "Ran commands": "已运行命令",
  "Edited files": "已编辑文件",
  "No output": "无输出",
  "Success": "成功",
  "Failed": "失败",
  "Stopped": "已停止",
  "Stopped command": "已停止命令",
  "Waiting for patch details…": "正在等待补丁详情…",
  "No patch details": "无补丁详情",
  "Plan mode": "规划模式",
  "Approve for me": "代我审批",
  "Always ask for permission before editing external files or using the internet": "编辑工作区外的文件或使用互联网前始终请求许可",
  "Only ask for actions detected as potentially unsafe": "仅在检测到可能不安全的操作时请求许可",
  "Not allowed by managed settings": "受管理设置限制，无法使用",
  "Custom": "自定义",
  "Custom (config.toml)": "自定义（config.toml）",
  "Custom permissions": "自定义权限",
  "Custom permission profile": "自定义权限配置",
  "Uses permissions defined in config.toml": "使用 config.toml 中定义的权限",
  "Unrestricted access to the internet and any file on your computer": "不受限制地访问互联网和此电脑上的任意文件",
  "API key mode": "API 密钥模式",
  "Codex account": "Codex 账户",
  "Reasoning": "思考强度",
  "Select model": "选择模型",
  "Back": "返回",
  "No matching tasks": "没有匹配的任务",
  "No subfolders": "没有子文件夹",
  "Loading conversation…": "正在加载会话…",
  "Searching files…": "正在搜索文件…",
  "Loading folders…": "正在加载文件夹…",
  "No folder selected": "尚未选择文件夹",
  "Change project": "更换项目",
  "Create and use": "创建并使用",
  "Creating…": "创建中…",
  "Cannot create folder": "无法创建文件夹",
  "This folder does not exist. Missing parent folders will also be created.": "此文件夹不存在。确认后将一并创建缺少的上级目录。",
  "Use this folder": "使用此文件夹",
  "Choose where new tasks should work.": "选择新任务的工作位置。",
  "None": "无",
  "Don't work in a project": "不在项目中工作",
  "Parent folder": "上一级文件夹",
  "Go": "前往",
  "Side tasks started by this chat will appear here.": "此对话启动的子任务会显示在这里。",
  "No side tasks": "没有子任务",
  "Choose or switch the local project folder available to this WebUI.": "选择或切换此 WebUI 可访问的本地项目文件夹。",
  "Choose project folder": "选择项目文件夹",
  "Open Browser from the right panel to keep it beside the chat.": "请从右侧面板打开浏览器，以便与对话并排显示。",
  "Scheduled task data requires the native desktop bridge.": "计划任务数据需要原生桌面桥接。",
  "Computer Use controls require the native desktop bridge.": "电脑操作控件需要原生桌面桥接。",
  "Plan data is not exposed by app-server.": "app-server 未提供计划数据。",
  "Side task data requires the native desktop bridge.": "子任务数据需要原生桌面桥接。",
  "Conversation source data is not exposed by app-server.": "app-server 未提供对话来源数据。",
});

const ZH_CN_PATTERNS = [
  [/^(\d+) changed files?$/, match => `${match[1]} 个文件已更改`],
  [/^Review (\d+) changed files?$/, match => `审阅 ${match[1]} 个已更改文件`],
  [/^Load earlier messages \((\d+)\)$/, match => `加载更早的消息（${match[1]}）`],
  [/^Worked for (.+)$/, match => `处理耗时 ${match[1]}`],
  [/^Reasoning: (.+)$/, match => `思考强度：${translate(match[1], "zh-CN")}`],
  [/^Model: (.+)$/, match => `模型：${match[1]}`],
  [/^Context usage: (\d+)%$/, match => `上下文用量：${match[1]}%`],
  [/^(\d+)% full$/, match => `已使用 ${match[1]}%`],
  [/^(\d+)% used \((\d+)% left\)$/, match => `已使用 ${match[1]}%（剩余 ${match[2]}%）`],
  [/^(\d+)k \/ (\d+)k tokens used$/, match => `已使用 ${match[1]}k / ${match[2]}k 令牌`],
  [/^(\d+) images$/, match => `${match[1]} 张图片`],
  [/^(\d+) side tasks?$/, match => `${match[1]} 个子任务`],
  [/^Ran (.+)$/, match => `已运行 ${match[1]}`],
  [/^Stopped (.+)$/, match => `已停止 ${match[1]}`],
  [/^Exit code (\d+)$/, match => `退出码 ${match[1]}`],
  [/^What can I help with in (.+)\?$/, match => `我能为 ${match[1]} 做些什么？`],
  [/^Remove (.+)$/, match => `移除 ${match[1]}`],
];

export function resolveLocale(preference = "system", languages = []) {
  if (preference === "zh-CN") return "zh-CN";
  if (preference === "en") return "en";
  const values = Array.isArray(languages) ? languages : [languages];
  return values.some(value => /^zh(?:-|$)/i.test(String(value || ""))) ? "zh-CN" : "en";
}

function interpolate(template, values = {}) {
  return String(template).replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) => key in values ? String(values[key]) : match);
}

export function translate(message, locale = "en", values = {}) {
  const source = interpolate(message, values);
  if (locale !== "zh-CN") return source;
  const direct = ZH_CN[message] || ZH_CN[source];
  if (direct) return interpolate(direct, values);
  for (const [pattern, replacement] of ZH_CN_PATTERNS) {
    const match = source.match(pattern);
    if (match) return replacement(match);
  }
  return source;
}

export function createI18n({ storage = globalThis.localStorage, languages = globalThis.navigator?.languages || [] } = {}) {
  let preference = storage?.getItem?.(LOCALE_STORAGE_KEY) || "system";
  if (!LOCALE_PREFERENCES.includes(preference)) preference = "system";
  let locale = resolveLocale(preference, languages);
  const listeners = new Set();
  const api = {
    register(messages) {
      for (const [key,value] of Object.entries(messages))
        if (typeof value === "string" && !Object.hasOwn(ZH_CN,key)) ZH_CN[key]=value;
    },
    get preference() { return preference; },
    get locale() { return locale; },
    t(message, values) { return translate(message, locale, values); },
    setPreference(next) {
      if (!LOCALE_PREFERENCES.includes(next)) return false;
      preference = next;
      locale = resolveLocale(preference, languages);
      storage?.setItem?.(LOCALE_STORAGE_KEY, preference);
      for (const listener of listeners) listener(locale, preference);
      return true;
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  return api;
}

const DOM_I18N_EXCLUDE = [
  "[data-i18n-ignore]",
  "[contenteditable='true']",
  ".message-text",
  ".activity-detail",
  ".activity-output",
  ".approval-reason p",
  ".approval-subtitle",
  ".autocomplete-title",
  ".review-hunks",
  ".side-task-copy small",
  ".terminal-host",
  ".thread-item",
  ".user-message",
  ".cage-questions legend",
  ".cage-questions label",
  "#summaryPlan",
  "#summarySource",
  ".thread-name",
  ".review-file-name",
  ".change-path",
  ".folder-item",
  "code",
  "pre",
  "#accountName",
  "#accountMenuName",
  "#accountMenuSubtitle",
  "#browserUrl",
  "#folderPathInput",
  "#folderSelection",
  "#imageViewerPath",
  "#projectName",
  "#projectPath",
  "#settingsAccountName",
  "#settingsAccountMeta",
  "#summaryWorkspace",
  "#threadPath",
  "#threadTitle",
].join(",");

const TRANSLATED_ATTRIBUTES = ["aria-label", "placeholder", "title"];

function translateTextValue(value, i18n) {
  const source = String(value || "");
  const trimmed = source.trim();
  if (!trimmed) return source;
  const translated = i18n.t(trimmed);
  return translated === trimmed ? source : source.replace(trimmed, translated);
}

function isExcluded(node) {
  const element = node?.nodeType === 1 ? node : node?.parentElement;
  if (element?.closest?.(".ui-value[data-i18n-ignore]")) return true;
  if (element?.closest?.("[data-i18n-ui]")) return false;
  return Boolean(element?.closest?.(DOM_I18N_EXCLUDE));
}

export function createDomI18n(i18n, { root = globalThis.document } = {}) {
  if (!i18n || !root?.createTreeWalker) return { refresh() {}, disconnect() {} };

  const view = root.defaultView || root.ownerDocument?.defaultView || globalThis;
  const NodeFilterApi = view.NodeFilter || globalThis.NodeFilter;
  const MutationObserverApi = view.MutationObserver || globalThis.MutationObserver;
  const textState = new WeakMap();
  const attributeState = new WeakMap();

  function translateTextNode(node) {
    if (isExcluded(node)) return;
    const current = node.nodeValue || "";
    let state = textState.get(node);
    if (!state) {
      state = { source: current, last: current };
      textState.set(node, state);
    } else if (current !== state.last) {
      state.source = current;
    }
    const next = translateTextValue(state.source, i18n);
    state.last = next;
    if (current !== next) node.nodeValue = next;
  }

  function translateElementAttributes(element) {
    if (isExcluded(element)) return;
    let states = attributeState.get(element);
    if (!states) {
      states = new Map();
      attributeState.set(element, states);
    }
    for (const name of TRANSLATED_ATTRIBUTES) {
      if (!element.hasAttribute?.(name)) continue;
      const current = element.getAttribute(name) || "";
      let state = states.get(name);
      if (!state) {
        state = { source: current, last: current };
        states.set(name, state);
      } else if (current !== state.last) {
        state.source = current;
      }
      const next = translateTextValue(state.source, i18n);
      state.last = next;
      if (current !== next) element.setAttribute(name, next);
    }
  }

  function translateSubtree(node) {
    if (!node || isExcluded(node)) return;
    if (node.nodeType === 3) {
      translateTextNode(node);
      return;
    }
    if (node.nodeType === 1) translateElementAttributes(node);
    const walker = root.createTreeWalker(node, NodeFilterApi.SHOW_ELEMENT | NodeFilterApi.SHOW_TEXT);
    while (walker.nextNode()) {
      const current = walker.currentNode;
      if (current.nodeType === 3) translateTextNode(current);
      else translateElementAttributes(current);
    }
  }

  function refresh() {
    const documentElement = root.documentElement || root.ownerDocument?.documentElement;
    if (documentElement) documentElement.lang = i18n.locale;
    translateSubtree(root.documentElement || root);
  }

  const observer = MutationObserverApi ? new MutationObserverApi(records => {
    for (const record of records) {
      if (record.type === "characterData") translateTextNode(record.target);
      else if (record.type === "attributes") translateElementAttributes(record.target);
      else for (const node of record.addedNodes) translateSubtree(node);
    }
  }) : null;
  observer?.observe(root.documentElement || root, {
    attributes: true,
    attributeFilter: TRANSLATED_ATTRIBUTES,
    characterData: true,
    childList: true,
    subtree: true,
  });
  const unsubscribe = i18n.subscribe(refresh);
  refresh();

  return {
    refresh,
    disconnect() {
      observer?.disconnect();
      unsubscribe();
    },
  };
}

export { ZH_CN as zhCNMessages };

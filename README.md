# 贡献跟进 · Contribution Watch 0.6.0

在 CodexHost 里查看自己提交的 GitHub Issue 和 PR，追踪仓库方的回复、评审进度以及合并后的发版情况。

**从 GitHub 安装或更新**　打开 CodexHost 插件中心，选择从 GitHub 安装，填入 [paiwoo/codexhost-pr-watch](https://github.com/paiwoo/codexhost-pr-watch)。也可以下载 [Release](https://github.com/paiwoo/codexhost-pr-watch/releases/latest) 中的 `pr-watch-0.6.0.zip` 手动导入。请使用打包好的插件 ZIP，GitHub 自动生成的 Source code 包供开发使用。

沿用扩展 ID `pr-watch`。默认只跟踪。**长期只读分析**和**长期收件提醒**都需要单独选定可信的本机会话并勾选确认。升级保留原来的暂停、剩余次数和关闭状态。已经用完的授权不会重开。若原授权仍有效，先停止提醒或解除关联，再选择「长期 · 随时可停」。

## 每日限额和待办

- 在页面顶部查看最近检查、最近投递尝试、今日用量和待投递数。点「每日限额」可设置每天 1 到 999 批，默认 20 批，或明确选择「不限每日批数」。修改设置保留当天已用量，不改变授权。次数按运行 Host 的电脑本地时间在零点恢复。**一批指一次向会话投递的请求**，不能据此推算模型调用次数、Token 或费用。不限批数可能增加开销。
- PR 独立分析、有限返修和工单合并提醒共享限额。发现、只读检查、归档和查看本地记录不消耗批数。长期模式从首次发现待办起合并 10 分钟，明确要求修改的 PR 可以提前。实际送达还取决于检查周期、网络、限流、退避和信箱状态。
- 达到限额后继续收集反馈。额度恢复后重新核对，跳过已失效的待办。撤销授权清除对应待办，已进入信箱的任务无法撤回。仅在确定没有启动投递或信箱明确拒绝入队时退还这一批，分别等待 1、2 分钟后重试，连续三次明确失败就暂停相应事项。排除原因后在对应卡片恢复。回执不明时保留已用次数并停止相关授权，请到原会话核实，插件不会自动重发。
- 出现次数耗尽、检查超时、存储异常或投递受阻等情况时，主窗口挂件会提示核对。挂件只显示汇总，不列出账号、仓库或会话。挂件和页面关闭时不提供系统通知。点「查看待核工单」可筛选本地未核反馈，计数涵盖所有反馈待核工单，不代表确定漏发的条数。

## Issue 跟进 · Issue Watch

1. 选择「手动刷新」，核对 Host 上 gh 的当前账号。插件会收录本人发起的公开开放 Issue，逐页读取历史评论、关闭和重开记录。以前已收录的公开工单继续保留。需要回看首次刷新之前就已关闭的某一项时，点「按链接补录工单」，粘贴完整的 GitHub Issue 链接。不会扫描所有已关历史或仅参与的讨论。
2. 用「反馈待核」查看需要人核对的讨论，「已有 PR」查看 GitHub 明确关联的 PR，「结果待核」查看关单或已无开放关联 PR 的结果。一个工单可能同时符合多项，全部列表只计一次。GitHub 标为不计划处理、工单已关闭、PR 已合并和本机验证通过是不同的事实。
3. 卡片提供仓库方、最近及最早反馈、本人留言和关联 PR 的直链。相同链接只出现一次。仓库方按 GitHub 所有者、成员和协作者身份判断。全部评论仍可在「核对记录」查看。每页 12 条，翻页后聚焦首项。评论可能只显示节选，完整内容以原文为准。机器人普通留言不会触发会话提醒。
4. 「标为已核」只表示你看过这条记录，可随时改回。新增、编辑、删除、关单、重开和关联变化会重新提示核对，插件不猜测问题是否已解决。提交会话和本人回复可以分别手工粘贴本机会话链接或 UUID。关联只在本地保存，用于复制定位，既不会授权收件也不会授权返修。切换模块会保留未保存的编辑。

### 只在需要时推送到一个会话

- 开启「每小时检查公开工单」后，扩展后端在 Host 运行时每小时检查一次。首次检查在一小时后。只读检查使用 GitHub CLI，不消耗模型额度。关闭页面后检查仍可继续。手动刷新本身不会发送消息。
- 点「指定收件会话」，填写本机会话链接或 UUID，核对范围和费用。长期模式只提醒授权之后仓库方的人工新反馈及编辑。普通参与者留言、关单、重开保留在本地。有限模式保留旧范围，含其他参与者反馈及外部关单和重开，最多投递 3 批。
- 自动检查会把已核实的工单和本人公开 PR 反馈合成一批。已有专属会话、已暂停、读取异常、正在投递、受阻或回执不明的 PR 不转投。长期提醒会跳过已关闭或合并的 PR，以及工单最后一次关闭前的旧反馈。本人、普通机器人和授权前的历史不会补发。每批只列固定文字和最多 10 条公开链接，更多事项显示数量，原评论不会拼进命令。
- Host 可以启动一轮或先放进信箱。回执只代表已启动或已排队。点「停止提醒」可撤销收件授权，关闭每小时检查也会停止提醒。单条 PR 的独立授权在 PR 跟进中管理。
- 提醒只请对方把变动和需要本人判断的事项带回该会话，不授权改动代码、公开回复、推送、关单或转派。消息无法在技术上限制接收方原有的工具权限，请只选择信任的会话。

### 读取范围和本机记录

搜索只取标识和类型。每次读取正文前、每页返回时和最终保存前会按阶段核对账号和数据完整性。正文只读本人公开工单。关联 PR 只取结构化状态、是否本人及仓库标识，未请求其正文。单项关联超过 20 条、搜索超过 1,000 条、账号异常、可见性或分页不完整时，保留旧记录。GitHub 搜索可能有索引延迟。长期收件时，部分工单读取失败会保留旧记录，只投递当次核实成功的项目。自动检查最多 120 个工单、160 步、12 分钟，超限请手动核对。限流或临时失败后等待 2、4、8、12 小时，登录或账号异常时暂停。恢复原账号后手动刷新。

`issues-v1.json` 保存工单、时间线、评论前 600 个 UTF-16 单元及全文摘要哈希、核对状态与关联。`issues-auto-v1.json` 保存账号、开关与下次检查时间。`contribution-inbox-v1.json` 保存收件授权、收件地址、起点、待办标识、剩余次数、去重摘要和回执。`delivery-budget-v1.json` 保存限额、本地日期与用量。文件均位于 Host 的 `host-extension-data/pr-watch` 目录。

## PR 跟进 · PR Watch

在 CodexHost 里跟踪指定的 GitHub PR。粘贴链接后，页面会列出检查结果、未解决的评审讨论和合并冲突。PR 合并后，插件继续核对最新正式版有没有包含这次合并。

默认只读。需要协助时，可以为自己提交的某个 PR 选一个本机维护会话。

## 开始跟踪

1. 在运行 Host 的电脑上，确认 GitHub CLI 能执行 `gh auth status --hostname github.com`，当前账号能查看目标 PR。插件不提供登录窗口。
2. 在 CodexHost 插件中心导入 `pr-watch-0.6.0.zip` 并启用。桌面端可从设置进入扩展页。CH Web 在「插件」中打开「贡献跟进」。
3. 粘贴 `https://github.com/owner/repo/pull/123` 或 `owner/repo#123`，点「开始跟踪」。点仓库名可以回到 GitHub 查看原文。
4. 展开「跟进设置」可立即检查、暂停或移除。暂停会解除会话授权，恢复后只读跟踪。移除只删除插件里的记录，已经送达的消息和 GitHub 上的 PR 都会保留。

只支持 `github.com`。同一台 Host 最多跟进 20 条非终态 PR，暂停、合并待发版仍占名额。已关闭未合并或确认已发版的 PR 自动进入「历史归档」，可按仓库、编号、标题或版本搜索，每页 12 条。关闭设置页后，只要共享 Host 和扩展后端仍在运行，插件就会继续检查。Host 退出或电脑休眠时停止，恢复运行后继续。状态在插件页面查看，不发送系统推送。

## 自动收录我的新 PR

这个开关默认关闭。开启后会显示当前 GitHub 账号和起始时间，每 5 分钟查询一次你在开启之后新建、仍开放的公开 PR。网页、命令行或其他工具创建的 PR 都可以收录，只要提交者是这个账号。不会扫描旧会话或向仓库安装 Git Hook。

- 页面顶部显示最近一次同步成功的时间。关闭收录后，现有 PR 和手动关联的会话都保留，仓库规则及由规则自动建立的关联会解除。重新开启时从新时间算起。重启 Host 会沿用开关状态和起点。
- 看到「仅跟踪」时，PR 没有独立的维护会话权限。另行授权的合并提醒只会传递反馈链接。可在待处理卡片上点「选择维护会话」，手动授权分析或返修。
- 只查询创建时间范围内仍开放的公开 PR。旧 PR、在两次检查之间已经关闭或合并的 PR，以及由机器人代开的投稿 PR，可以粘贴链接单独添加。手动移除的 PR 不会在下一轮被收回。
- 若切换了 GitHub 账号，自动收录暂停。切回原账号可继续，或关闭再开启以使用新账号。达到 20 条上限时会提示，腾出位置后再继续。GitHub 的搜索索引可能延迟，插件保留 30 分钟的重叠查询时段来减少遗漏；如果遇到长时间的索引延迟，可以手动添加链接。

## 让以后的 PR 也交给这个会话

先开启自动收录，再为一条自己的 PR 选择维护会话和模式。在「跟进设置」里核对来源仓库、目标仓库和目标分支，勾选同意后点「启用仓库规则」。如果只想处理这条 PR，保持未勾选即可。

- 每条规则绑定当前 GitHub 账号、来源仓库、目标仓库和目标分支。仅对启用规则后新建、自动收录且首次核实符合权限条件的 PR 生效。手动添加、此前创建、已暂停或解除关联的 PR 都不会自动补授权。
- 规则沿用确认的会话、模式和期限。长期规则只允许只读分析。有限规则每条新 PR 各有 3 次额度。自动返修规则可授权普通推送到各自的来源分支。可针对不同 PR 产生多次模型用量。
- 在页面顶部点「停用规则」，即可停止这条规则和它自动关联的 PR。手动关联的 PR 仍会继续。原 PR 合并或单独解除关联时，已另行启用的仓库规则继续生效。已经送达的任务无法撤回。

## 什么时候会使用模型额度

检查状态只调用 `gh api`。选定维护会话或独立的收件会话并确认启用后，插件才会通过 `codexhost thread send` 发送任务。具体处理能力取决于会话使用的 Agent、可用工具、项目规则和实际权限。

| 选择 | 会话接到的任务 |
| --- | --- |
| 会话分析 | 核实当前提交、评审和检查结果，在会话内汇报建议。 |
| 自动返修 | 只有明确授权且本批只有技术阻塞时，才可针对确定问题验证、修复并向原分支普通推送。单独的反馈或与反馈混合的请求只作只读提示，涉及取舍由你决定。 |

仅支持当前账号本人提交、未处于草稿状态、来源仓库允许写入且来源分支不为默认分支的开放 PR。GitHub 分支保护仍可能阻止推送。界面会显示来源分支，可从最近活动中选择会话，或粘贴本机会话链接或 UUID。需要 Host 上的 `codexhost` CLI 以及可用的本地 CLI 连接。扩展不会自行打开外部监听或修改登录状态。

- 长期分析仅适用于本人的公开 PR。授权后的首次成功检查用于记录当前情况，之后只处理新变化。既有 PR 需要逐条选择。有限分析和自动返修最多各按本次授权投递 3 次，已有技术阻塞或评审可能立刻触发。返修始终需要单独确认，无法设置为长期。
- 仓库方评论、要求修改、未解决的行内评审、检查失败或分支阻塞可触发投递。同一条 PR 的多个问题合成一批，成功投递间隔至少 3 分钟。相同提交下重复失败的 CI 会去重。普通访客留言只留本地，机器人仅保留具体的未解决行内问题。合并后自动解除该条 PR 的会话关联。
- 空闲会话可以立即启动，忙碌时进入信箱。投递中断或回执不明会停止唤醒，请先到目标会话核实。收到回执只说明任务已发出，实际执行结果请查看会话和 GitHub。暂停、关闭跟进和卸载都无法撤回已发出的任务。
- 插件自身没有 GitHub 写入命令。给 Agent 的任务明确禁止强推、合并、发版、公开回复、处理评审状态或削弱测试。任务文本无法强制约束 Agent 的工具权限。请只关联信任的会话，并在该会话中设置适当的审批和工作区权限。对不希望自动改动的项目，保留只读模式。

## 如何判断进展

仓库后来关闭了 PR 功能时，只要 GitHub 仍提供这条 PR 的历史记录，插件就能读出其实际状态。填入 Issue 编号不会触发会话跟进。

检查中或有阻塞时约每 3 分钟查询一次，等待评审、草稿或可合并时约每 10 分钟一次。读取失败后延长间隔，遭遇请求限流时等待约 1 小时。每次读取考虑最近 25 条普通评论、最近 25 条评审和最多 500 个行内讨论。超出行内讨论上限时提示人工核对。非常密集的更新可能漏掉较早的反馈。

合并后约每小时核对 GitHub 所标记的最新正式 Release。只有该标签指向合并提交或其后代提交，页面才显示「已发布」。这无法覆盖单独挑拣提交、重写历史、部分回滚、其他版本线和 npm 发布状态，也无法证明你的电脑已经安装了该版本。关闭且未合并或确认已发布后，停止轮询。已关闭的 PR 可在详情中重新核对。若已重开，恢复只读跟踪。若由同仓库的公开提交关闭，可查看该提交，实际采纳与发版情况请另行核实。

## 本机数据与命令

- `backend/commands.mjs` 使用 Node `execFile`，固定运行 `gh api --hostname github.com` 和 `codexhost thread send`。参数分开传入，消息经标准输入传送。前端无法传入可执行文件路径或任意命令。
- 开启自动收录后，`discovery-v1.json` 保存当前账号的标识和用户名、首次开启时间、最近查询进度及短期去重所需的已移除项。可选的仓库规则在同一文件中保存仓库范围、维护会话 ID、模式及生效时间。关闭后清空这些信息。
- 每条记录在本机扩展数据目录 `host-extension-data/pr-watch/pulls-v1.json` 保存 PR 标题、仓库、提交、分支和账号标识、状态、去重标识、检查时间、选定的会话 ID 和授权余量。禁用后重新启用会恢复记录和未用完的授权。希望清除授权时请先暂停或关闭会话跟进。
- 选择会话时按需读取 Host 提供的最近活动摘要。插件不读取会话正文，查询评审时不请求评论正文，不保存令牌或命令输出。投递内容含 PR 地址、提交哈希、触发原因和处理边界。Agent 开始处理后可能自行读取代码、评论和日志，并按其现有配置使用模型服务。
- 后端以当前系统用户身份运行。只应从信任的来源安装，授权前检查来源仓库和目标会话。

[CodexHost 扩展接口](https://github.com/BytePioneer-AI/codex-host/blob/main/docs/architecture/desktop-ui-extensions.md) · [会话信箱](https://github.com/BytePioneer-AI/codex-host/blob/main/docs/architecture/thread-watch.md)

## 升级与回退

升级前保留上一版安装包和一致的数据备份。旧版无法理解长期授权或超过 20 条的历史记录，**不要直接用旧版读取新版数据**。回退前撤销新授权和规则，停用自动检查和扩展，单独保留新版数据。先核对两版之间的投递和未完成任务，防止恢复旧授权或重复处理。确认备份状态后，再配对恢复旧版和对应的数据。不要手改激活文件。

## English

Install from GitHub in the CodexHost plugin manager using [paiwoo/codexhost-pr-watch](https://github.com/paiwoo/codexhost-pr-watch), or import the packaged ZIP from [Releases](https://github.com/paiwoo/codexhost-pr-watch/releases/latest). GitHub’s source archives are for development.

Contribution Watch 0.6.0 keeps the `pr-watch` ID, existing records, paused watches and remaining permissions. Spent grants stay off. Tracking and GitHub checks use the Host's GitHub CLI. Only explicitly authorized chat requests can start agent turns. Use a trusted local chat. Its existing tool permissions still apply.

### Daily limit and recovery

The default allowance is 20 batches per local calendar day across alerts, PR analysis and authorized fixes. Choose 1–999 or explicitly confirm unlimited delivery. Changing the limit keeps today's usage and grants no permissions. A batch means one mailbox request. Token usage and costs can vary. Pending work is rechecked after the limit resets. Ongoing grants group feedback for 10 minutes from detection. A change request can take priority. Actual latency depends on sync timing and availability.

Confirmed rejections restore the allowance. Retry delays start at one and two minutes. Three consecutive explicit failures pause affected items for manual recovery. An unknown receipt stops that grant without replay. Check the original chat before resuming. Queued work cannot be recalled. The main-window widget shows aggregate warnings only.

### Issue Watch

Refresh to list your own open public issues. Previously tracked issues remain after closure. Include an older closed issue by URL. Verify comments, related PRs and outcomes using their links. Marking a record reviewed suppresses old feedback. Submission and reply chat references do not enable alerts.

Enable hourly checks and separately choose a recipient. Ongoing alerts group new human feedback from the repository team on your public issues and eligible open public PRs. Dedicated PR grants take priority. Each batch lists up to ten links plus a count of additional items. The optional limited grant also covers other participants and external closures or reopenings, up to three requests. Stopping automatic checks also turns off these alerts. Manual reads never send messages. Sync caps are 120 issues, 160 steps and 12 minutes. Account errors pause sync. Temporary failures back off up to 12 hours.

### PR Watch

Track by URL or `owner/repo#123`. Auto-discovery checks for new public PRs you author every five minutes. Twenty slots include paused watches and merges awaiting release. Closed unmerged PRs and confirmed releases move to searchable history. Release checks compare the latest stable GitHub tag with the merge commit. They cannot verify local installation.

Choose a trusted chat per eligible PR. Ongoing analysis is read-only and starts from the first successful snapshot. Limited grants allow up to three requests and can include existing blockers. Only separately authorized, unambiguous technical blockers without review feedback may request fixes and ordinary pushes to the source branch. Repository rules extend the confirmed scope only to future eligible PRs. Unlink or pause to revoke. Stopping a rule removes inherited grants.

Before upgrading, keep the previous ZIP and a consistent backup. Never point an older build at ongoing grants or expanded history. Revoke new permissions, disable checks and the extension, save the new data separately, and reconcile deliveries before restoring the matching older package and backup.

## 开发与许可

无需安装 npm 依赖。在源码目录用 Node.js 22 或更新版本运行 `npm test`，用 Python 3.10 或更新版本运行 `python scripts/package.py`。构建产物在 `dist/`。测试使用合成数据，不发送真实任务。示例截图也使用合成数据。

本项目采用 MIT 许可证。快照差异、按提交判断 CI、反馈去重和投递前记录的做法参考了 Every 的 [ce-babysit-pr](https://github.com/EveryInc/compound-engineering-plugin/blob/compound-engineering-v3.40.0/skills/ce-babysit-pr/scripts/pr-snapshot)。来源及版权信息见 [NOTICE](NOTICE) 和 [LICENSE](LICENSE)。

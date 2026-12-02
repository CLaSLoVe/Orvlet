# 隐私说明 · Privacy

## 中文

**模型会收到什么？** 处理自然语言请求或生成界面时，Orvlet 会将相关请求、对话、任务状态、生成的代码和所需的网页内容发送给你在设置中选择的模型服务。内容可能包括网页标题、地址、文字和操作按钮；开启视觉输入并使用截图时，也可能包含网页截图。请留意所使用模型服务的隐私政策。

**什么留在本机？** 模型密钥保存在应用沙盒的 Application Support/Orvlet/Private/credentials-v1.json，只有当前用户可读写（目录 0700、文件 0600），正常运行不访问 Keychain。这是本地明文存储，不是加密保险库；密钥不写入源码或安装包。设置、每个任务最近 500 条对话及其归属、任务记录、最近访问的网页、生成的界面及其代码和输入状态保存在本机。计算按钮在独立的 JavaScript 进程中运行，不接触模型密钥，也不直接访问文件、终端或网络；选择交由 Agent 继续处理的操作时，相关状态和输入会发送给模型。持续时钟、经过时间、周期计算和计时更新、直接播放控制、窗口移动和透明度变化本身不调用模型。

**按习惯排序会发送什么？** 打开、操作、隐藏及拖动的衰减统计保存在本机；手动排序优先。已配置 Jev 时，后台排序可向 api.typesafe.ai 发送匿名任务类别、播放／计时／完成状态和汇总习惯分数。排序不发送任务标题、网页内容、网址或聊天记录。没有可用密钥或网络时使用本地排序，直接控制无需等待模型。

**长对话与网站经验怎么保存？** Orvlet 可将同一任务的较早非敏感片段发送给配置的主模型，提取仍然有效的要求和决定。任务记忆及其来源保存在本机 SQLite 中，后续处理该任务时会选取相关条目。网站经验记录指定入口的访问结果、访问方式和时间，可供今后访问同一入口时参考。访客会话的登录状态只存在内存中。网站经验不保存密码、验证码、Cookie 或页面原文。Jev 分流和智能排序不会收到任务摘要或网站经验。

在设置的本地数据页选择「Review memory」可以查看和忘记单条记忆。清除任务对话也会清除它的任务记忆及它贡献的网站经验。清除最近页面会清除网站经验，清除所有对话会清除所有对话衍生的记忆。

**网页和日历呢？** 原网页会正常联网并使用 Cookie。内置 Chromium 默认使用临时会话，退出后清除该会话的网站登录。主动开启“记住网站登录”后，Chromium 才使用受 macOS 钥匙串保护的持久配置。广告过滤不能阻止所有追踪。日程只在获得系统授权后写入 Apple 日历，关闭结果卡片不会删除事件。

**故障诊断保存什么？** 本机保留最近 150 条请求阶段、耗时、错误类别与任务标识，可在设置中复制。它们不包含对话内容、网页地址、生成代码、输入值或密钥。

**可选连接有什么影响？** 本机连接默认关闭。开启并配对外部浏览器或 agent 后，对方可以通过支持的操作读取网页、查询历史和控制任务。只连接你信任的客户端，不要分享配对码。

你可以在设置中分别清除对话和最近页面。旧版本未保存的对话无法恢复。你可以在设置中关闭本机连接、会话恢复或广告过滤。关闭任务会释放其运行中的网页，但不会自动清除所有历史和网站数据。目前尚无一键清除全部数据的入口。

## English

**What reaches the model?** Natural-language assistance and interface generation send relevant requests, conversation, task state, generated code, and necessary page content to the model provider you choose in Settings. This may include page titles, URLs, text, and controls. With visual input enabled, requested webpage screenshots may also be sent. Review your provider's privacy policy.

**What stays on this Mac?** API keys are stored in the app container’s Application Support/Orvlet/Private/credentials-v1.json with owner-only permissions (directory 0700, file 0600). Normal operation does not access Keychain. This is local plaintext storage, not an encrypted vault; keys are never written to source files or the app bundle. Settings, the latest 500 conversation messages per task and their attribution, task history, recent pages, generated interfaces, their code, and input state are stored locally. Calculation buttons run in a separate JavaScript process without access to model keys, files, a shell, or networking. Actions that ask the agent to continue send the relevant state and inputs to the model. Continuing clocks, elapsed time, scheduled local calculations, timer updates, direct playback controls, window movement, and opacity changes do not themselves call the model.

**What does habit-based ordering send?** Decaying aggregates of opens, controls, hides, and reorders stay on this Mac; manual ordering takes precedence. With Jev configured, background ordering may send anonymous task categories, playback/timer/completion state, and aggregate habit scores to api.typesafe.ai. Ranking sends no task titles, page content, URLs, or conversations. Without an available key or network it uses local ordering; direct controls never wait for a model.

**How does memory work?** Orvlet can send older, non-sensitive excerpts from a task to the configured main model to extract requirements and decisions. Task memory and its source references are saved in local SQLite storage. Orvlet selects relevant entries when continuing the task. Website experience records the observed outcome, access method and time for an operation on a site. Future tasks can use that experience when accessing the same operation. Guest session sign-in observations stay in memory. Website experience excludes passwords, verification codes, cookies and page text. Jev triage and smart ordering do not receive either kind of memory.

Choose **Review memory** under Local data in Settings to inspect or forget individual entries. Clearing a task conversation also clears its task memory and its contributions to website experience. Clearing recent pages clears website experience. Clearing all conversations clears all conversation-derived memory.

**What about websites and Calendar?** Original webpages make their own network requests and use cookies. Built-in Chromium uses a guest session by default and discards its website logins on quit. Enabling **Remember website logins** selects a persistent Chromium profile protected by macOS Keychain. Ad filtering does not block all tracking. Calendar writes require macOS permission; closing a result card does not delete the event.

**What do diagnostics store?** The latest 150 stage, timing, error-category and task-identity events stay locally and can be copied in Settings. They contain no conversation text, page URLs, generated code, input values or keys.

**What do optional connections allow?** Local connections are off by default. When enabled and paired with an external browser or agent, supported operations can read pages, query history, and control tasks. Connect only trusted clients and do not share pairing codes.

Settings has separate actions to clear conversations and recent pages. Conversation text not saved by older versions cannot be recovered. You can disable local connections, session restoration, or ad filtering in Settings. Closing a task releases its live page but does not erase all history or website data. There is currently no single control to erase all stored data.

**可选的 Decision 分流**。Orvlet 可把经过本地筛选的短请求发给设置中选用的 GPT Decisions 或 Jev。选择卡片时，服务可收到临时代号、类别、播放状态，以及通过筛选的标题、用途或指标标签。批量修改时，它也可以根据图表类型和字段描述判断哪些卡片已经满足要求。具体读数、图表数据、界面代码和聊天历史留在这次判断之外。长文本和明显含有凭据或敏感信息的请求会跳过分流。服务不可用或判断不确定时，由主模型处理。后台排序仍使用匿名汇总数据。

**Optional Decision routing**. Orvlet can send locally screened short requests to the GPT Decisions or Jev service selected in Settings. To select cards, the service can receive temporary references, card types, playback state and screened titles, purposes or metric labels. For a group edit, it can also use chart types and field descriptions to identify cards that already meet the request. These checks exclude reading values, chart data, interface code and chat history. Long requests and those containing recognizable credentials or sensitive information bypass this service. The main model handles unavailable or uncertain decisions. Background ordering continues to use anonymous aggregate data.

## Windows

Windows 在 `%APPDATA%\Orvlet` 保存任务对话、提取的要求和网站访问经验。继续任务时，主模型可能收到相关记忆和本次操作所需的网页信息。设置中的 **Review memory** 可查看、忘记或清除记忆。启用 GPT Decisions 后，符合本地筛选条件的短请求，以及候选任务的类别、临时代号和通过筛选的标题，会发送至 OpenAI 官方接口。可使用单独的官方密钥，也可复用官方端点的主模型密钥。Windows 无需 Jev。

Windows 使用系统数据保护加密已保存的密钥和 Microsoft 日历刷新令牌。本机 Orvlet 日历保存在电脑上。经典 Outlook 可通过已配置的服务同步日程。连接 Microsoft 账户后，新版 Outlook 的日历请求和日程信息经委托的日历读写权限发送至 Microsoft Graph。移除任务卡会保留原日程，断开账户会清除本地连接。

Windows keeps task conversations, extracted requirements and site experience under `%APPDATA%\Orvlet`. Continuing a task can send relevant memory and the page information needed for the current action to the configured main model. **Review memory** lets you inspect, forget or clear these records. GPT Decisions can send screened short requests, candidate task categories, temporary references and screened titles to the official OpenAI endpoint using a separate official key or the official main-model key. Windows runs without Jev.

On Windows, API keys and the Microsoft calendar refresh token use Windows data protection. The on-device Orvlet calendar stores appointments locally. Classic Outlook saves appointments in the selected Outlook profile and can sync them through its configured provider. Connecting a Microsoft account for new Outlook sends calendar requests and event details to Microsoft Graph with delegated calendar read/write permission. Removing a task card preserves its original calendar event. Disconnecting clears the local Microsoft connection. [Windows calendar setup](Windows/calendar-setup.md)

Windows 将导入的扩展复制到本机 Orvlet 资料目录，并在安装前显示网站和 API 权限。安装首个扩展后，来源网页改用独立的 Orvlet Chromium 配置，停用或移除扩展后继续使用该配置。已启用的扩展可以按授予的权限访问网页并连接其服务。归档保留任务和对话，以便找回。

Windows copies imported extensions into the local Orvlet profile and displays their website and API permissions before installation. Installing the first extension switches source pages to a separate Orvlet Chromium profile. Source pages continue using this profile after extensions are disabled or removed. Enabled extensions can access webpages and contact their services according to their granted permissions. Archiving keeps the task and conversation available for restoration.

## Public data APIs

Structured queries can read public HTTPS JSON APIs directly, without opening a browser. Requests carry the query URL, not model credentials, browser cookies or custom authorization headers. The selected source URL, field mappings, calculation inputs/code and extracted results are saved with the task so Refresh can fetch and recompute without another model call. Cards distinguish the source publication date from the retrieval time; an unavailable refresh preserves and labels the previous result. No API key is bundled for these public data sources. API responses are treated as untrusted data.

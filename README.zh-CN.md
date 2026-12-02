# Orvlet

安静待在桌面边缘的小助手。

大多数工具都在抢你的注意力，Orvlet 想帮你守住它。

辅助任务放在屏幕边缘的小卡片里，在后台安静运行。你只在需要的时候才跟它交互。交互围绕人的间歇性注意力设计，对应三种按需模式：

- **Delegate（委派）** — 交给它。“倒计时 25 分钟。”“360 港币，四个人平摊。”
- **Adjust（微调）** — 直接在卡片上改。暂停音乐、改分账人数、改总额。
- **Check（查看）** — 想看的时候瞄一眼。卡片一直在，但不会主动打断你。

[下载 Apple 芯片版](https://github.com/CLaSLoVe/Orvlet/releases/latest/download/Orvlet-macOS-arm64.zip) · [看 78 秒演示](https://claslove.github.io/Orvlet/) · [English](README.md)

![桌面上的音乐卡片、倒计时和可调整人数的分账单](docs/assets/generative-ui.zh-CN.png)

## 能做什么

- **倒计时** — 设好时间，随时瞄一眼还剩多久。
- **音乐** — 让它放，然后随时微调（暂停/切换）或查看。
- **分账** — 委派计算，再在生成的卡片上直接微调数字。
- **接着上次的事** — Orvlet 会持续更新任务表征，也记得网站哪些地方需要登录，方便你以后接着做，不用从头来。

## Windows 版

在 Intel 或 AMD 的 64 位 Windows 电脑上，完整解压 `Orvlet-Windows-x64.zip`，打开文件夹里的 **Orvlet.exe**。默认按 **Alt + 空格** 添加任务，右键托盘图标可查看当前快捷键。倒计时、分账和本地音乐可以离线使用。配置模型后，还可以用自然语言生成可调参数的计算卡。此便携版尚未签名。[Windows 功能与构建说明](Windows/README.md)

Windows 版可以在 Orvlet 自带的浏览器里操作网页，重启后接着上次对话和已保存的要求继续任务，也可以在经典 Outlook、已连接的 Microsoft 日历或本机 Orvlet 日历里创建和修改日程。快速分流使用 GPT Decisions，可单独填写 OpenAI 官方密钥，也可复用连接官方端点的主模型密钥。缺密钥、请求失败或判断不确定时，会沿用原有任务规划流程。Windows 版无需配置 Jev。[Windows 日历设置](Windows/calendar-setup.md)

浏览器任务支持说“后退”或“前进”。要暂时收起任务，右键选择 **Archive task**，之后可以按名称找回，也可以从 **Settings → Archived tasks** 恢复。安装 AdGuard 时，从发布方取得解压后的 Chrome MV3 扩展，在 **Settings → Browser extensions** 选择扩展目录并确认权限。同一处可以打开扩展设置、启停和卸载扩展。[Windows 使用说明](Windows/README.md)

## macOS 首次使用

需要配备 Apple 芯片的 Mac，运行 macOS 14 或更新版本。解压后，把 **Orvlet** 拖进「应用程序」。

1. **先配置模型。** 打开 Orvlet，在 **Settings → Models** 选择 **GPT**，填入你的 OpenAI API Key。我们测试使用的主模型是 `gpt-6.2-sol`。
2. 选好模型，点击 **Save changes** 保存。[其他模型的配置方法](docs/model-connections.md)
3. 按 **⌥ 空格**，试试「倒计时 25 分钟」或「看看苹果的股价」。

## 记忆与隐私

任务记录和网站访问经验保存在你的 Mac 上，方便卡片接着上次的状态继续。整理长对话时，Orvlet 可能会把较早的非敏感片段发给你配置的模型。你可以随时在 **设置 → 数据 → 查看记忆** 里查看或删除记忆。

此版本采用本地签名，尚未经过 Apple 公证。[首次打开说明](https://support.apple.com/zh-cn/102445)

[隐私说明](PRIVACY.md) · [从源码构建](CONTRIBUTING.md)

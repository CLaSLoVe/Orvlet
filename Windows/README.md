# Orvlet for Windows

To share the small online installer, send **Orvlet-Windows-x64-Setup.zip**. On a 64-bit Intel or AMD Windows PC, extract the ZIP and double-click **Orvlet-Setup.exe**. The first installation downloads about 482 MB from GitHub and Google's Chromium snapshot service. Setup verifies the files and adds Orvlet to the Start menu for the current user. Allow about 2 GB of free disk space during installation. The app can subsequently start offline. Both Windows packages are unsigned.

For an offline installation, unzip the entire `Orvlet-Windows-x64.zip` on a 64-bit Intel or AMD Windows PC. Open **Orvlet.exe** inside the **Orvlet** folder. The portable build includes Chromium.

Press **Alt+Space** to add a task. If registration fails, Orvlet tries **Ctrl+Alt+Space**. Right-click the notification-area icon to see the active shortcut beside **Ask Orvlet**, or click the icon to open the input. Closing the main window keeps timers and playback running. To exit, choose **Quit Orvlet** from the icon menu.

| Try this | What you can do on the card |
| --- | --- |
| Set a timer for 25 minutes | Pause, resume, restart or pick a preset. Open the card to see its history. |
| Weather in Hong Kong | See the latest reading and forecast, refresh, or open the source. |
| Split HK$360 between four people | Edit the total, currency or headcount. |
| Convert 100 USD to HKD | Change the amount locally or refresh the dated reference rate from Frankfurter. |
| Play quiet jazz | Choose a track in the Orvlet source window and control playback from the card. **Open audio file** plays a file on your PC. |
| Hong Kong time | Check the clock or choose another time zone. |
| Note: collect my parcel | Edit the saved text. |
| Open example.org and read the main heading | Run browser steps in Orvlet's own Chromium window. Open the source to inspect the page or finish a sign-in. |
| Orvlet calendar: 2027-03-12 14:00-15:00 Design review | Save an event on this PC. Edit the original, read back its details or export an iCalendar file. |

The compact task strip stays at the screen edge. Click a task to open its card, pin it to keep it open beside the command field, or choose **All tasks** to see the shelf. Change the strip direction and number of visible tasks under **Settings → Appearance**.

Click a card to edit it. Double-click it to open its source or original request. In a browser task, ask “go back” or “go forward” to move through that source window's history. Inside the source window, press **Alt+Left** or **Alt+Right**, or right-click the page and choose **Back** or **Forward**. Drag a row to reorder it. To put a task away for later, right-click it and choose **Archive task**. Ask Orvlet to restore it by name or choose it under **Settings → Data → Archived tasks**. It returns with its saved card and conversation.

For a personal Outlook appointment, ask for the event using its calendar name. A configured classic Outlook profile works directly. For new Outlook or Outlook.com, connect a Microsoft account under **Settings → Access → Microsoft Calendar** using a public Microsoft Entra application ID. Removing a card keeps the event in its original calendar. [Windows calendar setup](calendar-setup.md)

Continue an existing task to use its saved conversation and relevant requirements across restarts. Under **Settings → Data → Review memory**, inspect conversations and website experience, forget an entry or clear stored memory.

## Browser extensions

1. Download and unzip the publisher's Chrome Manifest V3 extension. For AdGuard, use the Chrome MV3 build from its publisher. [AdGuard releases](https://github.com/AdguardTeam/AdguardBrowserExtension/releases)
2. Open **Settings → General → Browser extensions → Install extension…** and select the directory containing `manifest.json`.
3. Review the requested website and API permissions, then choose **Install**. Use the extension's checkbox to enable or disable it, **Options** to open its settings and **Remove** to uninstall it.

Web links, browser tasks, online players and extension settings open in Orvlet’s built-in Chromium panel. Press **Ctrl+L** to enter a web address. Use the panel toolbar to go back, go forward, reload or explicitly open the current address in your default browser. Close the panel to return to your tasks. Installing or disabling an extension keeps the current page and its history. Existing Chromium profiles and installed extensions carry over. People upgrading from the previous Electron-only browsing session may need to sign in to websites again.

## Connect a model

Open **Settings → Models**. Choose GPT or a custom connection, enter the model ID and credentials, and use **Test connection**. You can save multiple named connections. Custom endpoints support Responses, Chat Completions and Messages. Use HTTPS for a remote service or HTTP for a model running on localhost.

For fast request routing, enter a separate official OpenAI key for **GPT Decisions**, or reuse the main model's key when its endpoint is the official OpenAI API. You can keep another provider as the main model. If the routing key is missing, the service fails or its answer is uncertain, Orvlet uses the existing request planner. Windows requires no Jev setup.

Try “Make a reading time calculator for 60 pages at 20 pages per hour.” The model defines the inputs and formula. Change either number to recalculate locally. A generated workspace can also contain buttons, lists, tables and charts. Repeat a saved calculator or workspace request to start a fresh instance. Manage these saved designs under **Settings → Data**.

Use the attachment button in the command field to select a supported UTF-8 text file. Ask Orvlet to transform it into a text, Markdown, CSV or JSON file. Double-click the resulting card to open the verified output in Orvlet.

## Local data

Orvlet stores cards, task memory, on-device calendar events, selected audio paths and its browser profile under `%APPDATA%\Orvlet`. Windows data protection encrypts saved API keys and the Microsoft calendar refresh token. Changing the model endpoint clears its saved key association. Currency quotes use Frankfurter, and web and music cards connect to their selected source. The configured model can receive the current request, relevant task memory and page information needed for a browser action. [Privacy details](../PRIVACY.md)

## Build and check

Use Python 3.11 or newer and Node.js 22.13 or newer with npm, and Go 1.22 or newer. Run both commands from the repository root in PowerShell.

```powershell
python Windows/build.py build
python scripts/check.py --windows
```

The build writes `dist/Orvlet-Windows-x64.zip`. To create the small shareable installer, install Go 1.22 or newer and run `python Windows/build.py online`. This verifies the installed files against the portable ZIP and produces `dist/Orvlet-Windows-x64-Setup.zip`. It verifies pinned Electron and Chromium runtime checksums and packages only the application files in the release list. The checks launch that executable with an isolated profile and a local Manifest V3 network-blocking fixture. Set `ORVLET_TEST_ADGUARD_DIR` to an unpacked publisher copy to exercise AdGuard against the same local request. Screenshots and the desktop report are under `.local/checks/windows-*`.

On an Apple silicon Mac, build with `python3 scripts/build_workspace.py python3 Windows/build.py build`. Run `python3 scripts/check.py --windows` to exercise the files from the Windows ZIP in the matching macOS Electron and Chromium runtimes. Pass `--runtime-cache DIRECTORY` to reuse downloaded runtime archives.

[Windows 与 macOS 本地体验回归](PARITY.zh-CN.md)

The portable calendar tests write and reopen real on-device events. Microsoft Graph tests use simulated account and event responses. Windows runs the PowerShell syntax check. The optional classic Outlook integration test needs a disposable Outlook profile and uses a temporary calendar store. [Calendar test setup](calendar-setup.md)

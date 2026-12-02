# Use a Windows calendar

**Classic Outlook.** Configure a classic Outlook profile on the PC. In Orvlet, ask “Add a meeting named Design review on 12 March 2027 from 2 to 3 pm.” Include a calendar name when you want a specific writable calendar. Orvlet creates a personal appointment and reads its saved details back. Opening the source reads the original event again. Editing a shared or recurring Outlook meeting requires Outlook.

**New Outlook or Outlook.com.** Connect the Microsoft account that owns the calendar through Microsoft Graph. With a connected account, Orvlet uses that account for new Outlook events.

1. In the Microsoft Entra admin center, register a public desktop application. Orvlet signs in through Microsoft's `common` authority. Choose **Accounts in any organizational directory** for work accounts, or **Accounts in any organizational directory and personal Microsoft accounts** to include Outlook.com.
2. Under **Authentication**, enable **Allow public client flows**. Under **API permissions**, add Microsoft Graph **delegated** permission **Calendars.ReadWrite**. Your organization may require admin consent.
3. Under **Overview**, copy the **Application (client) ID**. In Orvlet Settings, expand **Microsoft Calendar**, paste the ID, and choose **Connect calendar**.
4. Open the Microsoft sign-in address shown in Orvlet. Enter the displayed code and consent to the requested calendar and offline access. Orvlet reports when the connection is ready.

The client ID identifies the public desktop application. Windows protects the saved refresh token. **Disconnect** removes the connection from Orvlet. To revoke the application's consent, use your Microsoft account or organization's permissions page. [Microsoft device authorization](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code) · [Microsoft Graph event creation and permissions](https://learn.microsoft.com/en-us/graph/api/user-post-events?view=graph-rest-1.0)

**On-device calendar.** Choose the calendar named **Orvlet** to keep an event on the PC. An offline example is `Orvlet calendar: 2027-03-12 14:00-15:00 Design review`. Expand the card to change the event or choose **Export .ics** to share an iCalendar file. Removing the task card leaves the original event in its calendar.

## Check classic Outlook on a test PC

Create and select an empty classic Outlook test profile with a name beginning with `Orvlet-Test-`. Set `$env:ORVLET_TEST_OUTLOOK_PROFILE` to the exact profile name. From the repository root, run `python scripts/check.py --windows`. The integration test checks the active MAPI profile name, attaches a temporary PST, creates and edits a test appointment in that store, verifies its saved fields and removes the store afterward. Without a matching test profile, the live COM test is skipped. Microsoft Graph tests use an HTTP fixture and require no Microsoft account.

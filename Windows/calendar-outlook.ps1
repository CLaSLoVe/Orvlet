$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$culture = [Globalization.CultureInfo]::InvariantCulture
$pattern = "yyyy-MM-dd'T'HH:mm:ss"

function Stamp([datetime]$date) { return $date.ToString($pattern, $culture) }
function FromStamp([string]$value) { return [datetime]::ParseExact($value, $pattern, $culture) }

function Calendars($folder, $defaultId) {
    if ($folder.DefaultItemType -ne 1) { return }
    [ordered]@{ id = $folder.EntryID; storeId = $folder.StoreID; name = $folder.Name
        path = $folder.FolderPath; provider = 'outlook'; default = ($folder.EntryID -eq $defaultId) }
    foreach ($child in $folder.Folders) { Calendars $child $defaultId }
}

function ReadAppointment($item) {
    if ($null -eq $item -or $item.Class -ne 26) { throw 'The selected calendar appointment is no longer available.' }
    $allDay = [bool]$item.AllDayEvent
    $start = if ($allDay) { Stamp $item.Start } else { Stamp $item.StartUTC }
    $end = if ($allDay) { Stamp $item.End } else { Stamp $item.EndUTC }
    return [ordered]@{ uid = [string]$item.EntryID; storeId = [string]$item.Parent.StoreID
        calendar = [string]$item.Parent.Name; title = [string]$item.Subject; start = $start; end = $end
        allDay = $allDay; body = [string]$item.Body; location = [string]$item.Location
        editable = (!$item.IsRecurring -and $item.MeetingStatus -eq 0 -and $item.Recipients.Count -eq 0) }
}

$failure = 'Classic Outlook is unavailable. Configure a classic Outlook profile, connect Microsoft Calendar in Settings, or choose the Orvlet calendar.'
$writeStarted = $false
try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $profiles = @(Get-ChildItem 'HKCU:\Software\Microsoft\Office\16.0\Outlook\Profiles' -ErrorAction SilentlyContinue)
    if (!$profiles.Count) { throw $failure }
    $outlook = New-Object -ComObject Outlook.Application
    $session = $outlook.GetNamespace('MAPI')
    $default = $session.GetDefaultFolder(9)
    $failure = 'Classic Outlook could not complete this calendar operation. Check the calendar and its permissions.'
    switch ($request.method) {
        'list' {
            $rows = @{}
            foreach ($store in $session.Stores) {
                try { $base = $store.GetDefaultFolder(9) } catch { $base = $null }
                if ($base) {
                    foreach ($folder in @(Calendars $base $default.EntryID)) { $rows[$folder.id] = $folder }
                }
                foreach ($peer in $store.GetRootFolder().Folders) {
                    if ($peer.EntryID -ne $base.EntryID -and $peer.DefaultItemType -eq 1) {
                        foreach ($folder in @(Calendars $peer $default.EntryID)) { $rows[$folder.id] = $folder }
                    }
                }
            }
            $result = @($rows.Values)
        }
        'read' { $result = ReadAppointment ($session.GetItemFromID($request.ref.uid, $request.ref.storeId)) }
        'find' {
            $folder = $session.GetFolderFromID($request.folder.id, $request.folder.storeId)
            $wanted = FromStamp $request.event.start
            if (!$request.event.allDay) { $wanted = [datetime]::SpecifyKind($wanted, [DateTimeKind]::Utc).ToLocalTime() }
            $items = $folder.Items
            $items.Sort('[Start]')
            $items.IncludeRecurrences = $true
            $after = $wanted.Date.ToString('g').Replace("'", "''")
            $before = $wanted.Date.AddDays(1).ToString('g').Replace("'", "''")
            $selection = $items.Restrict("[Start] >= '$after' AND [Start] < '$before'")
            $result = @(foreach ($item in $selection) {
                if ($item.Class -eq 26 -and [bool]$item.AllDayEvent -eq [bool]$request.event.allDay) {
                    $start = if ($item.AllDayEvent) { Stamp $item.Start } else { Stamp $item.StartUTC }
                    if ($start -eq $request.event.start) { ReadAppointment $item }
                }
            })
        }
        'write' {
            if ($request.previous) {
                $item = $session.GetItemFromID($request.previous.uid, $request.previous.storeId)
                $existing = ReadAppointment $item
                if (!$existing.editable) { throw 'Edit this shared or recurring meeting in Outlook.' }
            } else {
                $folder = $session.GetFolderFromID($request.folder.id, $request.folder.storeId)
                $item = $folder.Items.Add(1)
            }
            $item.Subject = $request.event.title
            $item.Body = $request.event.body
            $item.Location = $request.event.location
            $item.AllDayEvent = [bool]$request.event.allDay
            if ($item.AllDayEvent) {
                $item.Start = FromStamp $request.event.start
                $item.End = FromStamp $request.event.end
            } else {
                $item.StartUTC = FromStamp $request.event.start
                $item.EndUTC = FromStamp $request.event.end
            }
            $writeStarted = $true
            $item.Save()
            $result = [ordered]@{ uid = $item.EntryID; storeId = $item.Parent.StoreID }
        }
        default { throw 'Unknown calendar operation.' }
    }
    [Console]::Write((@{ok = $true; result = $result} | ConvertTo-Json -Depth 6 -Compress))
} catch {
    [Console]::Write((@{ok = $false; message = $failure; writeRejected = !$writeStarted} | ConvertTo-Json -Compress))
    exit 1
}

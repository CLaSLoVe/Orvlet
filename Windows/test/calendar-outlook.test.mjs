import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createCalendarService } from '../calendar.mjs';

function powershell(script, extra = {}) {
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return execFileSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop';" + script],
  { windowsHide: true, encoding: 'utf8', timeout: 40000, env: { ...process.env, ...extra } }).trim();
}

test('Windows PowerShell parses the bundled Outlook transport', { skip: process.platform !== 'win32' }, () => {
  powershell(`
    $tokens = $null
    $errors = $null
    [void][Management.Automation.Language.Parser]::ParseFile($env:ORVLET_SMOKE_SCRIPT, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw ($errors | Out-String) }
  `, { ORVLET_SMOKE_SCRIPT: fileURLToPath(new URL('../calendar-outlook.ps1', import.meta.url)) });
});

const disposable = process.env.ORVLET_TEST_OUTLOOK_PROFILE;
// Requires an explicitly selected empty test profile. The only created store is an isolated temp PST.
test('classic Outlook writes and reads an appointment in a disposable PST', {
  skip: process.platform !== 'win32' || !/^Orvlet-Test-[\w-]+$/.test(disposable || ''), timeout: 150000,
}, async t => {
  const folderName = 'Orvlet-Test-' + crypto.randomUUID();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orvlet-outlook-'));
  const pst = path.join(directory, 'orvlet-fixture.pst');
  const env = { ORVLET_SMOKE_PST: pst, ORVLET_SMOKE_FOLDER: folderName };
  const session = `
    $app = New-Object -ComObject Outlook.Application
    $ns = $app.GetNamespace('MAPI')
    if ($ns.CurrentProfileName -cne $env:ORVLET_TEST_OUTLOOK_PROFILE) { throw 'Select the named disposable test profile first.' }
  `;
  t.after(() => {
    powershell(session + `
      $store = @($ns.Stores | Where-Object { $_.FilePath -eq $env:ORVLET_SMOKE_PST })
      if ($store.Count -eq 1) { $ns.RemoveStore($store[0].GetRootFolder()) }
    `, env);
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  powershell(session + `
    $ns.AddStoreEx($env:ORVLET_SMOKE_PST, 2)
    $store = @($ns.Stores | Where-Object { $_.FilePath -eq $env:ORVLET_SMOKE_PST })
    if ($store.Count -ne 1) { throw 'Could not identify the temporary calendar store.' }
    [void]$store[0].GetRootFolder().Folders.Add($env:ORVLET_SMOKE_FOLDER, 9)
  `, env);
  const calendar = createCalendarService(directory);
  const draft = { title: 'Orvlet calendar fixture', calendar: folderName, start: '2029-01-12T14:00',
    end: '2029-01-12T14:45', timeZone: 'Asia/Hong_Kong', location: 'Fixture room', notes: 'Read back native data.' };
  const receipt = await calendar.save(draft);
  assert.equal(receipt.status, 'created');
  assert.equal(receipt.provider, 'outlook');
  assert.equal(receipt.event.start, '2029-01-12T14:00:00');
  assert.equal((await calendar.save(draft)).uid, receipt.uid);
  assert.equal((await calendar.read(receipt)).event.notes, draft.notes);
  const edited = await calendar.save({ ...receipt.event, location: 'Second fixture room' }, { previous: receipt });
  assert.equal(edited.uid, receipt.uid);
  assert.equal(edited.event.location, 'Second fixture room');
});

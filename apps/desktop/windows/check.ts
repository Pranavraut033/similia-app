// Installs the real installer on GitHub's throwaway Windows machine and uses the app in its own window.
//   node check.ts <setup.exe> <folder for pictures>
// The app is the release build, unchanged. Its window is reached through WebView2's own debugging port,
// which a registry setting for this one program opens. The environment variable for it was ignored here.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { handOver, PATIENT, PIN, SECONDS } from './check-phone.ts';

assert.ok(process.env.GITHUB_ACTIONS === 'true' && process.platform === 'win32', 'only for a GitHub Windows machine');
const [setup, shots] = process.argv.slice(2) as [string, string];
mkdirSync(shots, { recursive: true });

const INSTALLED = 'C:\\Program Files\\Similia';
const EXE = `${INSTALLED}\\similia-desktop.exe`;
const DATA = join(process.env.APPDATA!, 'com.similia.desktop');
const BACKUP = join(process.env.USERPROFILE!, 'Documents', 'मेरा बैकअप', 'clinic backup.simb');
const PASSPHRASE = 'invented passphrase';
const DEBUG = 'http://127.0.0.1:9222/json';

const ps = (script: string, env: Record<string, string> = {}): string =>
  execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;${script}`], {
    encoding: 'utf8', timeout: 240_000, env: { ...process.env, ...env },
  }).trim();

const results: string[] = [];
let bad = 0;
async function check(name: string, run: () => unknown): Promise<void> {
  let line: string;
  try {
    const note = await run();
    line = `| ok | ${name} | ${typeof note === 'string' ? note : ''} |`;
  } catch (e) {
    bad++;
    line = `| **FAILED** | ${name} | ${String((e as Error).message).replace(/\s+/g, ' ').slice(0, 900)} |`;
    screen(`failed-${bad}`);
  }
  console.log(line);
  results.push(line);
}

async function until<T>(what: string, seconds: number, get: () => T | Promise<T>): Promise<NonNullable<T>> {
  let last: unknown = '';
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) {
    try {
      const got = await get();
      if (got) return got;
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`waited ${seconds} s: ${what}. ${last}`);
}

/** What the machine's own screen shows. */
function screen(name: string): void {
  try {
    ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing;$b=[Windows.Forms.SystemInformation]::VirtualScreen;
      $i=[Drawing.Bitmap]::new($b.Width,$b.Height);[Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size);$i.Save($env:FILE)`, { FILE: join(shots, `${name}.png`) });
  } catch (e) {
    console.log(`no picture of the screen: ${(e as Error).message.slice(0, 200)}`);
  }
}

// ---- the app's window ----

let socket: WebSocket | null = null;
let next = 0;
const waiting = new Map<number, (m: { result?: any; error?: unknown }) => void>();

function cdp(method: string, params: object = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!socket) return reject(new Error('the window is not open'));
    const id = ++next;
    const late = setTimeout(() => reject(new Error(`${method}: no answer`)), 60_000);
    waiting.set(id, (m) => {
      clearTimeout(late);
      waiting.delete(id);
      if (m.error) reject(new Error(JSON.stringify(m.error)));
      else resolve(m.result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function page<T = any>(expression: string): Promise<T> {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.exception?.value ?? r.exceptionDetails.text);
  return r.result.value as T;
}

/** The same call the screens make (src/api.ts). */
async function call<T = any>(name: string, args: object = {}): Promise<T> {
  const r = await page(`window.__TAURI_INTERNALS__.invoke('call', ${JSON.stringify({ name, args })}).then((ok) => ({ ok }), (e) => ({ e: JSON.stringify(e) }))`);
  if (r.e !== undefined) throw new Error(`${name}: ${r.e}`);
  return r.ok as T;
}

async function picture(name: string): Promise<void> {
  writeFileSync(join(shots, `${name}.png`), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
}

async function start(): Promise<void> {
  ps(`$k='HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments'; New-Item $k -Force | Out-Null;
    New-ItemProperty $k -Name similia-desktop.exe -Value '--remote-debugging-port=9222' -Force | Out-Null`);
  spawn(EXE, [], { detached: true, stdio: 'ignore' }).unref();
  const url = await until('the window and its debugging port', 60, async () => {
    const list = (await (await fetch(DEBUG)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
    return list.find((t) => t.type === 'page' && t.url.includes('tauri.localhost'))?.webSocketDebuggerUrl;
  });
  const ws = new WebSocket(url);
  ws.onmessage = (m) => {
    const d = JSON.parse(String(m.data)) as { id?: number; result?: unknown; error?: unknown };
    if (d.id) waiting.get(d.id)?.(d);
  };
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = () => no(new Error('the debugging port refused'));
  });
  socket = ws;
  await until('text on the page', 30, () => page(`document.getElementById('root')?.innerText.trim().length > 20`));
}

/** Closed the way the X does it. */
async function close(): Promise<void> {
  socket?.close();
  socket = null;
  ps('taskkill /IM similia-desktop.exe; exit 0');
  await until('the app closes', 20, () => ps('@(Get-Process similia-desktop -ErrorAction SilentlyContinue).Count') === '0');
  await until('its WebView2 closes', 20, () => fetch(DEBUG).then(() => false, () => true));
}

const login = () => call('login', { staffId: 'doc1', pin: PIN });
const names = async () => ((await call('patients', { query: '' })).patients as { full_name: string }[]).map((p) => p.full_name).sort();

async function plays(): Promise<string> {
  // Muted: a page may not start sound by itself. The bytes, the decoding and the jump are the same.
  const r = await page(`(async () => {
    const a = new Audio('http://recording.localhost/r1'); a.muted = true;
    const on = (n) => new Promise((ok, no) => { a.addEventListener(n, ok, { once: true }); a.addEventListener('error', () => no(new Error('audio: ' + a.error?.message)), { once: true }); setTimeout(() => no(new Error('no ' + n)), 15000); });
    const from = performance.now(); let w = on('canplay'); a.load(); await w; const ready = Math.round(performance.now() - from);
    w = on('seeked'); a.currentTime = 45; await w; await a.play(); await new Promise((r) => setTimeout(r, 1500)); a.pause();
    return { length: a.duration, at: a.currentTime, ready };
  })()`);
  assert.ok(Math.abs(r.length - SECONDS) < 0.1 && r.at > 45.5 && r.at < 48, JSON.stringify(r));
  return `ready after ${r.ready} ms, jumped to 0:45 and went on; muted`;
}

const firewallRules = () =>
  JSON.parse(ps(`ConvertTo-Json -Compress @(Get-NetFirewallRule -DisplayName 'Similia*' -ErrorAction SilentlyContinue | ForEach-Object { $p=$_|Get-NetFirewallPortFilter; $a=$_|Get-NetFirewallApplicationFilter;
    @($_.DisplayName,"$($_.Direction)","$($_.Action)","$($_.Enabled)","$($_.Profile)",$p.Protocol,$p.LocalPort,$a.Program) -join '|' })`) || '[]') as string[];

const install = () => ps(`$p=Start-Process $env:SETUP -ArgumentList '/S' -Wait -PassThru; if($p.ExitCode){throw "exit code $($p.ExitCode)"}`, { SETUP: setup });

// ---- the checks ----

/** Everything else needs the window, so without it the run stops here and says what WebView2 was started with. */
function stop(): void {
  console.log(ps(`Get-CimInstance Win32_Process -Filter "name='msedgewebview2.exe'" | Select-Object -First 1 -ExpandProperty CommandLine`));
  process.exit(1);
}

await check('Silent install', () => {
  const from = Date.now();
  install();
  assert.ok(existsSync(EXE) && existsSync(`${INSTALLED}\\resources\\books.db`), 'files are missing');
  return `${Math.round((Date.now() - from) / 1000)} s`;
});
await check('Opens in its own window, empty, with its books and its sync running', async () => {
  await start();
  const s = await call('status');
  assert.deepEqual([s.stage, s.books], ['new', true], JSON.stringify(s));
  assert.equal((await call('hub_seen')).error, null);
  await sleep(1500);
  screen('1-first-start-screen');
  await picture('1-first-start');
  return page(`document.title + ', WebView2 ' + navigator.userAgent.match(/Edg\\/([\\d.]+)/)?.[1]`);
});
if (bad) stop();
await check('Firewall: one rule for TCP 47821 and one for finding the computer, Domain and Private only', () => {
  assert.deepEqual(firewallRules().sort(), [
    `Similia discovery|Inbound|Allow|True|Domain, Private|UDP|5353|${EXE}`,
    `Similia sync|Inbound|Allow|True|Domain, Private|TCP|47821|${EXE}`,
  ]);
});
await check("A stand-in phone hands over its clinic and a recording, over the computer's network address", async () => {
  const code = await call('setup_code');
  assert.ok(!code.host.startsWith('127.'), code.host);
  await handOver(code.payloadJson);
  assert.equal((await call('status')).stage, 'ready');
  await cdp('Page.reload');
  await until('the sign-in page', 20, () => page(`document.body.innerText.includes('Sample Clinic')`));
  await picture('2-sign-in');
});
await check('The PIN works, the patient is there, the books are searched', async () => {
  await login();
  assert.deepEqual(await names(), [PATIENT]);
  assert.ok((await call('book_search', { query: 'restlessness' })).length > 0, 'the books find nothing');
});
await check('The recording plays and jumps', plays);
await check('The app can read its own firewall rule', async () => {
  const seen: string[] = await call('network');
  const category = ps(`(Get-NetConnectionProfile).NetworkCategory -join ','`);
  assert.deepEqual(seen, category.includes('Public') ? ['public'] : [], `${JSON.stringify(seen)} on ${category}`);
  return `this machine's network: ${category}`;
});
await check('Key in Windows Credential Manager, and the database is encrypted', () => {
  assert.match(ps('cmdkey /list | Out-String'), /com\.similia\.desktop/);
  const head = Buffer.alloc(16);
  const file = openSync(join(DATA, 'similia.db'), 'r');
  readSync(file, head);
  closeSync(file);
  assert.ok(!head.toString('latin1').startsWith('SQLite'), 'not encrypted');
});
await check('Closed and opened again: the key survived', async () => {
  await close();
  await start();
  await login();
  assert.deepEqual(await names(), [PATIENT]);
});
await check('Backup into a folder with a space and Hindi letters', async () => {
  mkdirSync(dirname(BACKUP), { recursive: true });
  return `${(await call('backup_make', { path: BACKUP, passphrase: PASSPHRASE })).bytes} bytes`;
});
await check('Restore while the app is open', async () => {
  await call('patient_save', { set: { full_name: 'Added Later', dob_or_age: '30', sex: 'male' } });
  assert.deepEqual(await names(), ['Added Later', PATIENT]);
  assert.equal((await call('restore', { path: BACKUP, passphrase: PASSPHRASE })).resetAdminPin, false);
  await login();
  assert.deepEqual(await names(), [PATIENT]);
  for (const left of ['restore-work', 'restore-ready']) assert.ok(!existsSync(join(DATA, left)), left);
  return plays();
});
await check('The restored records open after another restart', async () => {
  await close();
  await start();
  await login();
  assert.deepEqual(await names(), [PATIENT]);
});
await check('The signed-in page is not wider than its window at 100%, 125% and 150%', async () => {
  await cdp('Page.reload');
  await until('the day', 20, () => page(`!!document.querySelector('nav')`));
  for (const [width, height, scale] of [[1280, 820, 1], [1093, 560, 1.25], [1280, 660, 1.5], [911, 560, 1.5]] as const) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
    await sleep(700);
    await picture(`3-today-${width}x${height}-at-${scale * 100}`);
    assert.ok(await page('document.documentElement.scrollWidth <= innerWidth'), `${width} at ${scale}`);
  }
  await cdp('Emulation.clearDeviceMetricsOverride');
  await sleep(500);
  screen('4-signed-in-screen');
});
await check('Uninstall: program and firewall rules gone, records and key kept', async () => {
  await close();
  ps(`Start-Process "${INSTALLED}\\uninstall.exe" -ArgumentList '/S' -Wait`);
  await until('the program folder goes', 60, () => !existsSync(INSTALLED));
  await until('the firewall rules go', 30, () => firewallRules().length === 0);
  const listed = ps(`@(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -eq 'Similia' }).Count`);
  assert.equal(listed, '0', 'still in the list of apps');
  assert.ok(existsSync(join(DATA, 'similia.db')), 'the records are gone');
  assert.match(ps('cmdkey /list | Out-String'), /com\.similia\.desktop/);
});
await check('Installed again: the same records open', async () => {
  install();
  await start();
  await login();
  assert.deepEqual(await names(), [PATIENT]);
  await close();
});

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| | Check | |\n|---|---|---|\n${results.join('\n')}\n`);
console.log(`${results.length - bad} of ${results.length} ok`);
process.exit(bad ? 1 : 0);

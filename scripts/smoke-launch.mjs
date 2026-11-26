// Windows launch smoke test: starts the packaged portable exe and checks a
// real LiteBox window appears. Prints diagnostics for CI logs.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseProcessList, hasLiteBoxWindow } from './smoke-detect.mjs';

// Absolute system paths: never resolve OS commands through PATH.
const sysRoot = process.env.SystemRoot ?? String.raw`C:\Windows`;
const POWERSHELL = join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const TASKKILL = join(sysRoot, 'System32', 'taskkill.exe');

if (process.platform !== 'win32') { console.log('smoke: skipped (not Windows)'); process.exit(0); }
const dist = resolve('dist');
console.log('dist:', readdirSync(dist).join(', '));
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const exe = join(dist, `LiteBox-Portable-${version}.exe`);
const out = spawn(exe, [], { cwd: dist, env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
out.stdout.on('data', (d) => (log += d));
out.stderr.on('data', (d) => (log += d));
let exited = null;
out.on('exit', (c) => (exited = c));
await new Promise((r) => setTimeout(r, 30000));
console.log('launcher exited:', exited);
const ps = spawnSync(POWERSHELL, ['-NoProfile', '-Command',
  "Get-Process | Where-Object { $_.ProcessName -like 'LiteBox*' -or $_.ProcessName -like 'electron*' } | Select-Object ProcessName,Id,MainWindowTitle | ConvertTo-Json -Compress"], { encoding: 'utf8' });
console.log(ps.stdout);
const procs = parseProcessList(ps.stdout);
console.log('--- app output ---\n' + log);
const data = join(dist, 'LiteBox-Data');
console.log('data dir:', existsSync(data) ? readdirSync(data).join(', ') : 'MISSING');
const sl = join(data, 'litebox-startup.log');
console.log('startup log:\n' + (existsSync(sl) ? readFileSync(sl, 'utf8') : 'MISSING'));
const crash = join(data, 'config.json');
if (existsSync(crash)) console.log('config.json present, bytes:', readFileSync(crash).length);
const ev = spawnSync(POWERSHELL, ['-NoProfile', '-Command',
  "Get-WinEvent -FilterHashtable @{LogName='Application'; StartTime=(Get-Date).AddMinutes(-10)} -ErrorAction SilentlyContinue | Where-Object { $_.Message -match 'LiteBox' } | Select-Object -First 3 | Format-List TimeCreated,Message | Out-String -Width 200"], { encoding: 'utf8' });
console.log('events:', ev.stdout);
const ok = hasLiteBoxWindow(procs);
spawnSync(TASKKILL, ['/F', '/IM', 'LiteBox.exe', '/T']);
if (!ok) { console.error('SMOKE FAIL: no LiteBox window detected'); process.exit(1); }
console.log('SMOKE OK');

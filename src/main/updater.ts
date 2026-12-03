import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { app, type Session } from 'electron';
import type { UpdaterState } from '../shared/types';
import { getConfigStore } from './configStore';
import { getPathInfo } from './paths';

const RELEASES_LATEST_API = 'https://api.github.com/repos/ctahok/litebox-desktop/releases/latest';
const RELEASES_PAGE_URL = 'https://github.com/ctahok/litebox-desktop/releases';
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function isNewerSemver(latest: string, current: string): boolean {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) {
      return (a[i] ?? 0) > (b[i] ?? 0);
    }
  }
  return false;
}

export function parseSha256Sums(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
    if (match) {
      map.set(match[2].trim(), match[1].toLowerCase());
    }
  }
  return map;
}

export async function verifySha256(filePath: string, expectedHex: string): Promise<boolean> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve());
    stream.on('error', reject);
  });
  return hash.digest('hex').toLowerCase() === expectedHex.toLowerCase();
}

interface ReleaseAsset {
  name?: string;
  browser_download_url?: string;
}

interface ReleasePayload {
  tag_name?: string;
  html_url?: string;
  assets?: ReleaseAsset[];
}

/**
 * Security & Chromium patch updater.
 *
 * Downloads the latest LiteBox release (which carries updated Electron/Chromium
 * binaries), verifies its SHA-256 checksum against SHA256SUMS.txt, and keeps
 * it ready for a user-approved restart.
 */
export class UpdaterManager extends EventEmitter {
  private state: UpdaterState;
  private downloadedFilePath: string | null = null;
  private inFlight = false;
  private timer: NodeJS.Timeout | null = null;
  private bootTimer: NodeJS.Timeout | null = null;

  constructor(private readonly session: Pick<Session, 'fetch'>) {
    super();
    this.state = {
      phase: 'idle',
      currentVersion: app.getVersion(),
      chromiumVersion: process.versions.chrome ?? 'unknown',
    };
  }

  getState(): UpdaterState {
    return this.state;
  }

  private setState(patch: Partial<UpdaterState>): void {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.state);
  }

  startAutoCheckSchedule(): void {
    if (this.bootTimer || this.timer) {
      return;
    }
    this.bootTimer = setTimeout(() => {
      if (getConfigStore().getConfig().updates?.autoUpdate !== false) {
        void this.checkAndDownload();
      }
    }, 30_000);
    this.timer = setInterval(() => {
      if (getConfigStore().getConfig().updates?.autoUpdate !== false) {
        void this.checkAndDownload();
      }
    }, CHECK_INTERVAL_MS);
  }

  stop(): void {
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async checkAndDownload(): Promise<UpdaterState> {
    if (this.inFlight) {
      return this.state;
    }
    if (this.state.phase === 'ready' && this.downloadedFilePath && existsSync(this.downloadedFilePath)) {
      return this.state;
    }
    this.inFlight = true;
    const currentVersion = app.getVersion();
    this.setState({
      phase: 'checking',
      currentVersion,
      error: undefined,
      progressPercent: undefined,
    });

    try {
      const response = await this.session.fetch(RELEASES_LATEST_API, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `LiteBox/${currentVersion}`,
        },
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) {
        this.setState({ phase: 'error', error: `HTTP ${response.status}` });
        return this.state;
      }
      const data = (await response.json()) as ReleasePayload;
      const latestVersion = String(data.tag_name ?? '').replace(/^v/i, '');
      const releaseUrl =
        typeof data.html_url === 'string' && /^https?:\/\//i.test(data.html_url)
          ? data.html_url
          : RELEASES_PAGE_URL;

      getConfigStore().updateConfig({
        updates: { lastCheckedAt: new Date().toISOString() },
      });

      if (!latestVersion || !isNewerSemver(latestVersion, currentVersion)) {
        this.setState({
          phase: 'up-to-date',
          latestVersion: latestVersion || currentVersion,
          releaseUrl,
        });
        return this.state;
      }

      const { isPortable } = getPathInfo();
      const targetName = isPortable
        ? `LiteBox-Portable-${latestVersion}.exe`
        : `LiteBox-Setup-${latestVersion}.exe`;
      const assets = Array.isArray(data.assets) ? data.assets : [];
      const exeAsset = assets.find((a) => a.name === targetName);
      const sumsAsset = assets.find((a) => a.name === 'SHA256SUMS.txt');

      if (!exeAsset?.browser_download_url || !sumsAsset?.browser_download_url) {
        this.setState({
          phase: 'error',
          latestVersion,
          releaseUrl,
          error: `Release v${latestVersion} is missing ${targetName} or SHA256SUMS.txt.`,
        });
        return this.state;
      }

      this.setState({ phase: 'downloading', latestVersion, releaseUrl, progressPercent: 0 });

      const sumsRes = await this.session.fetch(sumsAsset.browser_download_url, {
        headers: { 'User-Agent': `LiteBox/${currentVersion}` },
        signal: AbortSignal.timeout(8_000),
      });
      if (!sumsRes.ok) {
        this.setState({ phase: 'error', error: `Failed to fetch SHA256SUMS.txt (HTTP ${sumsRes.status}).` });
        return this.state;
      }
      const sumsMap = parseSha256Sums(await sumsRes.text());
      const expectedSha = sumsMap.get(targetName);
      if (!expectedSha) {
        this.setState({ phase: 'error', error: `No checksum entry found for ${targetName}.` });
        return this.state;
      }

      const exeRes = await this.session.fetch(exeAsset.browser_download_url, {
        headers: { 'User-Agent': `LiteBox/${currentVersion}` },
        signal: AbortSignal.timeout(120_000),
      });
      if (!exeRes.ok || !exeRes.body) {
        this.setState({ phase: 'error', error: `Download failed (HTTP ${exeRes.status}).` });
        return this.state;
      }

      const destPath = join(app.getPath('temp'), targetName);
      const totalBytes = Number(exeRes.headers.get('content-length') ?? 0);
      let receivedBytes = 0;

      const bodyStream = Readable.fromWeb(exeRes.body as unknown as import('node:stream/web').ReadableStream);
      bodyStream.on('data', (chunk: Buffer) => {
        receivedBytes += chunk.length;
        if (totalBytes > 0) {
          const pct = Math.min(99, Math.round((receivedBytes / totalBytes) * 100));
          if (pct !== this.state.progressPercent) {
            this.setState({ progressPercent: pct });
          }
        }
      });

      await pipeline(bodyStream, createWriteStream(destPath));
      const verified = await verifySha256(destPath, expectedSha);
      if (!verified) {
        rmSync(destPath, { force: true });
        this.setState({ phase: 'error', error: 'Downloaded file failed SHA-256 verification.' });
        return this.state;
      }

      this.downloadedFilePath = destPath;
      this.setState({
        phase: 'ready',
        latestVersion,
        releaseUrl,
        progressPercent: 100,
      });
      return this.state;
    } catch (err) {
      this.setState({
        phase: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
      return this.state;
    } finally {
      this.inFlight = false;
    }
  }

  applyAndRestart(): void {
    const filePath = this.downloadedFilePath;
    if (!filePath || !existsSync(filePath)) {
      return;
    }
    const { isPortable } = getPathInfo();
    if (!isPortable) {
      const child = spawn(filePath, [], { detached: true, stdio: 'ignore' });
      child.unref();
      app.quit();
      return;
    }

    const currentExe = process.env['PORTABLE_EXECUTABLE_FILE'] || process.execPath;
    const scriptPath = join(app.getPath('temp'), 'litebox-portable-update.ps1');
    const escapedSrc = filePath.replaceAll("'", "''");
    const escapedDst = currentExe.replaceAll("'", "''");
    const script = [
      `$pidToWait = ${process.pid}`,
      `while (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 300 }`,
      `Copy-Item -LiteralPath '${escapedSrc}' -Destination '${escapedDst}' -Force`,
      `Remove-Item -LiteralPath '${escapedSrc}' -Force -ErrorAction SilentlyContinue`,
      `Start-Process -FilePath '${escapedDst}'`,
    ].join('\r\n');
    writeFileSync(scriptPath, script, 'utf8');

    const sysRoot = process.env['SystemRoot'] ?? String.raw`C:\Windows`;
    const psExe = join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(psExe, ['-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    app.quit();
  }
}

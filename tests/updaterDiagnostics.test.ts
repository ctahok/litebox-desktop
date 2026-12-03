import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from 'electron';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getVersion: () => '0.1.2',
    getPath: () => tempDir,
  },
}));

vi.mock('../src/main/configStore', () => ({
  getConfigStore: () => ({ updateConfig: vi.fn() }),
}));

vi.mock('../src/main/paths', () => ({
  getPathInfo: () => ({ isPortable: true, dataPath: tempDir }),
}));

import { isNewerSemver, parseSha256Sums, UpdaterManager, verifySha256 } from '../src/main/updater';
import { formatDiagnosticReport, trimStartupLog } from '../src/main/diagnostics';
import type { DiagnosticBundle } from '../src/shared/types';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'litebox-upd-diag-'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(tempDir, { recursive: true, force: true });
});

describe('updater helpers', () => {
  it('compares semver strings accurately', () => {
    expect(isNewerSemver('0.1.3', '0.1.2')).toBe(true);
    expect(isNewerSemver('v0.2.0', '0.1.9')).toBe(true);
    expect(isNewerSemver('1.0.0', '0.9.9')).toBe(true);
    expect(isNewerSemver('0.1.2', '0.1.2')).toBe(false);
    expect(isNewerSemver('0.1.1', '0.1.2')).toBe(false);
  });

  it('parses SHA256SUMS.txt entries', () => {
    const sums = parseSha256Sums(
      `${'a'.repeat(64)}  LiteBox-Setup-0.1.3.exe\n${'b'.repeat(64)} *LiteBox-Portable-0.1.3.exe\n`,
    );
    expect(sums.get('LiteBox-Setup-0.1.3.exe')).toBe('a'.repeat(64));
    expect(sums.get('LiteBox-Portable-0.1.3.exe')).toBe('b'.repeat(64));
  });

  it('verifies file SHA-256 checksums', async () => {
    const file = join(tempDir, 'payload.bin');
    writeFileSync(file, 'hello-litebox', 'utf8');
    const expected = createHash('sha256').update('hello-litebox').digest('hex');
    expect(await verifySha256(file, expected)).toBe(true);
    expect(await verifySha256(file, '0'.repeat(64))).toBe(false);
  });

  it('uses the shared session to download and verify GitHub release assets', async () => {
    const executable = Buffer.from('litebox-update');
    const checksum = createHash('sha256').update(executable).digest('hex');
    const fetchMock = vi
      .fn<Session['fetch']>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tag_name: 'v0.1.3',
            html_url: 'https://github.com/ctahok/litebox-desktop/releases/tag/v0.1.3',
            assets: [
              {
                name: 'LiteBox-Portable-0.1.3.exe',
                browser_download_url: 'https://github.com/ctahok/litebox-desktop/releases/download/v0.1.3/LiteBox-Portable-0.1.3.exe',
              },
              {
                name: 'SHA256SUMS.txt',
                browser_download_url: 'https://github.com/ctahok/litebox-desktop/releases/download/v0.1.3/SHA256SUMS.txt',
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(`${checksum}  LiteBox-Portable-0.1.3.exe\n`, { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(executable, {
          status: 200,
          headers: { 'content-length': String(executable.length) },
        }),
      );

    const state = await new UpdaterManager({ fetch: fetchMock }).checkAndDownload();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(state.phase).toBe('ready');
    expect(state.latestVersion).toBe('0.1.3');
  });
});

describe('diagnostics helpers', () => {
  it('trims startup logs to maxLines', () => {
    const logPath = join(tempDir, 'litebox-startup.log');
    const lines = Array.from({ length: 50 }, (_, i) => `line-${i}`);
    writeFileSync(logPath, lines.join('\n'), 'utf8');
    trimStartupLog(logPath, 10);
    const trimmed = readFileSync(logPath, 'utf8').split('\n');
    expect(trimmed).toHaveLength(10);
    expect(trimmed[0]).toBe('line-40');
    expect(trimmed[9]).toBe('line-49');
  });

  it('formats a sanitized offline diagnostic report', () => {
    const bundle: DiagnosticBundle = {
      generatedAt: '2026-12-02T18:00:00.000Z',
      appVersion: '0.1.2',
      electronVersion: '45.5.0',
      chromiumVersion: '146.0.0.0',
      nodeVersion: '22.0.0',
      os: 'win32 10.0.26200 (x64)',
      isPortable: false,
      proxyStatus: 'PROXY_ACTIVE',
      serviceCount: 2,
      blockWebRtcNonProxiedUdp: true,
      doNotDisturb: false,
      startupLogTail: 'start v0.1.2',
      crashDumps: [{ name: 'crash-1.dmp', sizeBytes: 1024, mtimeIso: '2026-12-02T17:00:00.000Z' }],
      crashDumpsDir: '/tmp/crashes',
    };
    const report = formatDiagnosticReport(bundle, {
      category: 'crash',
      title: 'Renderer exited',
      description: 'Happened on wake',
      includeLogs: true,
      includeCrashInfo: true,
      includeSystemInfo: true,
    });
    expect(report).toContain('# LiteBox CRASH Report');
    expect(report).toContain('Chromium: 146.0.0.0');
    expect(report).toContain('crash-1.dmp (1024 bytes');
    expect(report).toContain('start v0.1.2');
  });
});

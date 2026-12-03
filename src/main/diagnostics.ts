import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { release, arch } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import type { CrashDumpEntry, DiagnosticBundle, FeedbackInput, ProxyStatus } from '../shared/types';
import { getConfigStore } from './configStore';
import { getPathInfo } from './paths';

const MAX_LOG_LINES = 1000;
const TAIL_LINES = 150;

/** Keeps litebox-startup.log bounded so diagnostics stay fast and compact. */
export function trimStartupLog(logPath: string, maxLines = MAX_LOG_LINES): void {
  try {
    if (!existsSync(logPath)) {
      return;
    }
    const lines = readFileSync(logPath, 'utf8').split(/\r?\n/);
    if (lines.length > maxLines) {
      writeFileSync(logPath, lines.slice(-maxLines).join('\n'), 'utf8');
    }
  } catch {
    // Non-fatal.
  }
}

export function readLogTail(logPath: string, tailLines = TAIL_LINES): string {
  try {
    if (!existsSync(logPath)) {
      return '(no startup log found)';
    }
    const lines = readFileSync(logPath, 'utf8').trimEnd().split(/\r?\n/);
    return lines.slice(-tailLines).join('\n');
  } catch (err) {
    return `(failed to read startup log: ${err instanceof Error ? err.message : String(err)})`;
  }
}

export function listCrashDumps(crashDir: string): CrashDumpEntry[] {
  try {
    if (!existsSync(crashDir)) {
      return [];
    }
    return readdirSync(crashDir)
      .filter((name) => name.endsWith('.dmp'))
      .map((name) => {
        const stat = statSync(join(crashDir, name));
        return {
          name,
          sizeBytes: stat.size,
          mtimeIso: stat.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.mtimeIso.localeCompare(a.mtimeIso))
      .slice(0, 10);
  } catch {
    return [];
  }
}

export function collectDiagnostics(proxyStatus: ProxyStatus): DiagnosticBundle {
  const { isPortable, dataPath } = getPathInfo();
  const config = getConfigStore().getConfig();
  const crashDumpsDir = app.getPath('crashDumps');
  return {
    generatedAt: new Date().toISOString(),
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron ?? 'unknown',
    chromiumVersion: process.versions.chrome ?? 'unknown',
    nodeVersion: process.versions.node ?? 'unknown',
    os: `${process.platform} ${release()} (${arch()})`,
    isPortable,
    proxyStatus,
    serviceCount: config.services.length,
    blockWebRtcNonProxiedUdp: config.privacy.blockWebRtcNonProxiedUdp,
    doNotDisturb: Boolean(config.privacy.doNotDisturb),
    startupLogTail: readLogTail(join(dataPath, 'litebox-startup.log')),
    crashDumps: listCrashDumps(crashDumpsDir),
    crashDumpsDir,
  };
}

/**
 * Formats a sanitized, offline-ready diagnostic report.
 * Never includes service URLs, proxy hostnames, usernames, or DPAPI secrets.
 */
export function formatDiagnosticReport(bundle: DiagnosticBundle, input: FeedbackInput): string {
  const sections: string[] = [
    `# LiteBox ${input.category.toUpperCase()} Report`,
    `Generated: ${bundle.generatedAt}`,
    `Summary: ${input.title.trim() || '(no summary)'}`,
    '',
    '## Description',
    input.description.trim() || '(no description provided)',
  ];

  if (input.includeSystemInfo) {
    sections.push(
      '',
      '## Environment',
      `- App: LiteBox v${bundle.appVersion} (${bundle.isPortable ? 'Portable' : 'Installed'})`,
      `- Electron: ${bundle.electronVersion}`,
      `- Chromium: ${bundle.chromiumVersion}`,
      `- Node: ${bundle.nodeVersion}`,
      `- OS: ${bundle.os}`,
      `- Proxy Status: ${bundle.proxyStatus}`,
      `- Services Configured: ${bundle.serviceCount}`,
      `- WebRTC UDP Block: ${bundle.blockWebRtcNonProxiedUdp ? 'ON' : 'OFF'}`,
      `- Do Not Disturb: ${bundle.doNotDisturb ? 'ON' : 'OFF'}`,
    );
  }

  if (input.includeCrashInfo) {
    sections.push('', '## Crash Dumps');
    if (bundle.crashDumps.length === 0) {
      sections.push('- None recorded');
    } else {
      for (const dump of bundle.crashDumps) {
        sections.push(`- ${dump.name} (${dump.sizeBytes} bytes, ${dump.mtimeIso})`);
      }
    }
  }

  if (input.includeLogs) {
    sections.push('', '## Startup Log (tail)', '```', bundle.startupLogTail, '```');
  }

  return sections.join('\n') + '\n';
}

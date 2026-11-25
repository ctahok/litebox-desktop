import { app } from 'electron';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';

/**
 * Portable vs. installed storage resolution.
 *
 * Runs synchronously at startup BEFORE app.whenReady(). In true portable
 * mode every byte of app data lives in ./LiteBox-Data beside the
 * executable; nothing touches %APPDATA% or the Windows Registry.
 */

export interface PathInfo {
  isPortable: boolean;
  dataPath: string;
}

let resolved: PathInfo | null = null;

function detectPortableBase(): string | null {
  // 1. electron-builder portable .exe injects PORTABLE_EXECUTABLE_DIR.
  const portableDir = process.env['PORTABLE_EXECUTABLE_DIR'];
  if (portableDir && portableDir.length > 0) {
    return portableDir;
  }
  // 2. portable.flag marker next to the executable (packaged), or in the
  //    project working directory during development (!app.isPackaged).
  const baseDir = app.isPackaged ? dirname(process.execPath) : process.cwd();
  if (existsSync(join(baseDir, 'portable.flag'))) {
    return baseDir;
  }
  return null;
}

/**
 * Detects the storage mode and applies app.setPath('userData', ...) when
 * portable. Must be called before app.whenReady().
 */
export function resolvePaths(): PathInfo {
  if (resolved) {
    return resolved;
  }
  const portableBase = detectPortableBase();
  if (portableBase !== null) {
    const dataPath = join(portableBase, 'LiteBox-Data');
    app.setPath('userData', dataPath);
    resolved = { isPortable: true, dataPath };
  } else {
    resolved = { isPortable: false, dataPath: app.getPath('userData') };
  }
  return resolved;
}

export function getPathInfo(): PathInfo {
  if (!resolved) {
    return resolvePaths();
  }
  return resolved;
}

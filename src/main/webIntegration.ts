import {
  Menu,
  app,
  clipboard,
  shell,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
} from 'electron';
import { basename, resolve, sep } from 'node:path';
import { existsSync } from 'node:fs';

/**
 * Phase 6.1 hardening: external-link guard, download routing, in-page
 * context menu, and load-failure detection for the service views.
 */

export interface LoadFailure {
  serviceId: string;
  reason: string;
  errorCode: number;
  url: string;
}

/** Chromium net error codes that mean "the LiteBox proxy path refused us". */
const PROXY_ERROR_CODES = new Set([
  -111, // ERR_TUNNEL_CONNECTION_FAILED
  -130, // ERR_PROXY_CONNECTION_FAILED
  -135, // ERR_PROXY_AUTH_UNSUPPORTED? (kept for completeness)
]);

export function describeLoadFailure(errorCode: number, errorDescription: string): string {
  if (PROXY_ERROR_CODES.has(errorCode) || /proxy|tunnel/i.test(errorDescription)) {
    return 'KILL_SWITCH_LOCKED: the kill switch or tunnel is blocking this connection.';
  }
  return `Page failed to load (${errorDescription}, code ${errorCode}).`;
}

/** Only http/https may leave the app; everything else is denied. */
export function installWindowOpenGuard(webContents: WebContents): void {
  webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      console.log(`[litebox] external open: ${url}`);
      void shell.openExternal(url);
    } else {
      console.log(`[litebox] blocked window.open scheme: ${url.slice(0, 32)}`);
    }
    return { action: 'deny' };
  });
}

/** Pure template builder so vitest can cover every branch without a display. */
export function buildContextMenuTemplate(
  params: Pick<
    ContextMenuParams,
    | 'editFlags'
    | 'selectionText'
    | 'linkURL'
    | 'srcURL'
    | 'mediaType'
    | 'isEditable'
    | 'dictionarySuggestions'
    | 'misspelledWord'
  >,
  actions: {
    copyLink: (url: string) => void;
    saveImage: (url: string) => void;
    replaceMisspelling: (word: string) => void;
    role: (r: 'cut' | 'copy' | 'paste') => void;
  },
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];

  if (params.isEditable) {
    if (params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
        items.push({
          label: suggestion,
          click: () => actions.replaceMisspelling(suggestion),
        });
      }
      items.push({ type: 'separator' });
    }
    items.push(
      { label: 'Cut', enabled: params.editFlags.canCut, click: () => actions.role('cut') },
      { label: 'Copy', enabled: params.editFlags.canCopy, click: () => actions.role('copy') },
      { label: 'Paste', enabled: params.editFlags.canPaste, click: () => actions.role('paste') },
    );
  } else {
    items.push({
      label: 'Copy',
      enabled: params.selectionText.trim().length > 0,
      click: () => actions.role('copy'),
    });
  }

  if (params.linkURL) {
    items.push({ type: 'separator' }, {
      label: 'Copy Link Address',
      click: () => actions.copyLink(params.linkURL),
    });
  }
  if (params.mediaType === 'image' && params.srcURL) {
    items.push({ type: 'separator' }, {
      label: 'Save Image As...',
      click: () => actions.saveImage(params.srcURL),
    });
  }
  return items;
}

export function installContextMenu(webContents: WebContents): void {
  webContents.on('context-menu', (_event, params) => {
    const template = buildContextMenuTemplate(params, {
      copyLink: (url) => clipboard.writeText(url),
      saveImage: (url) => webContents.session.downloadURL(url),
      replaceMisspelling: (word) => webContents.replaceMisspelling(word),
      role: (r) => {
        if (r === 'cut') webContents.cut();
        else if (r === 'copy') webContents.copy();
        else webContents.paste();
      },
    });
    if (template.length > 0) {
      Menu.buildFromTemplate(template).popup();
    }
  });
}

/** did-fail-load (main frame) + render-process-gone -> KillSwitchOverlay input. */
export function installLoadFailureGuard(
  webContents: WebContents,
  serviceId: string,
  onFailure: (failure: LoadFailure) => void,
  onRecovered: (serviceId: string) => void,
): void {
  webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 /* ERR_ABORTED: normal during reload races */) {
      return;
    }
    onFailure({
      serviceId,
      reason: describeLoadFailure(errorCode, errorDescription),
      errorCode,
      url: validatedURL,
    });
  });
  webContents.on('render-process-gone', (_event, details) => {
    onFailure({
      serviceId,
      reason: `The page process exited (${details.reason}).`,
      errorCode: -9999,
      url: webContents.getURL(),
    });
  });
  webContents.on('did-navigate', () => onRecovered(serviceId));
}

export interface DownloadResult {
  fileName: string;
  savePath: string;
  state: 'completed' | 'interrupted' | 'cancelled';
}

const MAX_DOWNLOAD_NAME = 200;

/**
 * Turns a server-supplied download name into a safe single path segment:
 * drops directory parts (both separators), control characters, trailing
 * dots/spaces (Windows) and reserved names. Linear scan, no regex.
 */
export function sanitizeDownloadName(raw: string): string {
  let lastSep = -1;
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '/' || raw[i] === '\\') {
      lastSep = i;
    }
  }
  const segment = raw.slice(lastSep + 1);
  let cleaned = '';
  for (const ch of segment) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 32 && code !== 127 && ch !== ':' && ch !== '*' && ch !== '?' && ch !== '"' && ch !== '<' && ch !== '>' && ch !== '|') {
      cleaned += ch;
    }
  }
  let end = cleaned.length;
  while (end > 0 && (cleaned[end - 1] === '.' || cleaned[end - 1] === ' ')) {
    end -= 1;
  }
  cleaned = cleaned.slice(0, end).trimStart().slice(0, MAX_DOWNLOAD_NAME);
  return cleaned === '' ? 'download' : cleaned;
}

/** Joins `fileName` under `dir`; falls back to a fixed name if it would escape `dir`. */
export function resolveDownloadPath(dir: string, fileName: string): string {
  const base = resolve(dir);
  const candidate = resolve(base, sanitizeDownloadName(fileName));
  return candidate.startsWith(base + sep) ? candidate : resolve(base, 'download');
}

/** Route all downloads into the user's Downloads folder with unique names. */
export function installDownloadHandler(
  sharedSession: Session,
  onDone: (result: DownloadResult) => void,
): void {
  sharedSession.on('will-download', (_event, item) => {
    const downloadsDir = app.getPath('downloads');
    const fileName = sanitizeDownloadName(item.getFilename());
    let savePath = resolveDownloadPath(downloadsDir, fileName);
    let counter = 1;
    while (existsSync(savePath)) {
      const dot = fileName.lastIndexOf('.');
      const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
      const ext = dot > 0 ? fileName.slice(dot) : '';
      savePath = resolveDownloadPath(downloadsDir, `${stem} (${counter})${ext}`);
      counter += 1;
    }
    item.setSavePath(savePath);
    console.log(`[litebox] download started: ${fileName}`);
    item.once('done', (_e, state) => {
      console.log(`[litebox] download ${state}: ${savePath}`);
      onDone({ fileName: basename(savePath), savePath, state });
    });
  });
}

/* ---------------- permission & privileged-IPC scoping (6.1 hardening) ------ */

/** Permissions an embedded service page may exercise for its OWN origin. */
export const SERVICE_PERMISSIONS = new Set([
  'notifications',
  'media',
  'clipboard-read',
  'clipboard-sanitized-write',
]);

/**
 * A permission request is allowed only when:
 *  - the permission is in SERVICE_PERMISSIONS,
 *  - the requesting frame is a real http(s) page,
 *  - the requesting origin is exactly the configured service origin
 *    (third-party iframes inside a service page are denied).
 */
export function shouldAllowServicePermission(
  serviceOrigin: string | null,
  requestingUrl: string,
  permission: string,
): boolean {
  if (!serviceOrigin || !SERVICE_PERMISSIONS.has(permission)) {
    return false;
  }
  try {
    const url = new URL(requestingUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return false;
    }
    return url.origin === serviceOrigin;
  } catch {
    return false;
  }
}

/**
 * Privileged view IPC (notification forwarding) is accepted only from the
 * service's own frames: main frame or a same-origin subframe of the
 * configured service origin. Anything else (third-party iframe, navigated
 * contents) is ignored.
 */
export function isServiceFrame(
  serviceOrigin: string | null,
  frameUrl: string,
): boolean {
  if (!serviceOrigin) {
    return false;
  }
  try {
    return new URL(frameUrl).origin === serviceOrigin;
  } catch {
    return false;
  }
}

/** Origin of a service URL; null when unparseable. */
export function serviceOriginOf(serviceUrl: string): string | null {
  try {
    const url = new URL(serviceUrl);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

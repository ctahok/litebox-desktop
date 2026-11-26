/**
 * Sub-Phase 6.1/6.2 regression tests: permission scoping, privileged-IPC
 * frame scoping, and the context-menu template builder. All pure functions -
 * no Electron runtime needed (electron import is type-only in the module,
 * but vitest still needs the mock for the value imports it re-exports).
 */
import { resolve, sep } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  clipboard: { writeText: () => undefined },
  shell: { openExternal: () => undefined },
}));

import {
  buildContextMenuTemplate,
  isServiceFrame,
  resolveDownloadPath,
  sanitizeDownloadName,
  serviceOriginOf,
  shouldAllowServicePermission,
} from '../src/main/webIntegration';

const WA = 'https://web.whatsapp.com';
const CUSTOM = 'http://127.0.0.1:11999';

describe('service permission scoping', () => {
  it('allows notifications/media/clipboard for the service own origin', () => {
    for (const p of ['notifications', 'media', 'clipboard-read', 'clipboard-sanitized-write']) {
      expect(shouldAllowServicePermission(WA, `${WA}/`, p)).toBe(true);
    }
  });

  it('denies third-party iframe origins inside a service page', () => {
    expect(shouldAllowServicePermission(WA, 'https://tracker.example.com/pixel', 'media')).toBe(false);
    expect(shouldAllowServicePermission(WA, 'https://web.whatsapp.com.evil.example/', 'notifications')).toBe(false);
  });

  it('denies permissions not on the service allowlist even same-origin', () => {
    for (const p of ['geolocation', 'midi', 'usb', 'serial', 'fullscreen', 'pointerLock', 'openExternal']) {
      expect(shouldAllowServicePermission(WA, `${WA}/`, p)).toBe(false);
    }
  });

  it('applies the same rule to a custom user-added site', () => {
    expect(shouldAllowServicePermission(CUSTOM, `${CUSTOM}/`, 'notifications')).toBe(true);
    expect(shouldAllowServicePermission(CUSTOM, 'https://other.example/', 'notifications')).toBe(false);
  });

  it('denies non-http(s) schemes and unknown contents', () => {
    expect(shouldAllowServicePermission(WA, 'file:///etc/passwd', 'media')).toBe(false);
    expect(shouldAllowServicePermission(null, `${WA}/`, 'media')).toBe(false);
  });
});

describe('privileged IPC frame scoping', () => {
  it('accepts main-frame and same-origin subframe URLs', () => {
    expect(isServiceFrame(WA, `${WA}/`)).toBe(true);
    expect(isServiceFrame(CUSTOM, `${CUSTOM}/frame`)).toBe(true);
  });

  it('rejects cross-origin subframes and garbage', () => {
    expect(isServiceFrame(WA, 'https://tracker.example.com/embed')).toBe(false);
    expect(isServiceFrame(WA, 'about:blank')).toBe(false);
    expect(isServiceFrame(null, `${WA}/`)).toBe(false);
  });

  it('serviceOriginOf extracts http(s) origins only', () => {
    expect(serviceOriginOf('https://web.whatsapp.com/k/')).toBe(WA);
    expect(serviceOriginOf('file:///x')).toBe(null);
    expect(serviceOriginOf('not a url')).toBe(null);
  });
});

describe('context menu template', () => {
  type Params = Parameters<typeof buildContextMenuTemplate>[0];
  const base = ({
    editFlags: { canCut: true, canCopy: true, canPaste: true },
    selectionText: '',
    linkURL: '',
    srcURL: '',
    mediaType: 'none' as const,
    isEditable: false,
    dictionarySuggestions: [] as string[],
    misspelledWord: '',
  }) as unknown as Params;
  const actions = {
    copyLink: () => undefined,
    saveImage: () => undefined,
    replaceMisspelling: () => undefined,
    role: () => undefined,
  };

  it('plain page: Copy present but disabled with no selection', () => {
    const items = buildContextMenuTemplate(base, actions);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ label: 'Copy', enabled: false });
  });

  it('link: adds Copy Link Address', () => {
    const items = buildContextMenuTemplate({ ...base, linkURL: 'https://a.example/x' } as Params, actions);
    expect(items.map((i) => ('label' in i ? i.label : ''))).toContain('Copy Link Address');
  });

  it('image: adds Save Image As', () => {
    const items = buildContextMenuTemplate(
      { ...base, mediaType: 'image', srcURL: 'https://a.example/i.png' } as Params,
      actions,
    );
    expect(items.map((i) => ('label' in i ? i.label : ''))).toContain('Save Image As...');
  });

  it('editable with misspelling: suggestions first, then cut/copy/paste', () => {
    const items = buildContextMenuTemplate(
      { ...base, isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the', 'tea'] } as Params,
      actions,
    );
    const labels = items.map((i) => ('label' in i ? i.label : ''));
    expect(labels.slice(0, 2)).toEqual(['the', 'tea']);
    expect(labels).toEqual(expect.arrayContaining(['Cut', 'Copy', 'Paste']));
  });

  it('selection on a non-editable page enables Copy', () => {
    const items = buildContextMenuTemplate({ ...base, selectionText: 'hi' } as Params, actions);
    expect(items[0]).toMatchObject({ label: 'Copy', enabled: true });
  });
});

describe('download name sanitizing (path traversal guard)', () => {
  it('keeps ordinary names', () => {
    expect(sanitizeDownloadName('report.pdf')).toBe('report.pdf');
    expect(sanitizeDownloadName('my file (1).txt')).toBe('my file (1).txt');
  });

  it('drops directory parts with either separator', () => {
    expect(sanitizeDownloadName('../../Windows/evil.exe')).toBe('evil.exe');
    expect(sanitizeDownloadName('..\\..\\evil.dll')).toBe('evil.dll');
    expect(sanitizeDownloadName('/etc/passwd')).toBe('passwd');
  });

  it('falls back for empty, dot-only and reserved-character names', () => {
    for (const bad of ['', '.', '..', '...', '   ', '../', 'a/..']) {
      expect(sanitizeDownloadName(bad)).toBe('download');
    }
    expect(sanitizeDownloadName('a:b*c?.txt')).toBe('abc.txt');
  });

  it('strips control characters (log and filesystem safe)', () => {
    expect(sanitizeDownloadName('a\nb\r\x00c.txt')).toBe('abc.txt');
  });

  it('caps very long names', () => {
    expect(sanitizeDownloadName('x'.repeat(5000)).length).toBeLessThanOrEqual(200);
  });

  it('never resolves outside the downloads directory', () => {
    for (const hostile of ['../x', '..\\x', '/abs/x', 'C:\\Windows\\x', '....//x']) {
      const p = resolveDownloadPath('/tmp/dl', hostile);
      expect(p.startsWith(resolve('/tmp/dl') + sep)).toBe(true);
    }
  });
});

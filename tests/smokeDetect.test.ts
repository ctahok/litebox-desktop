import { describe, expect, it } from 'vitest';
import { hasLiteBoxWindow, parseProcessList } from '../scripts/smoke-detect.mjs';

describe('smoke launch window detection', () => {
  it('detects a LiteBox process with a LiteBox window (array output)', () => {
    const json = JSON.stringify([
      { ProcessName: 'LiteBox', Id: 1, MainWindowTitle: '' },
      { ProcessName: 'LiteBox', Id: 2, MainWindowTitle: 'LiteBox' },
    ]);
    expect(hasLiteBoxWindow(parseProcessList(json))).toBe(true);
  });

  it('handles single-object output from PowerShell', () => {
    const json = JSON.stringify({ ProcessName: 'LiteBox', Id: 2, MainWindowTitle: 'LiteBox' });
    expect(hasLiteBoxWindow(parseProcessList(json))).toBe(true);
  });

  it('rejects processes without a window (hidden/zombie, the reported failure shape)', () => {
    const json = JSON.stringify([
      { ProcessName: 'LiteBox', Id: 1, MainWindowTitle: '' },
      { ProcessName: 'LiteBox-Portable-0.1.1', Id: 3, MainWindowTitle: '' },
    ]);
    expect(hasLiteBoxWindow(parseProcessList(json))).toBe(false);
  });

  it('rejects another process that merely has a LiteBox title', () => {
    const json = JSON.stringify([{ ProcessName: 'notepad', Id: 9, MainWindowTitle: 'LiteBox' }]);
    expect(hasLiteBoxWindow(parseProcessList(json))).toBe(false);
  });

  it('treats empty, garbage and huge adversarial input safely and quickly', () => {
    expect(parseProcessList('')).toEqual([]);
    expect(parseProcessList('not json')).toEqual([]);
    const started = Date.now();
    const hostile = `${'\n'.repeat(50000)}${' '.repeat(50000)}LiteBox`;
    expect(hasLiteBoxWindow(parseProcessList(hostile))).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

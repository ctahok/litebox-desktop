// Pure helpers for scripts/smoke-launch.mjs (unit-tested in tests/smokeDetect.test.ts).
/** Parses Get-Process | ConvertTo-Json output (object, array, or empty). Linear, no regex. */
export function parseProcessList(text) {
  const trimmed = String(text ?? '').trim();
  if (trimmed === '') return [];
  try {
    const value = JSON.parse(trimmed);
    return Array.isArray(value) ? value : [value];
  } catch {
    return [];
  }
}

/** True when a LiteBox process owns a visible window titled exactly "LiteBox". */
export function hasLiteBoxWindow(procs) {
  return procs.some((p) => typeof p?.ProcessName === 'string' && p.ProcessName.startsWith('LiteBox') && p.MainWindowTitle === 'LiteBox');
}

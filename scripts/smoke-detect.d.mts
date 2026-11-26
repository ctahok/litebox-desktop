export interface ProcInfo {
  ProcessName?: unknown;
  Id?: unknown;
  MainWindowTitle?: unknown;
}
export function parseProcessList(text: unknown): ProcInfo[];
export function hasLiteBoxWindow(procs: ProcInfo[]): boolean;

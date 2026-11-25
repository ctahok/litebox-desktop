import { ChevronRight } from 'lucide-react';
import type { ProxyState } from '../../shared/types';

interface ProxyStatusPillProps {
  state: ProxyState;
  webRtcBlock: boolean;
  /** Left-click: toggle Global Proxy ON/OFF. */
  onToggle(): void;
  /** Right-click / chevron: open the Proxy Manager. */
  onOpenManager(): void;
}

interface Visual {
  dot: string;
  ring: string;
  headline: string;
  /** Compact caption rendered inside the 68px rail; must never clip. */
  caption: string;
}

function visualFor(state: ProxyState): Visual {
  if (state.status === 'KILL_SWITCH_LOCKED') {
    return {
      dot: 'bg-red-500 animate-pulse',
      ring: 'ring-2 ring-red-500/40',
      headline: 'Kill Switch Locked - all traffic blocked',
      caption: 'LOCKED',
    };
  }
  if (state.tunnelState === 'TUNNEL_CONNECTING' || state.tunnelState === 'TUNNEL_RECONNECTING') {
    return {
      dot: 'bg-amber-400 animate-pulse',
      ring: '',
      headline: state.tunnelState === 'TUNNEL_CONNECTING' ? 'SSH Connecting...' : 'SSH Reconnecting...',
      caption: 'SSH…',
    };
  }
  if (state.status === 'PROXY_ACTIVE') {
    return {
      dot: 'bg-emerald-500',
      ring: '',
      headline: 'Proxy / SSH tunnel active',
      caption: state.label.toLowerCase().startsWith('ssh') ? 'TUNNEL' : 'PROXY',
    };
  }
  return { dot: 'bg-neutral-400', ring: '', headline: 'Direct connection', caption: 'DIRECT' };
}

/**
 * Rail-top routing indicator (Sub-Phase 4.1). Gray = Direct, Green =
 * Proxy/SSH active, Amber = SSH (re)connecting, pulsing Red = kill switch.
 */
export default function ProxyStatusPill({
  state,
  webRtcBlock,
  onToggle,
  onOpenManager,
}: ProxyStatusPillProps) {
  const visual = visualFor(state);
  const tooltipLines = [
    visual.headline,
    `Profile: ${state.label}`,
    state.status === 'PROXY_ACTIVE'
      ? `Remote DNS: ON | Kill Switch: ON | WebRTC UDP Block: ${webRtcBlock ? 'ON' : 'OFF'}`
      : null,
    state.error ? `Error: ${state.error}` : null,
    '',
    'Left-click: toggle proxy | Right-click: manage',
  ].filter((line): line is string => line !== null);

  return (
    <div className="flex items-center">
      <button
        type="button"
        onClick={onToggle}
        onContextMenu={(event) => {
          event.preventDefault();
          onOpenManager();
        }}
        title={tooltipLines.join('\n')}
        className={`flex h-10 w-11 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-l-lg bg-neutral-200 transition-colors hover:bg-neutral-300 dark:bg-neutral-800 dark:hover:bg-neutral-700 ${visual.ring}`}
      >
        <span className={`h-2.5 w-2.5 rounded-full ${visual.dot}`} aria-hidden />
        <span
          className="w-full truncate px-0.5 text-center text-[8px] font-semibold tracking-wide text-neutral-600 dark:text-neutral-300"
          aria-hidden
        >
          {visual.caption}
        </span>
        <span className="sr-only">{state.label}</span>
      </button>
      <button
        type="button"
        onClick={onOpenManager}
        title="Open Proxy Manager"
        className="flex h-10 w-4 items-center justify-center rounded-r-lg border-l border-neutral-300 bg-neutral-200 text-neutral-500 transition-colors hover:bg-neutral-300 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-700"
      >
        <ChevronRight className="h-3 w-3" aria-hidden />
      </button>
    </div>
  );
}

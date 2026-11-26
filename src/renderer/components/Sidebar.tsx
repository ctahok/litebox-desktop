import { useState } from 'react';
import {
  Bell,
  BellOff,
  Globe,
  MessageCircle,
  Moon,
  Network,
  Plus,
  Send,
  Settings as SettingsIcon,
  VolumeX,
} from 'lucide-react';
import type { ProxyState, ServiceTab } from '../../shared/types';
import ProxyStatusPill from './ProxyStatusPill';

interface SidebarProps {
  services: ServiceTab[];
  activeServiceId: string | null;
  proxyState: ProxyState;
  webRtcBlock: boolean;
  doNotDisturb: boolean;
  unreadCounts: Record<string, number>;
  onToggleProxy(): void;
  onToggleDnd(): void;
  onSelectService(id: string): void;
  onAddService(): void;
  onOpenProxyManager(): void;
  onOpenSettings(): void;
  onServiceMenu(id: string): void;
  onReorderService(draggedId: string, targetId: string): void;
}

function presetIcon(preset: ServiceTab['preset']) {
  switch (preset) {
    case 'whatsapp':
      return <MessageCircle className="h-5 w-5 text-emerald-500" aria-hidden />;
    case 'telegram':
    case 'telegram-a':
      return <Send className="h-5 w-5 text-sky-500" aria-hidden />;
    default:
      return <Globe className="h-5 w-5 text-neutral-500 dark:text-neutral-300" aria-hidden />;
  }
}

/** Fixed 68px Rambox-style left rail. */
export default function Sidebar({
  services,
  activeServiceId,
  proxyState,
  webRtcBlock,
  doNotDisturb,
  unreadCounts,
  onToggleProxy,
  onToggleDnd,
  onSelectService,
  onAddService,
  onOpenProxyManager,
  onOpenSettings,
  onServiceMenu,
  onReorderService,
}: SidebarProps) {
  const ordered = [...services].sort((a, b) => a.order - b.order);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  return (
    <nav className="flex h-full w-[68px] flex-col items-center border-r border-neutral-200 bg-neutral-50 py-2 dark:border-neutral-800 dark:bg-neutral-900">
      <ProxyStatusPill
        state={proxyState}
        webRtcBlock={webRtcBlock}
        onToggle={onToggleProxy}
        onOpenManager={onOpenProxyManager}
      />

      <div className="mt-3 flex w-full flex-1 flex-col items-center gap-2 overflow-y-auto px-2">
        {ordered.map((service) => {
          const isActive = service.id === activeServiceId;
          return (
            <button
              key={service.id}
              type="button"
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData('text/litebox-service-id', service.id);
                event.dataTransfer.effectAllowed = 'move';
              }}
              onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setDragOverId(service.id);
              }}
              onDragLeave={() => setDragOverId((prev) => (prev === service.id ? null : prev))}
              onDrop={(event) => {
                event.preventDefault();
                setDragOverId(null);
                const draggedId = event.dataTransfer.getData('text/litebox-service-id');
                if (draggedId && draggedId !== service.id) {
                  onReorderService(draggedId, service.id);
                }
              }}
              onClick={() => onSelectService(service.id)}
              onContextMenu={(event) => {
                event.preventDefault();
                onServiceMenu(service.id);
              }}
              title={service.name}
              className={`relative flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
                isActive
                  ? 'bg-sky-100 dark:bg-neutral-700'
                  : 'hover:bg-neutral-200 dark:hover:bg-neutral-800'
              } ${dragOverId === service.id ? 'ring-2 ring-sky-400' : ''}`}
            >
              {isActive && (
                <span
                  className="absolute -left-2 top-1/2 h-6 w-1 -translate-y-1/2 rounded-r bg-sky-500"
                  aria-hidden
                />
              )}
              {presetIcon(service.preset)}
              {(unreadCounts[service.id] ?? 0) > 0 && (
                <span
                  className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-bold text-white"
                  aria-label={`${unreadCounts[service.id]} unread`}
                >
                  {unreadCounts[service.id] > 99 ? '99+' : unreadCounts[service.id]}
                </span>
              )}
              {service.muted && (
                <VolumeX
                  className="absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full bg-neutral-50 text-neutral-500 dark:bg-neutral-900 dark:text-neutral-400"
                  aria-hidden
                />
              )}
              {service.hibernated && (
                <span
                  className="absolute inset-0 flex items-center justify-center rounded-xl bg-neutral-50/70 dark:bg-neutral-900/70"
                  aria-hidden
                >
                  <Moon className="h-4 w-4 text-neutral-400 dark:text-neutral-500" />
                </span>
              )}
            </button>
          );
        })}

        <button
          type="button"
          onClick={onAddService}
          title="Add service"
          className="flex h-11 w-11 items-center justify-center rounded-xl border border-dashed border-neutral-300 text-neutral-400 transition-colors hover:border-sky-400 hover:text-sky-500 dark:border-neutral-700"
        >
          <Plus className="h-5 w-5" aria-hidden />
        </button>
      </div>

      <div className="flex flex-col items-center gap-2 pt-2">
        <button
          type="button"
          onClick={onToggleDnd}
          title={doNotDisturb ? 'Do Not Disturb: ON (Ctrl+Shift+D)' : 'Do Not Disturb: OFF (Ctrl+Shift+D)'}
          aria-pressed={doNotDisturb}
          className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
            doNotDisturb
              ? 'bg-amber-100 text-amber-600 dark:bg-amber-950 dark:text-amber-400'
              : 'text-neutral-500 hover:bg-neutral-200 hover:text-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200'
          }`}
        >
          {doNotDisturb ? <BellOff className="h-5 w-5" aria-hidden /> : <Bell className="h-5 w-5" aria-hidden />}
        </button>
        <button
          type="button"
          onClick={onOpenProxyManager}
          title="Proxy & SSH Tunnels"
          className="flex h-10 w-10 items-center justify-center rounded-xl text-neutral-500 transition-colors hover:bg-neutral-200 hover:text-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
        >
          <Network className="h-5 w-5" aria-hidden />
        </button>
        <button
          type="button"
          onClick={onOpenSettings}
          title="Settings"
          className="flex h-10 w-10 items-center justify-center rounded-xl text-neutral-500 transition-colors hover:bg-neutral-200 hover:text-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
        >
          <SettingsIcon className="h-5 w-5" aria-hidden />
        </button>
      </div>
    </nav>
  );
}

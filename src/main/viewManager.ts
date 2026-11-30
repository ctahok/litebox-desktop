import { BrowserWindow, WebContentsView, session, type Session } from 'electron';
import { join } from 'node:path';
import type { ServiceTab } from '../shared/types';
import {
  installContextMenu,
  installDownloadHandler,
  installLoadFailureGuard,
  installWindowOpenGuard,
  serviceOriginOf,
  shouldAllowServicePermission,
  type DownloadResult,
  type LoadFailure,
} from './webIntegration';

/** Parses WhatsApp/Telegram-style unread badges from page titles: "(3) WhatsApp" -> 3. */
export function parseUnreadCount(title: string): number {
  const match = /^\((\d+)\)/.exec(title.trim());
  if (!match) {
    return 0;
  }
  const count = Number(match[1]);
  return Number.isFinite(count) && count > 0 ? Math.min(count, 999) : 0;
}

export interface UnreadUpdate {
  serviceId: string;
  count: number;
  total: number;
}

/**
 * WebContentsView engine: one shared persistent session, one view per
 * service, attached over the right-hand viewport next to the 68px rail.
 * Honors the overlay protocol: while a React modal is open the active view
 * is detached so native content can never occlude the DOM layer.
 */

export const RAIL_WIDTH = 68;

export interface ServiceViewState {
  view: WebContentsView | null;
  lastActiveAt: number;
  unreadCount: number;
  serviceOrigin: string | null;
}

export class ViewManager {
  private readonly mainWindow: BrowserWindow;
  private readonly sharedSession: Session;
  private readonly managedSessions = new Set<Session>();
  private readonly views = new Map<string, ServiceViewState>();
  private activeServiceId: string | null = null;
  private overlayOpen = false;

  /** Called whenever any service's unread count changes. */
  onUnreadChanged: ((update: UnreadUpdate) => void) | null = null;
  /** Called when a view's main frame fails to load or its renderer dies. */
  onLoadFailure: ((failure: LoadFailure) => void) | null = null;
  /** Called when a view navigates again after a failure. */
  onLoadRecovered: ((serviceId: string) => void) | null = null;
  /** Called when a download finishes (any state). */
  onDownloadDone: ((result: DownloadResult) => void) | null = null;
  /** Called for app-level keyboard shortcuts pressed inside a service view. */
  onInputEvent: ((input: Electron.Input, preventDefault: () => void) => void) | null = null;
  /** Called when an isolated service session is created so ProxyManager can bind it. */
  onSessionCreated: ((sess: Session) => void) | null = null;

  constructor(mainWindow: BrowserWindow) {
    this.mainWindow = mainWindow;
    this.sharedSession = session.fromPartition('persist:shared-apps');
    this.initSession(this.sharedSession);
    mainWindow.on('resize', () => this.syncBounds());
    mainWindow.on('maximize', () => this.syncBounds());
    mainWindow.on('unmaximize', () => this.syncBounds());
  }

  private initSession(targetSession: Session): void {
    if (this.managedSessions.has(targetSession)) {
      return;
    }
    this.managedSessions.add(targetSession);
    this.applyCleanUserAgent(targetSession);
    this.applyPermissionHandler(targetSession);
    installDownloadHandler(targetSession, (result) => this.onDownloadDone?.(result));
    this.onSessionCreated?.(targetSession);
  }

  getSession(): Session {
    return this.sharedSession;
  }

  getSessionForService(service: ServiceTab): Session {
    if (!service.isolatedSession) {
      return this.sharedSession;
    }
    const isolated = session.fromPartition(`persist:service-${service.id}`);
    this.initSession(isolated);
    return isolated;
  }

  getAllSessions(): Session[] {
    return [...this.managedSessions];
  }

  /**
   * Sub-Phase 5.2: embedded services may ask for notifications, media and
   * user-initiated clipboard access; everything else is denied. Only real
   * http(s) origins qualify.
   */
  private applyPermissionHandler(targetSession: Session): void {
    targetSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      // Scoped to the owning service's configured origin: third-party
      // iframes and any other site sharing the partition are denied.
      let origin: string | null = null;
      for (const state of this.views.values()) {
        if (state.view?.webContents === webContents) {
          origin = state.serviceOrigin;
          break;
        }
      }
      callback(shouldAllowServicePermission(origin, details.requestingUrl, permission));
    });
  }

  /** Configured origin of the service that owns this webContents, if any. */
  serviceOriginForContents(contents: Electron.WebContents): string | null {
    for (const state of this.views.values()) {
      if (state.view?.webContents === contents) {
        return state.serviceOrigin;
      }
    }
    return null;
  }

  /** Maps a webContents back to its owning service, for notification routing. */
  serviceIdForContents(contents: Electron.WebContents): string | null {
    for (const [serviceId, state] of this.views) {
      if (state.view?.webContents === contents) {
        return serviceId;
      }
    }
    return null;
  }

  getUnreadCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [serviceId, state] of this.views) {
      out[serviceId] = state.unreadCount;
    }
    return out;
  }

  private emitUnread(serviceId: string): void {
    if (!this.onUnreadChanged) {
      return;
    }
    let total = 0;
    for (const state of this.views.values()) {
      total += state.unreadCount;
    }
    this.onUnreadChanged({ serviceId, count: this.views.get(serviceId)?.unreadCount ?? 0, total });
  }

  /**
   * Strips Electron/<v> and LiteBox/<v> tokens so embedded services see a
   * plain Chrome UA (WhatsApp Web must never show an outdated-browser block).
   */
  private applyCleanUserAgent(targetSession: Session): string {
    const clean = targetSession
      .getUserAgent()
      .replace(/\s*Electron\/\S+/, '')
      .replace(/\s*litebox\/\S+/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    targetSession.setUserAgent(clean);
    console.log(`[litebox] user-agent: ${clean}`);
    return clean;
  }

  setOverlayOpen(open: boolean): void {
    this.overlayOpen = open;
    if (open) {
      this.detachActive();
    } else {
      this.attachActive();
    }
  }

  showService(service: ServiceTab): void {
    this.activeServiceId = service.id;
    let state = this.views.get(service.id);
    if (!state) {
      state = {
        view: null,
        lastActiveAt: Date.now(),
        unreadCount: 0,
        serviceOrigin: serviceOriginOf(service.url),
      };
      this.views.set(service.id, state);
    }
    state.lastActiveAt = Date.now();
    if (!state.view) {
      state.view = this.createView(service);
    }
    for (const [id, other] of this.views) {
      if (
        id !== service.id &&
        other.view &&
        this.mainWindow.contentView.children.includes(other.view)
      ) {
        this.mainWindow.contentView.removeChildView(other.view);
      }
    }
    if (!this.overlayOpen) {
      this.attachActive();
    }
  }

  removeService(serviceId: string): void {
    const state = this.views.get(serviceId);
    if (state?.view) {
      this.detachView(state.view);
      state.view.webContents.close();
    }
    this.views.delete(serviceId);
    if (this.activeServiceId === serviceId) {
      this.activeServiceId = null;
    }
  }

  reloadService(serviceId: string): void {
    this.views.get(serviceId)?.view?.webContents.reload();
  }

  /** Kill-switch overlay recovery: reload a live view or recreate a dead one. */
  retry(service: ServiceTab): void {
    const state = this.views.get(service.id);
    if (state?.view && !state.view.webContents.isDestroyed()) {
      void state.view.webContents.loadURL(service.url);
    } else {
      this.showService(service);
    }
  }

  /**
   * Destroys the view (releasing Chromium RAM) while the tab stays on the
   * rail, dimmed with a moon badge. Session cookies live in the persistent
   * partition, so waking recreates the page still logged in.
   */
  hibernateService(serviceId: string): boolean {
    const state = this.views.get(serviceId);
    if (!state?.view) {
      return false;
    }
    this.detachView(state.view);
    state.view.webContents.close();
    state.view = null;
    if (this.activeServiceId === serviceId) {
      // Manual hibernate of the visible tab is allowed (the rail dims with
      // a moon badge and the viewport returns to the placeholder); only the
      // 60s auto-sweep never touches the active tab.
      this.activeServiceId = null;
    }
    return true;
  }

  isActive(serviceId: string): boolean {
    return this.activeServiceId === serviceId;
  }

  hasView(serviceId: string): boolean {
    return this.views.get(serviceId)?.view != null;
  }

  isAudible(serviceId: string): boolean {
    const view = this.views.get(serviceId)?.view;
    return Boolean(view && !view.webContents.isDestroyed() && view.webContents.isCurrentlyAudible());
  }

  setZoomFactor(serviceId: string, factor: number): number {
    const clamped = Math.min(2.0, Math.max(0.5, Math.round(factor * 10) / 10));
    const view = this.views.get(serviceId)?.view;
    if (view && !view.webContents.isDestroyed()) {
      view.webContents.setZoomFactor(clamped);
    }
    return clamped;
  }

  getZoomFactor(serviceId: string): number {
    const view = this.views.get(serviceId)?.view;
    if (view && !view.webContents.isDestroyed()) {
      return view.webContents.getZoomFactor();
    }
    return 1;
  }

  /** Seconds since the tab was last shown; Infinity if never opened. */
  idleSeconds(serviceId: string): number {
    const state = this.views.get(serviceId);
    if (!state) {
      return Number.POSITIVE_INFINITY;
    }
    return (Date.now() - state.lastActiveAt) / 1000;
  }

  setMuted(serviceId: string, muted: boolean): void {
    const view = this.views.get(serviceId)?.view;
    if (view) {
      view.webContents.setAudioMuted(muted);
    }
  }

  loadServiceUrl(serviceId: string, url: string): void {
    const state = this.views.get(serviceId);
    if (!state) {
      return;
    }
    state.serviceOrigin = serviceOriginOf(url);
    if (state.view) {
      void state.view.webContents.loadURL(url);
    }
  }

  getActiveServiceId(): string | null {
    return this.activeServiceId;
  }

  applyCustomCss(serviceId: string, css: string | undefined): void {
    const view = this.views.get(serviceId)?.view;
    if (view && !view.webContents.isDestroyed() && css && css.trim().length > 0) {
      void view.webContents.insertCSS(css).catch(() => undefined);
    }
  }

  /** Recreates the view if its session isolation mode changed. */
  recreateIfLoaded(service: ServiceTab): void {
    const state = this.views.get(service.id);
    if (!state?.view) {
      return;
    }
    const wasActive = this.activeServiceId === service.id;
    this.detachView(state.view);
    state.view.webContents.close();
    state.view = null;
    if (wasActive) {
      this.showService(service);
    }
  }

  private createView(service: ServiceTab): WebContentsView {
    const view = new WebContentsView({
      webPreferences: {
        session: this.getSessionForService(service),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: join(__dirname, '../preload/servicePreload.js'),
      },
    });
    view.webContents.setAudioMuted(service.muted);
    if (typeof service.zoomFactor === 'number') {
      view.webContents.setZoomFactor(Math.min(2.0, Math.max(0.5, service.zoomFactor)));
    }
    if (service.customCss && service.customCss.trim().length > 0) {
      view.webContents.on('did-finish-load', () => {
        if (!view.webContents.isDestroyed()) {
          void view.webContents.insertCSS(service.customCss!).catch(() => undefined);
        }
      });
    }
    view.webContents.on('before-input-event', (event, input) => {
      this.onInputEvent?.(input, () => event.preventDefault());
    });
    installWindowOpenGuard(view.webContents);
    installContextMenu(view.webContents);
    installLoadFailureGuard(
      view.webContents,
      service.id,
      (failure) => this.onLoadFailure?.(failure),
      (serviceId) => this.onLoadRecovered?.(serviceId),
    );
    view.webContents.on('page-title-updated', (event, title) => {
      event.preventDefault(); // keep the LiteBox window title stable
      const count = parseUnreadCount(title);
      const state = this.views.get(service.id);
      if (state && state.unreadCount !== count) {
        state.unreadCount = count;
        this.emitUnread(service.id);
      }
    });
    void view.webContents.loadURL(service.url);
    return view;
  }

  private detachView(view: WebContentsView): void {
    if (this.mainWindow.contentView.children.includes(view)) {
      this.mainWindow.contentView.removeChildView(view);
    }
  }

  private attachActive(): void {
    if (!this.activeServiceId) {
      return;
    }
    const state = this.views.get(this.activeServiceId);
    if (!state?.view) {
      return;
    }
    if (!this.mainWindow.contentView.children.includes(state.view)) {
      this.mainWindow.contentView.addChildView(state.view);
    }
    this.syncBounds();
  }

  private detachActive(): void {
    if (!this.activeServiceId) {
      return;
    }
    const state = this.views.get(this.activeServiceId);
    if (state?.view) {
      this.detachView(state.view);
    }
  }

  private syncBounds(): void {
    if (!this.activeServiceId || this.overlayOpen) {
      return;
    }
    const state = this.views.get(this.activeServiceId);
    if (!state?.view || !this.mainWindow.contentView.children.includes(state.view)) {
      return;
    }
    const { width, height } = this.mainWindow.getContentBounds();
    state.view.setBounds({
      x: RAIL_WIDTH,
      y: 0,
      width: Math.max(0, width - RAIL_WIDTH),
      height,
    });
  }
}

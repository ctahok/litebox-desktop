import { BrowserWindow, Menu, nativeImage, Tray } from 'electron';

/**
 * System tray integration (Sub-Phase 5.1).
 *
 * Left-click toggles window visibility; the context menu carries a live
 * routing status line, a global proxy toggle, and a clean Quit that stops
 * SSH tunnels via the provided shutdown hook. Two 16x16 icons (normal and
 * unread-dot) are embedded as data URLs so the tray works identically in
 * dev, installed and portable builds with no extra resource files.
 */

const ICON_NORMAL = nativeImage.createFromDataURL(
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAARUlEQVR4nGNQOhr3nxLMQBMD5BzWY8UEDcClEZ8hDNg0E3IVXgNw+ZUsA4jxBk4D8Bk4RAwgOwzwxQRtExJVkjI5mGIDABHcMw+B+Rg+AAAAAElFTkSuQmCC',
);
const ICON_UNREAD = nativeImage.createFromDataURL(
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAV0lEQVR4nGNQOhr3nxT83sUFjkF8BnI1wzBWA+Qc1mPFBA3ApZEoA5AV4nMVzjDApxmfBXgNwOUVogzAZ+AQMYDsMMAXE9gwSQkJm+EkJWWCLiAHU2wAACvCN5nBa+TbAAAAAElFTkSuQmCC',
);

export interface TrayCallbacks {
  showWindow(): void;
  hideWindow(): void;
  toggleProxy(): void;
  toggleDnd(): void;
  openFeedback(): void;
  quit(): void;
}

export class TrayManager {
  /** Shared unread-dot image for the Windows taskbar overlay icon. */
  static unreadIcon(): Electron.NativeImage {
    return ICON_UNREAD;
  }

  private tray: Tray | null = null;
  private statusLine = 'Proxy: Direct';
  private proxyEnabled = false;
  private dndEnabled = false;
  private unreadTotal = 0;

  constructor(
    private readonly mainWindow: BrowserWindow,
    private readonly callbacks: TrayCallbacks,
  ) {}

  init(): void {
    if (this.tray) {
      return;
    }
    this.tray = new Tray(ICON_NORMAL);
    this.tray.setToolTip('LiteBox');
    this.tray.on('click', () => {
      if (this.mainWindow.isVisible() && this.mainWindow.isFocused()) {
        this.callbacks.hideWindow();
      } else {
        this.callbacks.showWindow();
      }
    });
    this.rebuildMenu();
  }

  /** Live routing status, e.g. "SSH Tunnel ON (127.0.0.1:10809)". */
  setStatus(line: string, proxyEnabled: boolean): void {
    this.statusLine = line;
    this.proxyEnabled = proxyEnabled;
    this.rebuildMenu();
  }

  setDnd(enabled: boolean): void {
    this.dndEnabled = enabled;
    this.rebuildMenu();
  }

  setUnreadTotal(total: number): void {
    this.unreadTotal = total;
    if (this.tray) {
      this.tray.setImage(total > 0 ? ICON_UNREAD : ICON_NORMAL);
      this.tray.setToolTip(total > 0 ? `LiteBox - ${total} unread` : 'LiteBox');
    }
    this.rebuildMenu();
  }

  private rebuildMenu(): void {
    if (!this.tray) {
      return;
    }
    const menu = Menu.buildFromTemplate([
      { label: 'Show LiteBox', click: () => this.callbacks.showWindow() },
      { label: 'Hide LiteBox', click: () => this.callbacks.hideWindow() },
      { type: 'separator' },
      { label: this.statusLine, enabled: false },
      {
        label: this.proxyEnabled ? 'Turn Global Proxy OFF' : 'Turn Global Proxy ON',
        click: () => this.callbacks.toggleProxy(),
      },
      {
        label: 'Do Not Disturb',
        type: 'checkbox',
        checked: this.dndEnabled,
        click: () => this.callbacks.toggleDnd(),
      },
      { type: 'separator' },
      {
        label: this.unreadTotal > 0 ? `Unread: ${this.unreadTotal}` : 'No unread messages',
        enabled: false,
      },
      { type: 'separator' },
      { label: 'Report Bug / Feedback...', click: () => this.callbacks.openFeedback() },
      { label: 'Quit LiteBox', click: () => this.callbacks.quit() },
    ]);
    this.tray.setContextMenu(menu);
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }
}

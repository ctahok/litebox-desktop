/**
 * Preload for embedded service WebContentsViews (Sub-Phase 5.2).
 *
 * contextIsolation stays ON. Two pieces:
 *  1. A main-world function that hands notification payloads to the main
 *     process over IPC (exposed via contextBridge).
 *  2. A main-world patch that replaces the page's Notification constructor
 *     with a shim forwarding to (1), injected via webFrame.executeJavaScript
 *     because isolated-world assignments never reach the page. The shim
 *     reports permission 'granted': the real permission gate is the
 *     session's permission request handler in the main process, and the
 *     native toast itself is created by the main process (so its click can
 *     restore the window and activate the exact service tab).
 */
import { contextBridge, ipcRenderer, webFrame } from 'electron';

contextBridge.exposeInMainWorld('__liteboxNotify', (title: string, body: string, tag: string) => {
  ipcRenderer.send('litebox:service-notification', { title, body, tag });
});

const patch = `(() => {
  if (window.__liteboxNotificationPatched) {
    return;
  }
  window.__liteboxNotificationPatched = true;
  class LiteBoxNotification extends EventTarget {
    static get permission() {
      return 'granted';
    }
    static requestPermission(callback) {
      if (typeof callback === 'function') {
        callback('granted');
      }
      return Promise.resolve('granted');
    }
    constructor(title, options) {
      super();
      const opts = options || {};
      this.title = String(title);
      this.body = String(opts.body || '');
      this.tag = String(opts.tag || '');
      if (typeof window.__liteboxNotify === 'function') {
        window.__liteboxNotify(this.title, this.body, this.tag);
      }
    }
    close() {}
  }
  Object.defineProperty(window, 'Notification', {
    value: LiteBoxNotification,
    configurable: true,
    writable: true,
  });
})();`;

void webFrame.executeJavaScript(patch).catch(() => undefined);

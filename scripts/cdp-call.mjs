#!/usr/bin/env node
/**
 * Generalized CDP caller: invokes an arbitrary DevTools Protocol method on
 * the shell page target (or the browser target with --browser) of an
 * Electron app started with --remote-debugging-port=9222.
 *
 *   node scripts/cdp-call.mjs '<Method.name>' '<params-json>'
 *   node scripts/cdp-call.mjs --browser '<Method.name>' '<params-json>'
 */
const args = process.argv.slice(2);
const useBrowser = args[0] === '--browser';
const [method, paramsRaw] = useBrowser ? args.slice(1) : args;
if (!method) {
  console.error('usage: cdp-call.mjs [--browser] <Method.name> [params-json]');
  process.exit(2);
}
const params = paramsRaw ? JSON.parse(paramsRaw) : {};

let wsUrl;
if (useBrowser) {
  const version = await fetch('http://127.0.0.1:9222/json/version').then((r) => r.json());
  wsUrl = version.webSocketDebuggerUrl;
} else {
  const list = await fetch('http://127.0.0.1:9222/json/list').then((r) => r.json());
  const urlMatch = process.env.CDP_URL_MATCH;
  const page = list.find((t) => t.type === "page" && (!urlMatch || t.url.includes(urlMatch))) ?? null;
  if (!page) {
    console.error('no page target');
    process.exit(1);
  }
  wsUrl = page.webSocketDebuggerUrl;
}

const ws = new WebSocket(wsUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

const result = await new Promise((resolve, reject) => {
  const id = 1;
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id === id) {
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  };
  ws.send(JSON.stringify({ id, method, params }));
  setTimeout(() => reject(new Error('CDP timeout')), 15000);
});

ws.close();
console.log(JSON.stringify(result));
process.exit(0);

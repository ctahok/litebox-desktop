#!/usr/bin/env node
/**
 * Minimal CDP probe: evaluates a JS expression in the shell window of an
 * Electron app started with --remote-debugging-port=9222 and prints the
 * JSON result. Used for headless acceptance testing.
 *
 *   node scripts/cdp-eval.mjs '<expression>'
 */
const expr = process.argv[2];
if (!expr) {
  console.error('usage: cdp-eval.mjs <expression>');
  process.exit(2);
}

const list = await fetch('http://127.0.0.1:9222/json/list').then((r) => r.json());
const urlMatch = process.env.CDP_URL_MATCH;
  const page = list.find((t) => t.type === "page" && (!urlMatch || t.url.includes(urlMatch))) ?? null;
if (!page) {
  console.error('no page target');
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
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
  ws.send(
    JSON.stringify({
      id,
      method: 'Runtime.evaluate',
      params: { expression: expr, returnByValue: true, awaitPromise: true },
    }),
  );
  setTimeout(() => reject(new Error('CDP timeout')), 15000);
});

ws.close();
if (result.exceptionDetails) {
  console.error(JSON.stringify(result.exceptionDetails, null, 2));
  process.exit(1);
}
console.log(JSON.stringify(result.result.value));
process.exit(0);

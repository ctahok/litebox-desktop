import tls from 'node:tls';
import type { Duplex } from 'node:stream';

/**
 * Minimal one-shot HTTPS GET over an already-connected duplex stream
 * (a TCP socket from connectViaUpstream, or an ssh2 forwardOut channel).
 * Used by the out-of-band proxy/SSH tester (Sub-Phase 4.2); resolves with
 * the response body, capped and time-boxed.
 */
export function httpsGetOverStream(
  stream: Duplex,
  servername: string,
  path: string,
  timeoutMs = 8_000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('probe timeout'));
    }, timeoutMs);

    const socket = tls.connect({ socket: stream, servername });
    let settled = false;
    const fail = (err: Error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(err);
      }
    };

    socket.once('secureConnect', () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: ${servername}\r\nUser-Agent: LiteBox-Probe/1.0\r\nConnection: close\r\n\r\n`,
      );
    });
    socket.once('error', fail);

    let buffer = '';
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      if (buffer.length > 65_536) {
        fail(new Error('probe response overflow'));
      }
    });
    socket.on('end', () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      const sep = buffer.indexOf('\r\n\r\n');
      if (sep === -1) {
        socket.destroy();
        reject(new Error('probe: no HTTP response'));
        return;
      }
      const statusLine = buffer.slice(0, buffer.indexOf('\r\n'));
      if (!/^HTTP\/1\.[01] 200/.test(statusLine)) {
        socket.destroy();
        reject(new Error(`probe: ${statusLine}`));
        return;
      }
      socket.destroy();
      resolve(buffer.slice(sep + 4).trim());
    });
  });
}

/** Extracts the exit IP from api.ipify.org's JSON body. */
export function parseIpifyJson(body: string): string {
  const match = /"ip"\s*:\s*"([^"]+)"/.exec(body);
  if (!match) {
    throw new Error('probe: unexpected ipify response');
  }
  return match[1];
}

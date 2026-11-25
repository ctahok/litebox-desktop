import { connectViaUpstream, type RelayUpstream } from './proxyRelay';
import { httpsGetOverStream, parseIpifyJson } from './httpProbe';
import {
  SshTunnelManager,
  TunnelError,
  type SshEndpointOptions,
  type TunnelErrorCode,
} from './sshTunnelManager';

/**
 * Out-of-band proxy & SSH tester (Sub-Phase 4.2).
 *
 * Tests saved profiles or unsaved form drafts WITHOUT touching the live
 * proxyRelay, the shared Chromium session, or any chat tab: standard
 * proxies get a direct upstream connection + HTTPS exit-IP probe, SSH
 * targets get a throwaway ssh2 session (jump-aware, TOFU-checked) with a
 * forwardOut probe. Every failure maps to a structured diagnostic code.
 */

export interface ProxyTestDiagnostics {
  ok: boolean;
  latencyMs?: number;
  exitIp?: string;
  errorCode?: TunnelErrorCode;
  error?: string;
}

const TEST_TIMEOUT_MS = 8_000;

function classifyUpstreamError(err: unknown, upstream: RelayUpstream): ProxyTestDiagnostics {
  const message = err instanceof Error ? err.message : String(err);
  let errorCode: TunnelErrorCode = 'TUNNEL_ERROR';
  if (/ECONNREFUSED/.test(message)) {
    errorCode = 'CONNECTION_REFUSED';
  } else if (/timeout|timed out/i.test(message)) {
    errorCode = 'TIMEOUT';
  } else if (/407|authentication failed|auth/i.test(message)) {
    errorCode = 'AUTH_FAILED';
  } else if (upstream.protocol === 'socks4' && /reject/i.test(message)) {
    // A SOCKS4 (non-"a") server cannot take domain names; the request is
    // rejected rather than resolved locally.
    errorCode = 'SOCKS4A_UNSUPPORTED';
  }
  return { ok: false, errorCode, error: message };
}

/** Tests a standard (SOCKS5/SOCKS4a/HTTP/HTTPS) upstream, saved or draft. */
export async function testStandardProxy(upstream: RelayUpstream): Promise<ProxyTestDiagnostics> {
  const started = Date.now();
  let socket;
  try {
    socket = await connectViaUpstream(upstream, 'api.ipify.org', 443, TEST_TIMEOUT_MS);
  } catch (err) {
    return classifyUpstreamError(err, upstream);
  }
  try {
    const exitIp = parseIpifyJson(
      await httpsGetOverStream(socket, 'api.ipify.org', '/?format=json', TEST_TIMEOUT_MS),
    );
    return { ok: true, latencyMs: Date.now() - started, exitIp };
  } catch {
    socket.destroy();
    // Fallback exit-IP source per spec.
    try {
      const fallback = await connectViaUpstream(upstream, 'ifconfig.me', 443, TEST_TIMEOUT_MS);
      const body = await httpsGetOverStream(fallback, 'ifconfig.me', '/ip', TEST_TIMEOUT_MS);
      fallback.destroy();
      return { ok: true, latencyMs: Date.now() - started, exitIp: body.trim() };
    } catch (err) {
      return classifyUpstreamError(err, upstream);
    }
  }
}

/**
 * Tests an SSH target (saved host, draft, or the SSH half of a tunnel
 * profile) with an isolated ssh2 session. `onHostKeyUnknown` lets the
 * caller surface the TOFU prompt to the renderer.
 */
export async function testSshEndpoint(
  endpoint: SshEndpointOptions,
  jump?: SshEndpointOptions,
  onHostKeyUnknown?: (payload: {
    sshHostId: string;
    host: string;
    port: number;
    fingerprint: string;
  }) => void,
): Promise<ProxyTestDiagnostics> {
  const tester = new SshTunnelManager();
  if (onHostKeyUnknown) {
    tester.on('hostKeyUnknown', onHostKeyUnknown);
  }
  const started = Date.now();
  try {
    const result = await tester.testConnection(endpoint, jump);
    return { ok: true, latencyMs: result.latencyMs, exitIp: result.exitIp };
  } catch (err) {
    if (err instanceof TunnelError) {
      return { ok: false, errorCode: err.code, error: err.message };
    }
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, errorCode: 'TUNNEL_ERROR', error: message };
  } finally {
    void started;
    await tester.stopTunnel().catch(() => undefined);
  }
}

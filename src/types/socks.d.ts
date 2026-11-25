/**
 * Minimal typings for the `socks` package (v3), covering only the surface
 * LiteBox uses. The package ships no bundled types and @types/socks is
 * unpublished, so this local declaration fills the gap.
 */
declare module 'socks' {
  import type { Duplex } from 'node:stream';

  export interface SocksProxy {
    host?: string;
    port?: number;
    type?: 4 | 5;
    userId?: string;
    password?: string;
  }

  export interface SocksRemoteHost {
    host?: string;
    port?: number;
  }

  export interface SocksClientOptions {
    proxy: SocksProxy;
    command: 'connect' | 'bind' | 'associate';
    destination: SocksRemoteHost;
    timeout?: number;
  }

  export interface SocksClientEstablishedEvent {
    socket: Duplex;
  }

  export class SocksClient {
    static createConnection(
      options: SocksClientOptions,
      callback: (error: Error | null, info?: SocksClientEstablishedEvent) => void,
    ): void;
  }

  export const SocksClientError: typeof Error;
}

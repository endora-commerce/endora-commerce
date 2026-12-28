/**
 * `SUBSCRIBE` on an ioredis client only once its handshake is over (issue #1096).
 *
 * Up to ioredis 5, a `SUBSCRIBE` issued in the `connect` state — the TCP socket
 * is up, the ready check's `INFO` not yet sent — went straight to the socket.
 * When its reply landed first, the connection was already in subscriber mode:
 * ioredis refused its own `INFO`, re-opened the socket, and a message published
 * during that reconnect reached no one. ioredis 6 queues the command until the
 * handshake is over (#2662), so there this wait is a second guard — and the only
 * one on a client with `enableOfflineQueue: false`, where the command would be
 * rejected instead of queued.
 *
 * Every cross-process invalidation subscriber subscribes through this
 * function, so the ordering no longer depends on where in boot the call
 * happens to sit.
 */

/** The part of an ioredis client this function uses; `Redis` satisfies it. */
export interface HandshakeAwareSubscriber {
  readonly status: string;
  subscribe(...channels: string[]): Promise<unknown>;
  once(event: 'ready' | 'close' | 'end', listener: () => void): unknown;
  removeListener(event: 'ready' | 'close' | 'end', listener: () => void): unknown;
}

/** Resolve on the first of `ready`, `close` or `end` — the handshake's outcomes. */
function handshakeSettled(client: HandshakeAwareSubscriber): Promise<void> {
  return new Promise((resolve) => {
    const settle = () => {
      client.removeListener('ready', settle);
      client.removeListener('close', settle);
      client.removeListener('end', settle);
      resolve();
    };
    client.once('ready', settle);
    client.once('close', settle);
    client.once('end', settle);
  });
}

/**
 * Subscribe `client` to `channels`, waiting out an in-flight handshake first.
 *
 * Rejects as `client.subscribe` does — in particular when the client ends while
 * the handshake is pending — so a caller's existing degraded-mode handling
 * still applies. A connection that closes mid-handshake leaves the client
 * reconnecting, where the command waits in ioredis's offline queue for the
 * next `ready`.
 */
export async function subscribeWhenReady(
  client: HandshakeAwareSubscriber,
  ...channels: string[]
): Promise<void> {
  while (client.status === 'connect') await handshakeSettled(client);
  await client.subscribe(...channels);
}

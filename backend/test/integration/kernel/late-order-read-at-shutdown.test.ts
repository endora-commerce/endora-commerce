import { randomUUID } from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import { setupBackendServer, teardownBackendServer } from '../../helpers/test-server.js';

/**
 * `crm` and `quote_requests` look again, for about two seconds, for an order its event announced and
 * the first read did not find. They do it after their handler has returned, so the shutdown drain
 * did not see it: the container was disposed under it, each module logged a failure after the file
 * had ended, and a whole run turned red with vitest's `EnvironmentTeardownError`.
 */
describe('a shutdown while an order is still looked for [integration]', () => {
  it('waits for the look, so it ends as it would on a running server', async () => {
    const h = await setupBackendServer();
    const lines: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      lines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
    });
    try {
      const orderId = randomUUID();
      h.eventBus.emit('order.created.v1', {
        eventId: randomUUID(),
        organizationId: null,
        orderId,
      } as unknown as Parameters<typeof h.eventBus.emit>[1]);
      await teardownBackendServer(h);

      expect(lines.filter((line) => line.includes('has been disposed'))).toEqual([]);
      // The look ran to its end: the one module that says so when nothing is found has said it.
      expect(lines.filter((line) => line.includes(`order ${orderId} was announced and is still not readable`))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  }, 90_000);
});

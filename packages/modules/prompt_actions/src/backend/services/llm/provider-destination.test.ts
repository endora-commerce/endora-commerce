import type { ResolveResult } from '@endora-commerce/contracts';
import { parseOutboundAllowList, type OutboundResolver } from '@endora-commerce/platform/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LlmProviderFactory } from './provider-factory.js';

/**
 * A credential's Base URL is an operator-configured destination, and the API
 * key travels to it: with no transport injected, the assistant calls the
 * provider only at a public address (or one the deployment allow-lists).
 */

function table(entries: Record<string, string[]>): OutboundResolver {
  return async (hostname) => {
    const addresses = entries[hostname];
    if (!addresses) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
}

const NOTHING_ALLOWED = parseOutboundAllowList(undefined);

describe('LlmProviderFactory destination', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('refuses a Base URL resolving to a non-public address, and the key is never sent', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const resolved = {
      status: 'ok',
      typeCode: 'llm',
      providerCode: 'openai_compatible',
      values: { apiKey: 'sk-secret', model: 'llama-3', baseUrl: 'https://llm.partner.example/v1' },
    } as unknown as ResolveResult;
    const factory = new LlmProviderFactory({
      settings: {
        get: <T,>(code: string): Promise<T> =>
          Promise.resolve((code.endsWith('enabled') ? true : code.endsWith('bulk_limit') ? 50 : 'llm-ref') as T),
      },
      resolveChannelId: () => Promise.resolve('channel-1'),
      credentials: { resolve: () => Promise.resolve(resolved) },
      destination: { resolve: table({ 'llm.partner.example': ['192.168.5.5'] }), allowList: NOTHING_ALLOWED },
    });
    const { adapter } = await factory.resolve();
    await expect(
      adapter.complete({ model: 'llama-3', system: 's', messages: [{ role: 'user', text: 'hi' }], tools: [], maxTokens: 10 } as never),
    ).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

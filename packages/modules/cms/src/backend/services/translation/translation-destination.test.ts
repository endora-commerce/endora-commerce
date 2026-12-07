import type { ResolveResult } from '@endora-commerce/contracts';
import { parseOutboundAllowList, type OutboundResolver } from '@endora-commerce/platform/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveTranslationConfig } from './capability.js';

/**
 * The translation credential's Base URL is an operator-configured destination,
 * and the API key travels to it: with no transport injected, the provider is
 * called only at a public address (or one the deployment allow-lists).
 */

function table(entries: Record<string, string[]>): OutboundResolver {
  return async (hostname) => {
    const addresses = entries[hostname];
    if (!addresses) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
}

const NOTHING_ALLOWED = parseOutboundAllowList(undefined);

describe('page translation destination', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('refuses a Base URL resolving to a non-public address, and the key is never sent', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const settings: Record<string, unknown> = {
      'cms.page_builder.translation.enabled': true,
      'cms.page_builder.translation.llm_credentials': 'llm-ref',
      'cms.page_builder.translation.max_source_characters': 40000,
    };
    const config = await resolveTranslationConfig({
      readSetting: async (code: string) => settings[code],
      isCredentialsPresent: () => true,
      resolveCredential: async () =>
        ({
          status: 'ok',
          typeCode: 'llm',
          providerCode: 'openai_compatible',
          values: { apiKey: 'sk-secret', model: 'llama-3', baseUrl: 'https://llm.partner.example/v1' },
        }) as unknown as ResolveResult,
      destination: { resolve: table({ 'llm.partner.example': ['10.2.2.2'] }), allowList: NOTHING_ALLOWED },
    } as never);
    expect(config.status).toBe('ready');
    if (config.status !== 'ready') return;
    await expect(
      config.adapter.complete({ model: 'llama-3', system: 's', messages: [{ role: 'user', text: 'hi' }], tools: [], maxTokens: 10 } as never),
    ).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

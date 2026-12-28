import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachPlatformLogger } from './logging.js';
import { SettingNotRegistered, SettingOutOfScopeForChannel } from './settings/settings.service.js';
import { createStorefrontAddressResolver, storefrontAddressFor } from './storefront-address.js';

/** Issue #3206 — one rule for the address links to a channel's shop start with. */

const ENV = 'https://env.example/';
const CODE = 'sales_channels.storefront_url';

const warn = vi.fn();
let detach: () => void;
beforeEach(() => {
  warn.mockClear();
  detach = attachPlatformLogger({ info: vi.fn(), warn, error: vi.fn() });
});
afterEach(() => {
  detach();
  vi.unstubAllEnvs();
});

describe('storefrontAddressFor', () => {
  it('answers each channel its own address, a path kept, and the environment value without a setting', async () => {
    const settings: Record<string, string> = { a: ' https://a.example/shop/ ', b: 'https://b.example', c: '  ' };
    const read = vi.fn(async (id: string) => settings[id] ?? null);
    expect(await storefrontAddressFor(read, 'a', ENV)).toBe('https://a.example/shop');
    expect(await storefrontAddressFor(read, 'b', ENV)).toBe('https://b.example');
    expect(await storefrontAddressFor(read, 'c', ENV)).toBe('https://env.example');
    expect(read.mock.calls).toEqual([['a'], ['b'], ['c']]);
  });

  it('reads STOREFRONT_BASE_URL itself, and answers null when neither is configured', async () => {
    vi.stubEnv('STOREFRONT_BASE_URL', ENV);
    expect(await storefrontAddressFor(async () => '', 'd')).toBe('https://env.example');
    vi.stubEnv('STOREFRONT_BASE_URL', '');
    expect(await storefrontAddressFor(async () => '', 'd')).toBeNull();
    vi.stubEnv('STOREFRONT_BASE_URL', ENV);
    expect(await storefrontAddressFor(async () => '', 'd', null)).toBeNull();
  });

  it('asks nothing without a channel', async () => {
    const read = vi.fn(async () => 'https://a.example');
    expect(await storefrontAddressFor(read, null, ENV)).toBe('https://env.example');
    expect(read).not.toHaveBeenCalled();
  });

  it.each([new SettingNotRegistered(CODE), new SettingOutOfScopeForChannel(CODE, 'e')])(
    'takes %s as "not configured here"',
    async (error) => {
      expect(await storefrontAddressFor(async () => Promise.reject(error), 'e', ENV)).toBe('https://env.example');
    },
  );

  it('lets any other failure through', async () => {
    await expect(storefrontAddressFor(async () => Promise.reject(new Error('database down')), 'e', ENV)).rejects.toThrow('database down');
  });

  it('logs an unusable setting once per channel and value, without the value', async () => {
    let value = 'https://user:secret@f.example';
    const ask = (id: string) => storefrontAddressFor(async () => value, id, ENV);
    expect(await ask('f')).toBe('https://env.example');
    await ask('f');
    await ask('g');
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]![0]).toMatchObject({ salesChannelId: 'f', setting: CODE });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');

    value = 'https://f.example';
    expect(await ask('f')).toBe('https://f.example');
    value = 'f.example';
    await ask('f');
    expect(warn, 'broken again after it was put right').toHaveBeenCalledTimes(3);
  });

  it('logs nothing for a setting that is empty', async () => {
    await storefrontAddressFor(async () => ' ', 'h', ENV);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('createStorefrontAddressResolver', () => {
  it('answers the platform address when the channel names no usable one', async () => {
    const resolve = createStorefrontAddressResolver(async (id) => (id === 'a' ? 'https://a.example' : 'javascript:alert(1)'), 'http://localhost:3000/');
    expect(await resolve('a')).toBe('https://a.example');
    expect(await resolve('i')).toBe('http://localhost:3000');
    expect(await resolve(null)).toBe('http://localhost:3000');
  });

  it.each(['shop.example', 'https://user:secret@shop.example'])(
    'puts no unusable STOREFRONT_BASE_URL (%s) into a link, and logs it once without the value',
    async (env) => {
      const resolve = createStorefrontAddressResolver(async () => '', env);
      expect(await resolve(null)).toBe('http://localhost:3000');
      expect(await resolve('j')).toBe('http://localhost:3000');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toMatchObject({ variable: 'STOREFRONT_BASE_URL' });
      expect(JSON.stringify(warn.mock.calls)).not.toContain('shop.example');
    },
  );
});

import { describe, expect, it } from 'vitest';
import { SettingNotRegistered, SettingValueShapeMismatch } from '@endora-commerce/platform/kernel';
import { configuredStorefrontOrigin } from './storefront-origin.js';

/** `specs/218-filter-landing-pages/` PR-3b — where "Open in shop" leads. */
describe('configuredStorefrontOrigin', () => {
  const ENV = 'https://env.example/';
  it.each([
    ['the channel\'s address before the instance\'s', 'https://shop.example/sklep?x=1', ENV, 'https://shop.example'],
    ['the instance\'s address where the channel has none', ' ', ENV, 'https://env.example'],
    ['nothing where neither is configured', '', undefined, null],
    ['nothing for an address that is no web address', 'javascript:alert(1)', ENV, null],
    ['nothing for an address with credentials', 'https://u:p@shop.example', ENV, null],
  ])('answers %s', async (_name, setting, env, expected) => {
    expect(await configuredStorefrontOrigin(async () => setting, env)).toBe(expected);
  });

  it('reads a stored value of the wrong type as none', async () => {
    const malformed = async (): Promise<string> => {
      throw new SettingValueShapeMismatch('sales_channels.storefront_url', []);
    };
    expect(await configuredStorefrontOrigin(malformed, ENV)).toBe('https://env.example');
    expect(await configuredStorefrontOrigin(malformed, undefined)).toBeNull();
  });

  it('reads an unregistered setting as none, and passes on any other failure', async () => {
    const unregistered = async (): Promise<string> => {
      throw new SettingNotRegistered('sales_channels.storefront_url');
    };
    expect(await configuredStorefrontOrigin(unregistered, ENV)).toBe('https://env.example');
    await expect(configuredStorefrontOrigin(() => Promise.reject(new Error('database')), ENV)).rejects.toThrow('database');
  });
});

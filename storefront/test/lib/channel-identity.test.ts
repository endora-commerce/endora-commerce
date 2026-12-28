import { describe, expect, it } from 'vitest';
import { parseChannelIdentity } from '../../lib/channel/channel-identity';

/**
 * Feature 167 (FR-004, FR-019) — the middleware's channel identity carries the URL
 * languages the backend derived. A body without them (a backend older than the
 * feature) yields an identity with no URL languages, which switches language
 * handling off rather than guessing.
 */
const body = (data: Record<string, unknown>) => ({ data: { code: 'b2b', anonymousAccess: true, ...data } });

describe('parseChannelIdentity — URL languages', () => {
  it('reads urlLanguages, urlLanguageAliases and prefixDefaultLanguage', () => {
    const identity = parseChannelIdentity(
      body({
        prefixDefaultLanguage: false,
        urlLanguages: [
          { languageCode: 'pl-PL', prefix: 'pl', prefixed: false, isDefault: true },
          { languageCode: 'en-US', prefix: 'en-us', prefixed: true, isDefault: false },
          { languageCode: 'en-GB', prefix: 'en-gb', prefixed: true, isDefault: false },
        ],
        urlLanguageAliases: [{ alias: 'en', languageCodes: ['en-US', 'en-GB'] }],
      }),
    );
    expect(identity).toEqual({
      code: 'b2b',
      anonymousAccess: true,
      prefixDefaultLanguage: false,
      urlLanguages: [
        { languageCode: 'pl-PL', prefix: 'pl', prefixed: false, isDefault: true },
        { languageCode: 'en-US', prefix: 'en-us', prefixed: true, isDefault: false },
        { languageCode: 'en-GB', prefix: 'en-gb', prefixed: true, isDefault: false },
      ],
      urlLanguageAliases: [{ alias: 'en', languageCodes: ['en-US', 'en-GB'] }],
      storefrontOrigin: null,
    });
  });

  it('an older backend body yields no URL languages', () => {
    expect(parseChannelIdentity(body({}))).toEqual({
      code: 'b2b',
      anonymousAccess: true,
      prefixDefaultLanguage: true,
      urlLanguages: [],
      urlLanguageAliases: [],
      storefrontOrigin: null,
    });
  });

  it('drops malformed URL language entries rather than trusting them', () => {
    const identity = parseChannelIdentity(
      body({
        urlLanguages: [
          { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
          { languageCode: 'x', prefix: 'NOT A PREFIX', prefixed: true, isDefault: false },
          'junk',
        ],
        urlLanguageAliases: [{ alias: 'en' }],
      }),
    );
    expect(identity?.urlLanguages).toEqual([{ languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true }]);
    expect(identity?.urlLanguageAliases).toEqual([]);
  });

  it('answers no URL languages when no entry is the default', () => {
    const identity = parseChannelIdentity(
      body({ urlLanguages: [{ languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false }] }),
    );
    expect(identity?.urlLanguages).toEqual([]);
  });
});

/**
 * The channel's storefront origin (the one its sitemap lists), which `llms.txt` names its pages
 * on. Read tolerantly: anything but an `http(s)` origin with nothing after it counts as none, and
 * the caller then names the build-time origin.
 */
describe('parseChannelIdentity — storefrontOrigin', () => {
  it('carries an origin the backend served', () => {
    expect(parseChannelIdentity(body({ storefrontOrigin: 'http://vip.localhost:3000' }))?.storefrontOrigin).toBe(
      'http://vip.localhost:3000',
    );
    expect(parseChannelIdentity(body({ storefrontOrigin: 'https://vip.example.com' }))?.storefrontOrigin).toBe(
      'https://vip.example.com',
    );
  });

  it('is null when absent (an older backend) or null', () => {
    expect(parseChannelIdentity(body({}))?.storefrontOrigin).toBeNull();
    expect(parseChannelIdentity(body({ storefrontOrigin: null }))?.storefrontOrigin).toBeNull();
  });

  it.each([
    ['not a URL', 'vip.example.com'],
    ['a path', 'https://vip.example.com/pl'],
    ['a query', 'https://vip.example.com?x=1'],
    ['credentials', 'https://user:pw@vip.example.com'],
    ['another scheme', 'ftp://vip.example.com'],
    ['not a string', 42],
  ])('is null for %s, and the identity is still read', (_case, storefrontOrigin) => {
    const identity = parseChannelIdentity(body({ storefrontOrigin }));
    expect(identity?.code).toBe('b2b');
    expect(identity?.storefrontOrigin).toBeNull();
  });
});

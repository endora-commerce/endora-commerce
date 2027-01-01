import { describe, expect, expectTypeOf, it } from 'vitest';
import { GROWTH, LINEAR_BOUND, growthRatio } from './linear-time.cases.js';
import {
  CRAWLER_TEXT_MAX_BYTES,
  adminCrawlerFilePreviewQuerySchema,
  adminCrawlerFilePreviewResponseSchema,
  adminCrawlerFilePreviewStateSchema,
  SEO_META_CHANGED_MAX_TARGETS,
  chunkSeoMetaChangedTargets,
  composeCrawlerFile,
  listingFilterCount,
  listingHasQuery,
  listingIsNoindex,
  seoMetaChangedEventSchema,
  sitemapChannelStatusSchema,
  storefrontCrawlerFilesResponseSchema,
  storefrontCrawlerFilesSchema,
  storefrontRobotsPolicyResponseSchema,
  storefrontRobotsPolicySchema,
  SEO_DESCRIPTION_DISPLAY_LENGTH,
  SEO_META_IMPORT_UNDO_DEPTH,
  SEO_META_SHEET_COLUMNS,
  SEO_META_SHEET_ROWS_MAX,
  SEO_META_SHEET_VALUE_COLUMNS,
  SEO_PRODUCT_FILE_COLUMNS,
  SEO_TITLE_DISPLAY_LENGTH,
  seoMetaImportListResponseSchema,
  seoMetaImportReportSchema,
  seoMetaImportRevertResponseSchema,
  type SeoCellCheckAnswer,
  type SeoColumnFamily,
  type SeoFileColumn,
  type SeoMetaImportReport,
  type SeoMetaOverrideCommandPort,
  type SeoMetaSheetRow,
  type SeoProductCellCheck,
  type SeoMetaOverrideReadPort,
  type SeoProductMetaOwnValue,
  type SeoProductMetaWritePort,
  type SeoProductOverrideRow,
  type SeoSheetCellOp,
} from './seo.js';
import { PRODUCT_FIELD_SCOPE_SETS, type FieldScopeSpec } from './product-scope-model.js';
import { LISTING_ROBOTS_STATES, LISTING_ROBOTS_VECTORS } from './seo-listing-robots.vectors.js';

/**
 * `specs/144-seo-search-engine-robots/contracts/crawler-policy.md` §1 — what
 * `GET /api/v1/storefront/seo/robots-policy` answers.
 *
 * The wire carries two booleans and nothing else. The token an operator picks
 * on the Settings screen (`NOINDEX, FOLLOW` …) is the `seo` module's stored
 * vocabulary and never crosses it, so a consumer branches on `index` and
 * `follow` and cannot come to depend on a spelling.
 *
 * The schema is strict about the two members it reads and tolerant of members
 * it does not know — the second half is what lets a backend add a field
 * without every storefront already deployed reading the answer as unreadable.
 * (`specs/144-seo-search-engine-robots/tasks.md` T005 asked for an extra member
 * to be *rejected*; forward compatibility won, and the member is dropped
 * instead.)
 */
describe('storefrontRobotsPolicySchema', () => {
  it.each([
    { index: true, follow: true },
    { index: false, follow: true },
    { index: true, follow: false },
    { index: false, follow: false },
  ])('accepts %o', (policy) => {
    expect(storefrontRobotsPolicySchema.parse(policy)).toEqual(policy);
  });

  it('rejects a missing key', () => {
    expect(storefrontRobotsPolicySchema.safeParse({ index: false }).success).toBe(false);
    expect(storefrontRobotsPolicySchema.safeParse({ follow: false }).success).toBe(false);
    expect(storefrontRobotsPolicySchema.safeParse({}).success).toBe(false);
  });

  it('rejects a value that is not a boolean', () => {
    expect(storefrontRobotsPolicySchema.safeParse({ index: 'false', follow: true }).success).toBe(
      false,
    );
    expect(storefrontRobotsPolicySchema.safeParse({ index: true, follow: 0 }).success).toBe(false);
    expect(storefrontRobotsPolicySchema.safeParse({ index: null, follow: true }).success).toBe(
      false,
    );
  });

  it('accepts a member it does not know, and drops it', () => {
    // A later backend adding a field must not make this answer unreadable.
    const parsed = storefrontRobotsPolicySchema.parse({
      index: false,
      follow: false,
      maxSnippet: 0,
      defaultRobots: 'NOINDEX, NOFOLLOW',
    });
    // …and the consumer never sees what it was not written for — the stored
    // token included, should a backend ever send it.
    expect(parsed).toEqual({ index: false, follow: false });
    expect(Object.keys(parsed)).toEqual(['index', 'follow']);
  });

  it('is not made valid by an unknown member when a known one is missing or mistyped', () => {
    expect(
      storefrontRobotsPolicySchema.safeParse({ index: false, defaultRobots: 'NOINDEX, NOFOLLOW' })
        .success,
    ).toBe(false);
    expect(
      storefrontRobotsPolicySchema.safeParse({ index: 'false', follow: true, extra: true }).success,
    ).toBe(false);
  });
});

describe('storefrontRobotsPolicyResponseSchema', () => {
  it('accepts the envelope', () => {
    const body = { data: { index: false, follow: true } };
    expect(storefrontRobotsPolicyResponseSchema.parse(body)).toEqual(body);
  });

  it('accepts an envelope and a policy carrying members it does not know', () => {
    expect(
      storefrontRobotsPolicyResponseSchema.parse({
        data: { index: true, follow: false, maxSnippet: 0 },
        meta: { generatedAt: '2026-10-11T00:00:00.000Z' },
      }),
    ).toEqual({ data: { index: true, follow: false } });
  });

  it('rejects a bare policy, an empty envelope and the stored token as data', () => {
    expect(
      storefrontRobotsPolicyResponseSchema.safeParse({ index: false, follow: true }).success,
    ).toBe(false);
    expect(storefrontRobotsPolicyResponseSchema.safeParse({ data: {} }).success).toBe(false);
    expect(
      storefrontRobotsPolicyResponseSchema.safeParse({ data: 'NOINDEX, FOLLOW' }).success,
    ).toBe(false);
  });
});

/**
 * `specs/144-seo-search-engine-robots/contracts/crawler-policy.md` §4 — how a
 * crawler file is put together from the part the storefront generates and the
 * part an operator wrote.
 *
 * One function, because two things have to agree about the join: the file the
 * storefront serves and the preview the Admin UI shows of it.
 *
 * ## What "verbatim" means here
 *
 * Every character of the operator's text is served, unchanged and in order,
 * with two exceptions that are about line breaks and nothing else:
 *
 *  * a line break is served as a line feed however it was stored. A browser's
 *    text field always sends line feeds, an API client may send `CRLF`, and
 *    one file must not come out with two conventions in it depending on which
 *    of them saved last;
 *  * line breaks at the very end of the text are served as exactly one.
 *
 * (`specs/144-seo-search-engine-robots/tasks.md` T054 asked for `CRLF` to be
 * *preserved*; the definition above won, and the cases below hold it.)
 *
 * A third exception is not about line breaks: one byte order mark at the very
 * start of the text is not served. An editor puts it there unseen, and a
 * crawler that meets it does not recognise the line it is glued to.
 */
describe('composeCrawlerFile', () => {
  const BASE = 'User-Agent: *\nAllow: /\nDisallow: /cart\n\nSitemap: https://shop.example.com/sitemap.xml\n';

  it.each([
    ['the empty string', ''],
    ['spaces', '   '],
    ['line breaks', '\n\n'],
    ['CRLF line breaks and a tab', '\r\n\t\r\n'],
  ])('returns the base byte for byte when the extra text is %s', (_label, extra) => {
    expect(composeCrawlerFile(BASE, extra)).toBe(BASE);
    // …whatever the base ends with: it is not this function's to tidy.
    expect(composeCrawlerFile('no trailing break', extra)).toBe('no trailing break');
    expect(composeCrawlerFile('three breaks\n\n\n', extra)).toBe('three breaks\n\n\n');
  });

  it('appends the extra text after one blank line and ends with one line break', () => {
    expect(composeCrawlerFile(BASE, 'User-agent: GPTBot\nDisallow: /')).toBe(
      `${BASE}\nUser-agent: GPTBot\nDisallow: /\n`,
    );
  });

  it('separates by exactly one blank line whatever the base ends with', () => {
    const expected = 'base\n\nextra\n';
    expect(composeCrawlerFile('base', 'extra')).toBe(expected);
    expect(composeCrawlerFile('base\n', 'extra')).toBe(expected);
    expect(composeCrawlerFile('base\n\n\n', 'extra')).toBe(expected);
  });

  it('ends with exactly one line break however many the extra text ends with', () => {
    expect(composeCrawlerFile('base\n', 'extra\n')).toBe('base\n\nextra\n');
    expect(composeCrawlerFile('base\n', 'extra\n\n\n')).toBe('base\n\nextra\n');
    expect(composeCrawlerFile('base\n', 'extra\r\n\r\n')).toBe('base\n\nextra\n');
  });

  it('leaves everything inside the extra text as it was written', () => {
    const extra = [
      '# Zażółć gęślą jaźń — a comment, with non-ASCII and trailing spaces   ',
      '',
      '',
      '\tUser-agent:  GPTBot',
      'Disallow: /*?sort=',
      '  Crawl-delay: 10',
      '<script>alert(1)</script>',
    ].join('\n');
    expect(composeCrawlerFile('base\n', extra)).toBe(`base\n\n${extra}\n`);
  });

  it('keeps blank lines the extra text starts with', () => {
    expect(composeCrawlerFile('base\n', '\n\nextra')).toBe('base\n\n\n\nextra\n');
  });

  it('serves every line break as a line feed, whichever way it was stored', () => {
    const served = 'base\n\nUser-agent: a\nDisallow: /x\n\nUser-agent: b\nDisallow: /y\n';
    expect(
      composeCrawlerFile('base\n', 'User-agent: a\nDisallow: /x\n\nUser-agent: b\nDisallow: /y'),
    ).toBe(served);
    expect(
      composeCrawlerFile(
        'base\n',
        'User-agent: a\r\nDisallow: /x\r\n\r\nUser-agent: b\r\nDisallow: /y\r\n',
      ),
    ).toBe(served);
    expect(
      composeCrawlerFile('base\n', 'User-agent: a\rDisallow: /x\r\rUser-agent: b\rDisallow: /y'),
    ).toBe(served);
    // Mixed, as a text edited through two clients ends up.
    expect(
      composeCrawlerFile('base\n', 'User-agent: a\r\nDisallow: /x\n\rUser-agent: b\nDisallow: /y'),
    ).toBe(served);
    expect(served).not.toContain('\r');
  });

  /**
   * The function runs for every request of a public file, on text an operator
   * saved. Its cost has to be proportional to the text whatever the text is:
   * a pattern that re-scans a long run of line breaks from each of its
   * positions takes seconds on 64 KiB of them, during which the storefront
   * process answers nobody.
   *
   * Such a pattern took one to four and a half **seconds** on the shapes below
   * at 64 KiB. The time is compared across sizes rather than against a budget
   * (issue #612), so a slow host is not a failure and a quadratic path is.
   */
  describe('takes time proportional to the text, whatever the text is', () => {
    const LIMIT = 65_536;

    it.each<[string, (size: number) => string]>([
      ['line feeds, then a character', (size) => `${'\n'.repeat(size - 1)}x`],
      ['a character, line feeds, a character', (size) => `x${'\n'.repeat(size - 2)}x`],
      ['carriage returns, then a character', (size) => `${'\r'.repeat(size - 1)}x`],
      ['CRLF pairs, then a character', (size) => `${'\r\n'.repeat(size / 2 - 1)}x`],
      [
        'alternating line feeds and carriage returns, then a character',
        (size) => `${'\n\r'.repeat(size / 2 - 1)}x`,
      ],
      ['nothing but line feeds after one character', (size) => `x${'\n'.repeat(size - 1)}`],
      ['spaces and line feeds, then a character', (size) => `${' \n'.repeat(size / 2 - 1)}x`],
      ['byte order marks, then a character', (size) => `${'\uFEFF'.repeat(size - 1)}x`],
    ])('%s', async (_label, shape) => {
      const extra = shape(LIMIT);
      expect(extra.length).toBeLessThanOrEqual(LIMIT);
      const out = composeCrawlerFile('base\n', extra);
      const ratio = await growthRatio((text: string) => composeCrawlerFile('base\n', text), shape, LIMIT);
      expect(ratio, `${GROWTH}× the text, ${ratio.toFixed(2)}× the time`).toBeLessThan(LINEAR_BOUND);
      expect(out.startsWith('base\n\n')).toBe(true);
      expect(out.endsWith('\n')).toBe(true);
      expect(out.endsWith('\n\n')).toBe(false);
      expect(out).not.toContain('\r');
    });

    it('a base that is a long run of line feeds before its last character', async () => {
      // The base is this storefront's own and never looks like this; the
      // function is exported, and its cost should not depend on who calls it.
      const shape = (size: number) => `${'\n'.repeat(size / 2)}x${'\n'.repeat(size / 2)}`;
      const out = composeCrawlerFile(shape(2 * LIMIT), 'extra');
      const ratio = await growthRatio((base: string) => composeCrawlerFile(base, 'extra'), shape, 2 * LIMIT);
      expect(ratio, `${GROWTH}× the base, ${ratio.toFixed(2)}× the time`).toBeLessThan(LINEAR_BOUND);
      expect(out.endsWith('x\n\nextra\n')).toBe(true);
    });

    it('keeps the line breaks inside such a text — only their encoding and the trailing ones change', () => {
      expect(composeCrawlerFile('base\n', `${'\n'.repeat(1000)}x`)).toBe(
        `base\n\n${'\n'.repeat(1000)}x\n`,
      );
      expect(composeCrawlerFile('base\n', `x${'\r\n'.repeat(1000)}y${'\r'.repeat(1000)}`)).toBe(
        `base\n\nx${'\n'.repeat(1000)}y\n`,
      );
    });
  });

  /**
   * A byte order mark is invisible in every editor and is what some of them
   * put first in a file. Served, it is glued to the first line: a crawler does
   * not recognise `\uFEFFUser-agent: GPTBot` as the start of a group, so the
   * rules written under it attach to the group above — the generated `*`
   * group — and a `Disallow: /` meant for one crawler closes the site to all.
   */
  describe('a byte order mark at the start of the text', () => {
    const BOM = '\uFEFF';

    it('is not served', () => {
      expect(composeCrawlerFile('base\n', `${BOM}User-agent: GPTBot\nDisallow: /`)).toBe(
        'base\n\nUser-agent: GPTBot\nDisallow: /\n',
      );
    });

    it('is exactly one: a second one, and one anywhere else, are the operator’s characters', () => {
      expect(composeCrawlerFile('base\n', `${BOM}${BOM}User-agent: a`)).toBe(
        `base\n\n${BOM}User-agent: a\n`,
      );
      expect(composeCrawlerFile('base\n', `User-agent: a\n${BOM}Disallow: /x`)).toBe(
        `base\n\nUser-agent: a\n${BOM}Disallow: /x\n`,
      );
      expect(composeCrawlerFile('base\n', ` ${BOM}User-agent: a`)).toBe(
        `base\n\n ${BOM}User-agent: a\n`,
      );
    });

    it('alone, or with only whitespace after it, is an empty text', () => {
      expect(composeCrawlerFile('base\n', BOM)).toBe('base\n');
      expect(composeCrawlerFile('base\n', `${BOM}\r\n  \n`)).toBe('base\n');
    });

    it('is never removed from the base', () => {
      expect(composeCrawlerFile(`${BOM}base\n`, 'extra')).toBe(`${BOM}base\n\nextra\n`);
    });
  });

  it('never changes the base it was given', () => {
    // The system-generated rules are the storefront's; an operator's text can
    // follow them and cannot reach into them.
    const composed = composeCrawlerFile(BASE, 'Disallow: /');
    expect(composed.startsWith(BASE)).toBe(true);
  });
});

/**
 * `specs/144-seo-search-engine-robots/contracts/crawler-policy.md` §2 — what
 * `GET /api/v1/storefront/seo/crawler-files` answers.
 *
 * Tolerant of members it does not know and strict about the ones it names, for
 * the reason given at `storefrontRobotsPolicySchema`: a storefront is usually
 * older than its backend.
 */
describe('storefrontCrawlerFilesSchema', () => {
  const FILES = {
    index: false,
    follow: true,
    robotsTxtCustom: 'User-agent: GPTBot\nDisallow: /\n',
    llmsTxtAdditional: '',
    shop: { name: 'Endora Demo' },
  };

  it('accepts the documented shape', () => {
    expect(storefrontCrawlerFilesSchema.parse(FILES)).toEqual(FILES);
  });

  it('accepts empty texts and an empty shop name', () => {
    const empty = { ...FILES, robotsTxtCustom: '', shop: { name: '' } };
    expect(storefrontCrawlerFilesSchema.parse(empty)).toEqual(empty);
  });

  it('returns the texts exactly as given, line breaks included', () => {
    const text = '  first\r\n\r\n\tsecond \n';
    expect(
      storefrontCrawlerFilesSchema.parse({ ...FILES, robotsTxtCustom: text }).robotsTxtCustom,
    ).toBe(text);
  });

  it.each(['index', 'follow', 'robotsTxtCustom', 'llmsTxtAdditional', 'shop'] as const)(
    'rejects a missing %s',
    (member) => {
      const partial: Record<string, unknown> = { ...FILES };
      delete partial[member];
      expect(storefrontCrawlerFilesSchema.safeParse(partial).success).toBe(false);
    },
  );

  it('rejects a text that is not a string, and a shop without a name', () => {
    for (const wrong of [
      { ...FILES, robotsTxtCustom: null },
      { ...FILES, robotsTxtCustom: ['Disallow: /'] },
      { ...FILES, llmsTxtAdditional: 1 },
      { ...FILES, shop: {} },
      { ...FILES, shop: 'Endora Demo' },
      { ...FILES, shop: { name: null } },
      { ...FILES, index: 'false' },
    ]) {
      expect(storefrontCrawlerFilesSchema.safeParse(wrong).success).toBe(false);
    }
  });

  /**
   * `anonymousAccess` — whether the channel is open to anonymous visitors
   * (`specs/154-sales-channel-access/`). Additive: a backend older than it
   * never sends it, and an answer without it still parses.
   */
  describe('anonymousAccess', () => {
    it('is optional, and a boolean when it is there', () => {
      expect(storefrontCrawlerFilesSchema.parse(FILES)).not.toHaveProperty('anonymousAccess');
      for (const anonymousAccess of [true, false]) {
        expect(storefrontCrawlerFilesSchema.parse({ ...FILES, anonymousAccess }).anonymousAccess).toBe(
          anonymousAccess,
        );
      }
      for (const anonymousAccess of ['false', 0, null, {}]) {
        expect(storefrontCrawlerFilesSchema.safeParse({ ...FILES, anonymousAccess }).success).toBe(
          false,
        );
      }
    });
  });

  /**
   * `unreadable` — the members the backend could not read from what is stored
   * (`contracts/crawler-policy.md` §2.2). It is what lets `robots.txt` be
   * served while the channel's default robots is a value nobody can interpret:
   * the answer is still a `200`, and only a file that needs the named member
   * treats it as unknown.
   */
  describe('unreadable', () => {
    it('is optional: an answer without it has every member readable', () => {
      expect(storefrontCrawlerFilesSchema.parse(FILES)).not.toHaveProperty('unreadable');
    });

    it('accepts the two names this release sends, and an empty list', () => {
      for (const unreadable of [[], ['policy'], ['llmsTxtAdditional'], ['policy', 'llmsTxtAdditional']]) {
        expect(storefrontCrawlerFilesSchema.parse({ ...FILES, unreadable }).unreadable).toEqual(
          unreadable,
        );
      }
    });

    it('accepts a name it does not know: a later backend may add one', () => {
      expect(
        storefrontCrawlerFilesSchema.safeParse({ ...FILES, unreadable: ['shop'] }).success,
      ).toBe(true);
    });

    it('rejects anything that is not a list of names', () => {
      for (const unreadable of ['policy', true, null, [1], [null], { policy: true }]) {
        expect(storefrontCrawlerFilesSchema.safeParse({ ...FILES, unreadable }).success).toBe(
          false,
        );
      }
    });

    it('still requires every named member beside it: unreadable is said, not shown by absence', () => {
      const { index: _index, ...withoutIndex } = FILES;
      expect(
        storefrontCrawlerFilesSchema.safeParse({ ...withoutIndex, unreadable: ['policy'] }).success,
      ).toBe(false);
      expect(
        storefrontCrawlerFilesSchema.safeParse({
          ...FILES,
          llmsTxtAdditional: null,
          unreadable: ['llmsTxtAdditional'],
        }).success,
      ).toBe(false);
    });
  });

  it('rejects a text longer than any the backend accepts', () => {
    // The limit is in bytes and is enforced where the text is saved. A text of
    // that many bytes never has more characters than that, so a longer string
    // is one that did not come through that door.
    expect(CRAWLER_TEXT_MAX_BYTES).toBe(65_536);
    const atLimit = 'a'.repeat(CRAWLER_TEXT_MAX_BYTES);
    expect(
      storefrontCrawlerFilesSchema.safeParse({ ...FILES, robotsTxtCustom: atLimit }).success,
    ).toBe(true);
    expect(
      storefrontCrawlerFilesSchema.safeParse({ ...FILES, robotsTxtCustom: `${atLimit}a` }).success,
    ).toBe(false);
    expect(
      storefrontCrawlerFilesSchema.safeParse({ ...FILES, llmsTxtAdditional: `${atLimit}a` }).success,
    ).toBe(false);
  });

  it('accepts members it does not know, and drops them', () => {
    const parsed = storefrontCrawlerFilesSchema.parse({
      ...FILES,
      somethingNewer: true,
      shop: { name: 'Endora Demo', logoUrl: 'https://cdn.example.com/logo.png' },
    });
    expect(parsed).toEqual(FILES);
  });
});

describe('storefrontCrawlerFilesResponseSchema', () => {
  const FILES = {
    index: true,
    follow: true,
    robotsTxtCustom: '',
    llmsTxtAdditional: '',
    shop: { name: '' },
  };

  it('accepts the envelope, with or without members it does not know', () => {
    expect(storefrontCrawlerFilesResponseSchema.parse({ data: FILES })).toEqual({ data: FILES });
    expect(
      storefrontCrawlerFilesResponseSchema.parse({ data: FILES, meta: { a: 1 } }),
    ).toEqual({ data: FILES });
  });

  it('rejects the bare value, an empty envelope and a robots policy alone', () => {
    expect(storefrontCrawlerFilesResponseSchema.safeParse(FILES).success).toBe(false);
    expect(storefrontCrawlerFilesResponseSchema.safeParse({ data: {} }).success).toBe(false);
    expect(
      storefrontCrawlerFilesResponseSchema.safeParse({ data: { index: true, follow: true } })
        .success,
    ).toBe(false);
  });
});

/**
 * `specs/144-seo-search-engine-robots/contracts/admin-surfaces.md` §3 — what
 * `GET /api/v1/admin/seo/crawler-files/preview` is asked and answers.
 *
 * The response is read by the Admin UI, which is built from the same release
 * as the backend that answers it, so it is held strictly: a state the UI has
 * no words for is refused rather than rendered as a blank preview.
 */
describe('adminCrawlerFilePreviewQuerySchema', () => {
  it.each(['robots', 'llms'] as const)('accepts file=%s with a sales channel', (file) => {
    expect(
      adminCrawlerFilePreviewQuerySchema.parse({ file, salesChannelCode: 'pl' }),
    ).toEqual({ file, salesChannelCode: 'pl' });
  });

  it('accepts a query that names no sales channel: it asks about the system default one', () => {
    expect(adminCrawlerFilePreviewQuerySchema.parse({ file: 'robots' })).toEqual({ file: 'robots' });
  });

  it.each([
    ['an unknown file', { file: 'sitemap', salesChannelCode: 'pl' }],
    ['no file', { salesChannelCode: 'pl' }],
    ['an empty sales channel', { file: 'robots', salesChannelCode: '' }],
    ['a sales channel that is not a code', { file: 'robots', salesChannelCode: 'pl\r\nHost: x' }],
    ['a sales channel longer than a code', { file: 'robots', salesChannelCode: 'x'.repeat(65) }],
  ])('refuses %s', (_label, query) => {
    expect(adminCrawlerFilePreviewQuerySchema.safeParse(query).success).toBe(false);
  });

  it('names no address: a caller cannot say where the request goes', () => {
    expect(Object.keys(adminCrawlerFilePreviewQuerySchema.shape).sort()).toEqual([
      'file',
      'salesChannelCode',
    ]);
    expect(
      adminCrawlerFilePreviewQuerySchema.safeParse({
        file: 'robots',
        salesChannelCode: 'pl',
        url: 'http://169.254.169.254/',
      }).success,
    ).toBe(false);
  });
});

describe('adminCrawlerFilePreviewResponseSchema', () => {
  const BASE = 'User-agent: *\nAllow: /\n';
  const answer = (overrides: Record<string, unknown> = {}): unknown => ({
    data: {
      file: 'robots',
      salesChannelCode: 'pl',
      state: 'ok',
      base: BASE,
      savedExtra: 'User-agent: GPTBot\nDisallow: /\n',
      savedExtraSource: 'channel',
      channelsWithOwnValue: ['pl', 'de'],
      policy: { index: false, follow: false },
      storefront: { url: 'https://shop.example', source: 'setting' },
      ...overrides,
    },
  });

  it.each([
    ['ok', BASE],
    ['storefront-outdated', BASE],
    ['storefront-outdated', null],
    ['not-served', null],
    ['storefront-unreachable', null],
    ['address-unknown', null],
  ] as const)('accepts state %s with base %j', (state, base) => {
    expect(adminCrawlerFilePreviewResponseSchema.safeParse(answer({ state, base })).success).toBe(
      true,
    );
  });

  it('declares exactly the five states', () => {
    expect([...adminCrawlerFilePreviewStateSchema.options].sort()).toEqual([
      'address-unknown',
      'not-served',
      'ok',
      'storefront-outdated',
      'storefront-unreachable',
    ]);
  });

  it.each([
    ['an unknown state', { state: 'cached' }],
    ['an unknown source of the saved text', { savedExtraSource: 'env' }],
    ['an unknown source of the address', { storefront: { url: 'https://x', source: 'guess' } }],
    ['a policy with half of it missing', { policy: { index: true } }],
    ['a base that is not text', { base: 42 }],
  ])('refuses %s', (_label, overrides) => {
    expect(adminCrawlerFilePreviewResponseSchema.safeParse(answer(overrides)).success).toBe(false);
  });

  it.each(['channel', 'global', 'default'] as const)('accepts savedExtraSource %s', (source) => {
    expect(
      adminCrawlerFilePreviewResponseSchema.safeParse(answer({ savedExtraSource: source })).success,
    ).toBe(true);
  });

  it('never carries system rules it did not obtain: ok without a base is refused', () => {
    expect(
      adminCrawlerFilePreviewResponseSchema.safeParse(answer({ state: 'ok', base: null })).success,
    ).toBe(false);
  });

  it.each(['storefront-unreachable', 'address-unknown', 'not-served'] as const)(
    'refuses a base beside state %s, which obtained none',
    (state) => {
      expect(
        adminCrawlerFilePreviewResponseSchema.safeParse(answer({ state, base: BASE })).success,
      ).toBe(false);
    },
  );
});

// PR #2710 review (nit) — a writer of many overrides (a bulk import, its undo) announces them in
// events of at most SEO_META_CHANGED_MAX_TARGETS targets, through one helper rather than by hand.
describe('chunkSeoMetaChangedTargets', () => {
  const target = (n: number) => ({
    entityType: n % 2 === 0 ? ('category' as const) : ('cms_page' as const),
    entityId: `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`,
  });

  it('splits targets into events the schema accepts, in order, none lost', () => {
    const targets = Array.from({ length: 2 * SEO_META_CHANGED_MAX_TARGETS + 1 }, (_, n) => target(n));
    const chunks = chunkSeoMetaChangedTargets(targets);
    expect(chunks.map((chunk) => chunk.length)).toEqual([SEO_META_CHANGED_MAX_TARGETS, SEO_META_CHANGED_MAX_TARGETS, 1]);
    expect(chunks.flat()).toEqual(targets);
    for (const chunk of chunks) {
      const event = { eventId: 'e', occurredAt: '2026-12-17T00:00:00.000Z', targets: chunk };
      expect(seoMetaChangedEventSchema.safeParse(event).success).toBe(true);
    }
  });

  it('drops a repeated target, and answers no chunk for none', () => {
    expect(chunkSeoMetaChangedTargets([target(1), { ...target(1) }, target(2)])).toEqual([[target(1), target(2)]]);
    expect(chunkSeoMetaChangedTargets([])).toEqual([]);
  });
});

/** `specs/217-sitemap-index/contracts/` — the additive members of T004. */
describe('sitemap members (spec 217)', () => {
  const files = { index: true, follow: true, robotsTxtCustom: '', llmsTxtAdditional: '', shop: { name: '' } };
  it('reads a sitemap address, a null one, and an older backend that sends none', () => {
    const url = 'https://shop.example.com/sitemap.xml';
    expect(storefrontCrawlerFilesSchema.parse({ ...files, sitemapUrl: url }).sitemapUrl).toBe(url);
    expect(storefrontCrawlerFilesSchema.parse({ ...files, sitemapUrl: null }).sitemapUrl).toBeNull();
    expect(storefrontCrawlerFilesSchema.parse(files).sitemapUrl).toBeUndefined();
    expect(storefrontCrawlerFilesSchema.safeParse({ ...files, sitemapUrl: 'sitemap.xml' }).success).toBe(false);
  });

  it('describes a channel whose rebuild failed for a missing source', () => {
    const row = {
      generatedAt: null, byteSize: 0, urlCount: 0,
      salesChannelCode: 'pl', salesChannelName: 'PL', storefrontUrl: 'https://shop.example.com', storefrontUrlSource: 'setting',
      state: 'failed', advertised: 'yes', lastFailedAt: '2026-12-17T10:00:00.000Z', lastError: 'no source',
      failureCode: 'source_missing', missingSource: { type: 'widgets', contributorModuleId: 'widget_module' },
      servedGeneratedAt: null, servedAgeSeconds: null,
      hostCheck: { state: 'unchecked', configuredHost: 'shop.example.com', seenHost: null, lastMismatchAt: null, lastMatchAt: null },
      fileCount: 0, indexUrl: 'https://shop.example.com/sitemap.xml', sharedHostWith: [],
    };
    expect(sitemapChannelStatusSchema.parse(row)).toEqual(row);
    expect(sitemapChannelStatusSchema.safeParse({ ...row, state: 'elsewhere' }).success).toBe(false);
  });
});

/**
 * Spec 216 (FR-060; `specs/216-seo-metadata-import-export/contracts/ports.md` §11.1, §11.3,
 * `contracts/products-csv-seo.md` §1a) — the products file's SEO columns are one table of data, and
 * the per-cell check of `seo`'s write port is a method of its own.
 */
describe('SEO_PRODUCT_FILE_COLUMNS (spec 216, FR-060)', () => {
  it('holds the five columns of products-csv-seo.md §1a and the two of spec 220, by position', () => {
    expect(SEO_PRODUCT_FILE_COLUMNS).toEqual([
      { field: 'title', column: 'seo:title', position: 1, nullCell: 'empty_value', displayLength: SEO_TITLE_DISPLAY_LENGTH },
      { field: 'description', column: 'seo:description', position: 2, nullCell: 'empty_value', displayLength: SEO_DESCRIPTION_DISPLAY_LENGTH },
      { field: 'ogTitle', column: 'seo:ogTitle', position: 3, nullCell: 'empty_value' },
      { field: 'ogDescription', column: 'seo:ogDescription', position: 4, nullCell: 'empty_value' },
      { field: 'ogImageUrl', column: 'seo:ogImageUrl', position: 5, nullCell: 'empty_value' },
      { field: 'robots', column: 'seo:robots', position: 6, nullCell: 'not_emptyable' },
      { field: 'canonical', column: 'seo:canonical', position: 7, nullCell: 'not_emptyable' },
    ]);
    expect(SEO_TITLE_DISPLAY_LENGTH).toBe(60);
    expect(SEO_DESCRIPTION_DISPLAY_LENGTH).toBe(160);
  });

  it('spells each column as its family, seo:<field>', () => {
    for (const row of SEO_PRODUCT_FILE_COLUMNS) expect(row.column).toBe(`seo:${row.field}`);
  });

  it('accepts NULL exactly where the field scope set of the family takes an empty override', () => {
    const sets: Record<string, FieldScopeSpec> = PRODUCT_FIELD_SCOPE_SETS;
    for (const row of SEO_PRODUCT_FILE_COLUMNS) {
      expect(sets[row.column], row.column).toBeDefined();
      expect(row.nullCell === 'empty_value', row.column).toBe(sets[row.column]!.emptyable);
    }
  });

  it('is typed as rows, not as a literal tuple, so a row added later changes no type', () => {
    expectTypeOf(SEO_PRODUCT_FILE_COLUMNS).toEqualTypeOf<readonly SeoFileColumn[]>();
    expectTypeOf<(typeof SEO_PRODUCT_FILE_COLUMNS)[number]['field']>().toEqualTypeOf<string>();
    const later: SeoFileColumn = { field: 'later', column: 'seo:later', position: 8, nullCell: 'not_emptyable' };
    expect([...SEO_PRODUCT_FILE_COLUMNS, later]).toHaveLength(8);
  });

  it('SeoColumnFamily is open: any seo:<x> is one, a bare field is not', () => {
    const family: SeoColumnFamily = 'seo:anything';
    expect(family).toBe('seo:anything');
    // @ts-expect-error — a family carries the seo: prefix.
    const bare: SeoColumnFamily = 'title';
    expect(bare).toBe('title');
  });
});

describe('SeoProductMetaWritePort.checkCells (spec 216, ports.md §11.3)', () => {
  it('takes product cells and answers one outcome per cell, its refusal code a plain string', async () => {
    const cell: SeoProductCellCheck = { productId: 'p', scope: { level: 'global' }, field: 'robots', op: { op: 'set', value: 'x' } };
    const answers: SeoCellCheckAnswer[] = [{ ok: true, op: { op: 'set', value: 'x' } }, { ok: false, code: 'a_code_spec_220_adds' }];
    const port = {
      readWithin: async () => ({}),
      applyWithin: async () => ({ before: {}, after: {} }),
      checkCells: async (input: { cells: readonly SeoProductCellCheck[] }) => answers.slice(0, input.cells.length),
    } satisfies SeoProductMetaWritePort;
    expectTypeOf<Parameters<SeoProductMetaWritePort['checkCells']>[0]>().toEqualTypeOf<{ cells: readonly SeoProductCellCheck[] }>();
    expectTypeOf<ReturnType<SeoProductMetaWritePort['checkCells']>>().toEqualTypeOf<Promise<SeoCellCheckAnswer[]>>();
    expectTypeOf<Extract<SeoCellCheckAnswer, { ok: false }>['code']>().toEqualTypeOf<string>();
    expect(await port.checkCells({ cells: [cell, cell] })).toEqual(answers);
  });
});

/**
 * Spec 216 (`contracts/ports.md` §1; T038) — the read port of the override aggregate, products half:
 * `listProductOverrides` pages every product override row, its values keyed by the projection key
 * as stored (open, so a later column's value is listed with no type change). `exportSheetRows`
 * arrives with the sheet.
 */
describe('SeoMetaOverrideReadPort.listProductOverrides (spec 216, ports.md §1)', () => {
  it('pages SeoProductOverrideRow records whose values are an open record', async () => {
    const row: SeoProductOverrideRow = {
      productId: 'p',
      channelId: null,
      languageCode: null,
      values: { title: { own: 'T' }, description: { own: { empty: true } }, keywords: { own: 'drill' } },
    };
    const port = {
      listProductOverrides: async (cursor: string | null, limit: number) => ({ rows: cursor === null && limit > 0 ? [row] : [], next: null }),
      exportSheetRows: async () => ({ rows: [], next: null }),
    } satisfies SeoMetaOverrideReadPort;
    expect(await port.listProductOverrides(null, 500)).toEqual({ rows: [row], next: null });
    expectTypeOf<SeoProductOverrideRow['values']>().toEqualTypeOf<Readonly<Record<string, SeoProductMetaOwnValue>>>();
    expectTypeOf<keyof SeoMetaOverrideReadPort>().toEqualTypeOf<'listProductOverrides' | 'exportSheetRows'>();
  });
});

describe('the SEO metadata sheet (spec 216, seo-meta-sheet.md §2, §2a)', () => {
  it('bounds a file and the undo history', () => {
    expect(SEO_META_SHEET_ROWS_MAX).toBe(50_000);
    expect(SEO_META_IMPORT_UNDO_DEPTH).toBe(20);
  });

  it('holds the value columns after the identity columns, NULL refused in each', () => {
    expect(SEO_META_SHEET_VALUE_COLUMNS).toEqual([
      { field: 'title', column: 'title', position: 5, nullCell: 'not_emptyable', displayLength: SEO_TITLE_DISPLAY_LENGTH },
      { field: 'description', column: 'description', position: 6, nullCell: 'not_emptyable', displayLength: SEO_DESCRIPTION_DISPLAY_LENGTH },
      { field: 'ogTitle', column: 'ogTitle', position: 7, nullCell: 'not_emptyable' },
      { field: 'ogDescription', column: 'ogDescription', position: 8, nullCell: 'not_emptyable' },
      { field: 'ogImageUrl', column: 'ogImageUrl', position: 9, nullCell: 'not_emptyable' },
      { field: 'robots', column: 'robots', position: 10, nullCell: 'not_emptyable' },
      { field: 'canonical', column: 'canonical', position: 11, nullCell: 'not_emptyable' },
    ]);
    expectTypeOf<SeoSheetCellOp['op']>().toEqualTypeOf<'set' | 'inherit'>();
    expect(SEO_META_SHEET_COLUMNS).toEqual([
      'entity_type', 'id', 'key', 'language', 'title', 'description', 'ogTitle', 'ogDescription', 'ogImageUrl', 'robots', 'canonical',
    ]);
    expectTypeOf(SEO_META_SHEET_VALUE_COLUMNS).toEqualTypeOf<readonly SeoFileColumn[]>();
    expectTypeOf(SEO_META_SHEET_COLUMNS).toEqualTypeOf<readonly string[]>();
  });

  const outcomes = { created: 1, updated: 0, removed: 0, unchanged: 0, refused: 0 };
  const id = '21600000-0000-4000-8000-000000000001';

  it('the report requires importId, and its positions are 0-based indexes', () => {
    const report: SeoMetaImportReport = {
      dryRun: true,
      outcomes,
      importId: null,
      errors: [{ index: 0, code: 'not_found' }],
      fieldErrors: [{ index: 1, column: 'title', code: 'too_long' }],
      warnings: [
        { kind: 'seo_display_length', column: 'title', limit: 60, rows: 1, firstIndexes: [0] },
        { kind: 'language_not_offered', language: 'de-DE', rows: 2 },
        { kind: 'key_differs', index: 0 },
      ],
    };
    expect(seoMetaImportReportSchema.parse(report)).toEqual(report);
    const { importId: _importId, ...withoutId } = report;
    expect(seoMetaImportReportSchema.safeParse(withoutId).success).toBe(false);
    expect(seoMetaImportReportSchema.safeParse({ ...report, errors: [{ index: -1, code: 'x' }] }).success).toBe(false);
  });

  it('the list and the undo answers parse', () => {
    const listed = {
      id, createdAt: '2026-12-23T10:00:00.000Z', fileName: null, importedByAdminUserId: id, importedByName: null,
      counts: outcomes, revertible: true, undoStatus: 'none', revertedAt: null,
    };
    expect(seoMetaImportListResponseSchema.parse({ data: [listed] })).toEqual({ data: [listed] });
    const undo = {
      reverted: 1, conflictCount: 1, undoStatus: 'partially_reverted',
      conflicts: [{ entityType: 'category', entityId: id, key: 'drills', language: 'pl-PL', reason: 'changed_since_operation' }],
    };
    expect(seoMetaImportRevertResponseSchema.parse({ data: undo })).toEqual({ data: undo });
  });

  it('the port takes the row identity as the file wrote it', async () => {
    const port = {
      importOverrides: async (rows, options) => ({
        dryRun: options.dryRun, outcomes: { ...outcomes, created: rows.length }, importId: null, errors: [], fieldErrors: [], warnings: [],
      }),
    } satisfies SeoMetaOverrideCommandPort;
    const row: SeoMetaSheetRow = { entityType: 'anything', language: 'x', cells: { title: { op: 'set', value: 'T' }, robots: { op: 'inherit' } } };
    expect((await port.importOverrides([row], { dryRun: true })).outcomes.created).toBe(1);
  });
});

/** `specs/218-filter-landing-pages/contracts/seo-listing-robots.md` §2 and §3. */
describe('the robots policy of filtered listings', () => {
  const base = { index: true, follow: true };

  it('is an optional member of the robots policy, and an unknown member of it is dropped', () => {
    expect(storefrontRobotsPolicySchema.parse(base)).toEqual(base);
    expect(storefrontRobotsPolicySchema.parse({ ...base, listings: { noindexFromFilterCount: 2, later: 1 } })).toEqual({
      ...base,
      listings: { noindexFromFilterCount: 2 },
    });
    expect(storefrontRobotsPolicySchema.parse({ ...base, listings: { noindexFromFilterCount: null } }).listings).toEqual({
      noindexFromFilterCount: null,
    });
  });

  it.each([[0], [-1], [1.5], ['2'], [undefined]])('refuses a threshold of %j', (noindexFromFilterCount) => {
    expect(storefrontRobotsPolicySchema.safeParse({ ...base, listings: { noindexFromFilterCount } }).success).toBe(false);
  });

  const inputOf = (search: Readonly<Record<string, string | readonly string[]>>) => ({
    attributeFilters: Object.fromEntries(
      Object.entries(search).flatMap(([name, value]) => {
        const key = /^filter\[attr\.([^\]]+)\]$/.exec(name)?.[1];
        return key === undefined ? [] : [[key, typeof value === 'string' ? [value] : value]];
      }),
    ),
    hasPriceBound: 'minPrice' in search || 'maxPrice' in search,
    q: search['q'],
  });

  it.each(LISTING_ROBOTS_STATES)('counts the filters and reads the query of $name', ({ search, filterCount, hasQuery }) => {
    expect(listingFilterCount(inputOf(search))).toBe(filterCount);
    expect(listingHasQuery(search['q'])).toBe(hasQuery);
  });

  it.each(LISTING_ROBOTS_VECTORS)('$name → $noindex', ({ surface, state, policy, noindex }) => {
    expect(listingIsNoindex({ surface, ...inputOf(state.search) }, policy)).toBe(noindex);
  });

  it('follows whatever threshold the policy names', () => {
    const one = { surface: 'category', attributeFilters: { color: ['red'] }, hasPriceBound: false, q: undefined } as const;
    expect(listingIsNoindex(one, { noindexFromFilterCount: 1 })).toBe(true);
    expect(listingIsNoindex(one, { noindexFromFilterCount: 3 })).toBe(false);
  });
});

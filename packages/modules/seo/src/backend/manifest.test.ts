import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBundleKeywords } from '@endora-commerce/contracts';
import { manifest } from '../manifest.js';

/**
 * What `seo` declares for search engine robots
 * (`specs/144-seo-search-engine-robots/contracts/admin-surfaces.md` §1 and §5).
 *
 * Under `backend/` rather than beside `manifest.ts`: only the manifest is
 * published at the package's root subpath, and `manifests:generate` refuses a
 * sibling file there.
 */
describe('seo manifest — default robots', () => {
  const setting = manifest.settings?.settings.find((s) => s.code === 'seo.default_robots');

  it('declares the setting as a closed list in the seo group', () => {
    expect(setting).toBeDefined();
    expect(setting?.groupCode).toBe('seo');
    expect(setting?.valueType).toBe('string');
    expect(setting?.enumOptions).toEqual([
      'INDEX, FOLLOW',
      'NOINDEX, FOLLOW',
      'INDEX, NOFOLLOW',
      'NOINDEX, NOFOLLOW',
    ]);
  });

  it('defaults to no restriction, so an untouched instance behaves as before', () => {
    expect(setting?.defaultValue).toBe('INDEX, FOLLOW');
  });

  it('is shown on the Settings screen and can be set for any sales channel', () => {
    // Not hidden: the generic Settings screen is where it is edited. No
    // channel restriction: it takes an all-channels value and per-channel ones.
    expect(setting?.hidden).not.toBe(true);
    expect(setting?.salesChannelCodes).toBeUndefined();
  });

  it('keeps the activation control and adds nothing to it', () => {
    expect(manifest.activation).toEqual({ settingCode: 'seo.enabled', default: true });
  });
});

describe('seo manifest — CMS edge (spec 217, FR-075)', () => {
  it('degrades without cms, and says what an operator loses', () => {
    expect(manifest.dependencies).toEqual(['auth', 'catalog']);
    expect(manifest.nonBindingDependencies).toContainEqual(
      expect.objectContaining({
        moduleId: 'cms',
        name: 'cmsPageReadPort',
        kind: 'degrades-without',
        whenAbsent:
          'CMS pages get no meta tags and are withheld from the sitemap, which stays served. The SEO ' +
          'metadata sheet is not offered, and undoing its import names no CMS page by key.',
      }),
    );
  });
});

describe('seo manifest — custom robots.txt instructions', () => {
  const setting = manifest.settings?.settings.find((s) => s.code === 'seo.robots_txt_custom');

  it('declares a multi-line text in the seo group, empty by default', () => {
    expect(setting).toBeDefined();
    expect(setting?.groupCode).toBe('seo');
    expect(setting?.valueType).toBe('string');
    expect(setting?.multiline).toBe(true);
    expect(setting?.enumOptions).toBeUndefined();
    // Empty is what keeps an untouched instance's robots.txt what it was.
    expect(setting?.defaultValue).toBe('');
  });

  it('is shown on the Settings screen and can be set for any sales channel', () => {
    expect(setting?.hidden).not.toBe(true);
    expect(setting?.salesChannelCodes).toBeUndefined();
  });

  // Issue #1522 (UX audit SHELL-23) — the description is one row of the
  // Settings screen, at most 120 characters (`check:text-budget`). It keeps
  // the two facts an operator must have before typing; the rest (a group for
  // one crawler replaces the generated rules for it, the 64 KiB limit) is in
  // `docs/seo.md`, pinned by the bundle test below.
  it('says what an operator needs before writing a rule (FR-008)', () => {
    // Appended to the system-generated rules, never instead of them…
    expect(setting?.description).toMatch(/added after the generated robots\.txt rules/);
    // …and a Disallow is not a way out of search results.
    expect(setting?.description).toMatch(/To keep pages out of search results, use Default robots/);
    expect(setting?.description?.length).toBeLessThanOrEqual(120);
  });

  it('declares the refusal for a text over the limit', () => {
    expect(manifest.errorCodes).toContainEqual({ code: 'SEO_CRAWLER_TEXT_TOO_LARGE' });
  });

  it('declares the refusals of the sitemap admin routes (spec 217)', () => {
    expect(manifest.errorCodes).toContainEqual({ code: 'SITEMAP_NOT_BUILT' });
    // A rebuild of a channel that lists no sitemap would build nothing.
    expect(manifest.errorCodes).toContainEqual({ code: 'SITEMAP_NOT_ADVERTISED' });
  });

  it('declares the refusal of an import that cannot be undone (spec 216)', () => {
    expect(manifest.errorCodes).toContainEqual({ code: 'SEO_META_IMPORT_NOT_REVERTIBLE' });
  });
});

describe('seo manifest — additional llms.txt content', () => {
  const setting = manifest.settings?.settings.find((s) => s.code === 'seo.llms_txt_additional');

  it('declares a multi-line text in the seo group, empty by default', () => {
    expect(setting).toBeDefined();
    expect(setting?.groupCode).toBe('seo');
    expect(setting?.valueType).toBe('string');
    expect(setting?.multiline).toBe(true);
    expect(setting?.enumOptions).toBeUndefined();
    expect(setting?.defaultValue).toBe('');
  });

  it('is shown on the Settings screen and can be set for any sales channel', () => {
    expect(setting?.hidden).not.toBe(true);
    expect(setting?.salesChannelCodes).toBeUndefined();
  });

  it('says what an operator needs before writing it', () => {
    // It follows what the storefront generates, never replaces it…
    expect(setting?.description).toMatch(/added after the generated part of llms\.txt/);
    // …and the limit is named where the text is typed. That the file is
    // withdrawn with indexing (FR-027) is in `docs/seo.md` (issue #1522).
    expect(setting?.description).toMatch(/64 KiB/);
    expect(setting?.description?.length).toBeLessThanOrEqual(120);
  });

  it('declares the settings beside the activation control, and no other', () => {
    expect(manifest.settings?.settings.map((s) => s.code)).toEqual([
      'seo.enabled',
      'seo.default_robots',
      'seo.noindex_filtered_listings',
      'seo.robots_txt_custom',
      'seo.llms_txt_additional',
    ]);
  });
});

describe('seo manifest — command palette', () => {
  const action = (id: string) => manifest.actions?.find((a) => a.id === id);

  it('declares exactly the two actions', () => {
    expect(manifest.actions?.map((a) => a.id)).toEqual(['open-seo', 'open-search-engine-robots']);
  });

  it('opens the SEO screen for those who may use it', () => {
    expect(action('open-seo')).toMatchObject({
      targetRoute: '/seo',
      requiredPermission: 'catalog:read',
      icon: 'Search',
      labelKey: 'actions.openSeo.label',
      descriptionKey: 'actions.openSeo.description',
    });
  });

  it('opens the Settings screen for those who may read settings', () => {
    expect(action('open-search-engine-robots')).toMatchObject({
      targetRoute: '/settings',
      requiredPermission: 'settings:read',
      icon: 'Search',
      labelKey: 'actions.openSearchEngineRobots.label',
      descriptionKey: 'actions.openSearchEngineRobots.description',
    });
  });

  it('is findable by the words an operator would type', () => {
    const keywords = manifest.actions?.flatMap((a) => a.keywords ?? []) ?? [];
    for (const word of ['robots', 'noindex', 'llms', 'seo', 'sitemap']) {
      expect(keywords).toContain(word);
    }
    // Issue #573 — the Polish word is in `pl.json`, under the action's `keywordsKey`.
    const polish = JSON.parse(
      readFileSync(new URL('../../i18n/pl.json', import.meta.url), 'utf8'),
    ) as Record<string, string>;
    const key = action('open-search-engine-robots')?.keywordsKey ?? '';
    expect(parseBundleKeywords(polish[key] ?? '')).toContain('indeksowanie');
  });

  // Spec 216 (FR-051, `contracts/admin-api.md` §3): the SEO screen, where Recent imports and their
  // undo live, is found by "SEO import", "SEO export" and "meta" — English in the manifest, Polish
  // in `pl.json` under the action's `keywordsKey`, and the matching English entry in `en.json`.
  it('opens the SEO screen for the words of an SEO import or export', () => {
    const openSeo = action('open-seo');
    for (const word of ['seo import', 'seo export', 'meta']) {
      expect(openSeo?.keywords).toContain(word);
    }
    const bundle = (language: 'en' | 'pl'): Record<string, string> =>
      JSON.parse(readFileSync(new URL(`../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;
    const key = openSeo?.keywordsKey ?? '';
    expect(key).toBe('actions.openSeo.keywords');
    const polish = parseBundleKeywords(bundle('pl')[key] ?? '');
    for (const word of ['import SEO', 'eksport SEO', 'metadane']) expect(polish).toContain(word);
    const english = parseBundleKeywords(bundle('en')[key] ?? '');
    for (const word of ['SEO import', 'SEO export', 'metadata']) expect(english).toContain(word);
  });
});

describe('seo manifest — what switching the module off withdraws (FR-033)', () => {
  const activation = manifest.settings?.settings.find((s) => s.code === 'seo.enabled');

  // The consequence, not the topic: a description that merely mentions robots
  // would not tell an operator that switching the module off puts a noindex
  // sales channel back into search.
  const CONSEQUENCE = /noindex becomes indexable again/;

  it('says so beside the switch on the platform modules screen', () => {
    expect(manifest.description).toMatch(/Switching it off withdraws the default robots directive/);
    expect(manifest.description).toMatch(CONSEQUENCE);
  });

  // Spec 218 FR-073. Search pages are not mentioned: they stay out of search whether `seo` is on or off.
  it('says that filtered listings lose their directive too, and nothing about search pages', () => {
    expect(manifest.description).toMatch(/withdraws .*"do not index" directive from filtered listings/);
    expect(manifest.description).not.toMatch(/search (page|result)/i);
    for (const [language, said] of [['en', /directive from filtered listings/], ['pl', /z filtrowanych list/]] as const) {
      const text = readFileSync(new URL(`../../i18n/${language}.json`, import.meta.url), 'utf8');
      expect((JSON.parse(text) as Record<string, string>)['module.description']).toMatch(said);
    }
  });

  it('says so on the activation setting', () => {
    expect(activation?.description).toMatch(/sends no default robots directive/);
    expect(activation?.description).toMatch(CONSEQUENCE);
    // Switching the module off also stops serving llms.txt; the English must say so as the Polish does.
    expect(activation?.description).toMatch(/llms\.txt/);
  });
});

/**
 * The strings the manifest points at, in both shipped languages (FR-008).
 *
 * `settingLabels.<setting code>.name|description` is the key shape the Settings
 * screen resolves a setting's name and description from, in its owner module's
 * own bundle. The four choices are deliberately not here: they are the
 * directive tokens themselves and read the same in every language.
 */
describe('seo bundles', () => {
  const bundle = (language: string): Record<string, string> =>
    JSON.parse(
      readFileSync(new URL(`../../i18n/${language}.json`, import.meta.url), 'utf8'),
    ) as Record<string, string>;

  const KEYS = [
    'settingGroups.seo.name',
    'settingLabels.seo.enabled.name',
    'settingLabels.seo.enabled.description',
    'settingLabels.seo.default_robots.name',
    'settingLabels.seo.default_robots.description',
    'settingLabels.seo.robots_txt_custom.name',
    'settingLabels.seo.robots_txt_custom.description',
    'settingLabels.seo.llms_txt_additional.name',
    'settingLabels.seo.llms_txt_additional.description',
    ...(manifest.errorCodes ?? []).map(({ code }) => `errors.${code}`),
    ...(manifest.actions ?? []).flatMap((a) => (a.descriptionKey === undefined ? [a.labelKey] : [a.labelKey, a.descriptionKey])),
  ];

  it.each(['en', 'pl'])('%s carries every key', (language) => {
    const entries = bundle(language);
    for (const key of KEYS) {
      expect(entries[key], `${language}: ${key}`).toEqual(expect.stringMatching(/\S/));
    }
  });

  it('carries a name and a description key for every setting the manifest declares, and the group’s name', () => {
    // The keys the Settings screen resolves from the owner's bundle
    // (`settingLabels.<code>.name|description`, `settingGroups.<group>.name`).
    for (const language of ['en', 'pl']) {
      const entries = bundle(language);
      for (const setting of manifest.settings?.settings ?? []) {
        expect(entries[`settingLabels.${setting.code}.name`], `${language}: ${setting.code}`).toBeTruthy();
        expect(entries[`settingLabels.${setting.code}.description`], `${language}: ${setting.code}`).toBeTruthy();
      }
      for (const group of manifest.settings?.groups ?? []) {
        expect(entries[`settingGroups.${group.code}.name`], `${language}: ${group.code}`).toBeTruthy();
      }
    }
  });

  it('says in both languages, on the activation setting, what switching the module off withdraws (FR-033)', () => {
    const declared = manifest.settings?.settings.find((s) => s.code === 'seo.enabled');
    expect(bundle('en')['settingLabels.seo.enabled.name']).toBe(declared?.name);
    expect(bundle('en')['settingLabels.seo.enabled.description']).toBe(declared?.description);
    const polish = bundle('pl')['settingLabels.seo.enabled.description'];
    expect(polish).not.toBe(declared?.description);
    expect(polish).toMatch(/noindex znów staje się indeksowalny/);
    expect(polish).toMatch(/llms\.txt/);
  });

  it('keeps the English setting name and description in step with the manifest', () => {
    const declared = manifest.settings?.settings.find((s) => s.code === 'seo.default_robots');
    expect(bundle('en')['settingLabels.seo.default_robots.name']).toBe(declared?.name);
    expect(bundle('en')['settingLabels.seo.default_robots.description']).toBe(
      declared?.description,
    );
  });

  it('keeps the English name and description of the filtered-listings setting in step with the manifest, and labels its choices', () => {
    const declared = manifest.settings?.settings.find((s) => s.code === 'seo.noindex_filtered_listings');
    const prefix = 'settingLabels.seo.noindex_filtered_listings';
    expect(bundle('en')[`${prefix}.name`]).toBe(declared?.name);
    expect(bundle('en')[`${prefix}.description`]).toBe(declared?.description);
    for (const option of declared?.enumOptions ?? []) {
      expect(bundle('en')[`${prefix}.options.${option}`], option).toMatch(/\S/);
      expect(bundle('pl')[`${prefix}.options.${option}`], option).not.toBe(bundle('en')[`${prefix}.options.${option}`]);
    }
  });

  it('keeps the English name and description of the custom instructions in step with the manifest', () => {
    const declared = manifest.settings?.settings.find((s) => s.code === 'seo.robots_txt_custom');
    expect(bundle('en')['settingLabels.seo.robots_txt_custom.name']).toBe(declared?.name);
    expect(bundle('en')['settingLabels.seo.robots_txt_custom.description']).toBe(
      declared?.description,
    );
  });

  it('keeps the English name and description of the llms.txt content in step with the manifest', () => {
    const declared = manifest.settings?.settings.find((s) => s.code === 'seo.llms_txt_additional');
    expect(bundle('en')['settingLabels.seo.llms_txt_additional.name']).toBe(declared?.name);
    expect(bundle('en')['settingLabels.seo.llms_txt_additional.description']).toBe(
      declared?.description,
    );
  });

  // Issue #1522 (UX audit SHELL-23) — a setting's description is one row of
  // the Settings screen (at most 120 characters, `check:text-budget`). What
  // the long descriptions used to explain lives in the module's documentation
  // page now, so that is where it is pinned.
  it('says in Polish, too, where the llms.txt content and the robots.txt rules go', () => {
    const llms = bundle('pl')['settingLabels.seo.llms_txt_additional.description'];
    expect(llms).not.toBe(bundle('en')['settingLabels.seo.llms_txt_additional.description']);
    expect(llms).toMatch(/po generowanej części llms\.txt/);
    expect(llms).toMatch(/64 KiB/);
    const robots = bundle('pl')['settingLabels.seo.robots_txt_custom.description'];
    expect(robots).not.toBe(bundle('en')['settingLabels.seo.robots_txt_custom.description']);
    expect(robots).toMatch(/po generowanych regułach robots\.txt/);
  });

  it('keeps the long explanation of the crawler texts in the documentation page', () => {
    const page = readFileSync(new URL('../../docs/seo.md', import.meta.url), 'utf8');
    expect(page).toMatch(/64 KiB/);
    expect(page).toMatch(/User-agent/);
    expect(page).toMatch(/Disallow/);
    expect(page).toMatch(/noindex/);
  });

  it.each(['en', 'pl'])('names the limit in the %s refusal, from what the raise carries', (language) => {
    const sentence = bundle(language)['errors.SEO_CRAWLER_TEXT_TOO_LARGE'];
    expect(sentence).toContain('{maxBytes}');
    expect(sentence).toContain('{actualBytes}');
    expect(sentence).toContain('64 KiB');
  });

  it('translates the description rather than repeating the English one', () => {
    expect(bundle('pl')['settingLabels.seo.default_robots.description']).not.toBe(
      bundle('en')['settingLabels.seo.default_robots.description'],
    );
  });
});

/**
 * `specs/220-page-robots-canonical/` T020 — `contracts/directives-api.md` §6: the refusal's code, what
 * switching the module off now also withdraws, the words that find the SEO screen, and the redirect
 * edge's reason (FR-006, FR-051).
 */
describe('seo manifest — page robots and canonical (220)', () => {
  const bundle = (language: 'en' | 'pl') =>
    JSON.parse(readFileSync(new URL(`../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;

  it('declares SEO_CANONICAL_INVALID, with a sentence in both bundles', () => {
    expect(manifest.errorCodes).toContainEqual({ code: 'SEO_CANONICAL_INVALID' });
    for (const language of ['en', 'pl'] as const) {
      expect(bundle(language)['errors.SEO_CANONICAL_INVALID']).toBeTruthy();
    }
  });

  it("says switching it off withdraws every page's own directives and deletes nothing", () => {
    expect(manifest.description).toMatch(/every page's own robots directive and canonical override/);
    expect(manifest.description).toMatch(/nothing is deleted/);
    // The 144 consequence stays.
    expect(manifest.description).toMatch(/Switching it off withdraws the default robots directive/);
    expect(bundle('en')['module.description']).toBe(manifest.description);
    expect(bundle('pl')['module.description']).toMatch(/kanoniczn/);
  });

  it('is found by noindex and canonical, in both languages', () => {
    const openSeo = manifest.actions?.find((a) => a.id === 'open-seo');
    expect(openSeo?.keywords).toEqual(expect.arrayContaining(['noindex', 'canonical']));
    const polish = parseBundleKeywords(bundle('pl')[openSeo?.keywordsKey ?? ''] ?? '');
    expect(polish).toEqual(expect.arrayContaining(['noindex', 'kanoniczny']));
  });

  it('binds to no further module, and the redirect edge says what it now also withholds', () => {
    expect(manifest.dependencies).toEqual(['auth', 'catalog']);
    expect(manifest.nonBindingDependencies?.map((edge) => edge.moduleId)).toEqual(['cms', 'url_redirects', 'admin_users']);
    const redirects = manifest.nonBindingDependencies?.find((edge) => edge.moduleId === 'url_redirects');
    expect(redirects?.reason).toMatch(/and a canonical override whose target redirects is not active/);
  });
});

/**
 * `specs/217-sitemap-index/` T057a (FR-074, ruling OQ-3): the platform modules screen shows the
 * description beside the switch, so it says that switching `seo` off now also withdraws every
 * channel's sitemap and its `Sitemap:` line, beside the `NOINDEX` sentence.
 */
describe('seo manifest — what switching it off withdraws (217)', () => {
  const read = (language: string): Record<string, string> =>
    JSON.parse(readFileSync(new URL(`../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;

  it('says the sitemap and the Sitemap: line are withdrawn, beside the NOINDEX sentence', () => {
    expect(manifest.description).toMatch(/noindex becomes indexable again/);
    expect(manifest.description).toMatch(/every channel's sitemap/);
    expect(manifest.description).toMatch(/Sitemap: line in robots\.txt/);
    expect(manifest.description).toMatch(/discoverability/);
  });

  it('carries the same English in the bundle, and a Polish sentence that names the sitemap', () => {
    expect(read('en')['module.description']).toBe(manifest.description);
    const polish = read('pl')['module.description'];
    expect(polish).not.toBe(read('en')['module.description']);
    expect(polish).toMatch(/mapę witryny|mapy witryny/);
    expect(polish).toMatch(/Sitemap:/);
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NEWSLETTER_SETTING_CODES } from '@endora-commerce/contracts';
import { manifest } from '../manifest.js';

/**
 * The operator's switches for campaign engagement tracking.
 *
 * Under `backend/` rather than beside `manifest.ts`: only the manifest is
 * published at the package's root subpath, and `manifests:generate` refuses a
 * sibling file there.
 */
const SWITCHES = [
  NEWSLETTER_SETTING_CODES.TRACKING_OPENS_ENABLED,
  NEWSLETTER_SETTING_CODES.TRACKING_CLICKS_ENABLED,
];

function bundle(language: 'en' | 'pl'): Record<string, string> {
  return JSON.parse(readFileSync(new URL(`../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<
    string,
    string
  >;
}

describe('newsletter manifest — engagement tracking switches', () => {
  it.each(SWITCHES)('declares %s as a visible boolean in the newsletter group, off by default', (code) => {
    const setting = manifest.settings?.settings.find((s) => s.code === code);
    expect(setting).toBeDefined();
    expect(setting?.groupCode).toBe('newsletter');
    expect(setting?.valueType).toBe('boolean');
    // Off until an operator switches it on: nothing is tracked on an untouched instance.
    expect(setting?.defaultValue).toBe(false);
    expect(setting?.hidden).not.toBe(true);
    expect(setting?.description?.length ?? 0).toBeGreaterThan(0);
  });

  it.each(['en', 'pl'] as const)('names and describes both switches in the %s bundle', (language) => {
    const strings = bundle(language);
    for (const code of SWITCHES) {
      expect(strings[`settingLabels.${code}.name`]?.length ?? 0).toBeGreaterThan(0);
      expect(strings[`settingLabels.${code}.description`]?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('keeps the activation control as it was', () => {
    expect(manifest.activation).toEqual({
      settingCode: 'newsletter.enabled',
      default: true,
      keepsPersonalDataWhileOff: true,
    });
  });
});

/**
 * `specs/169-page-builder-contact-form/` US7, data-model §4 (T184) — the
 * prose `newsletter.Signup` gained with its subscriber attributes is
 * translatable with the rest of the block: an attribute's label and
 * placeholder, and the message for a required attribute left empty. The key,
 * the type and the snapshotted field label are data, not prose.
 */
describe('newsletter.Signup translatable paths (T184)', () => {
  const block = manifest.blocks?.find((entry) => entry.name === 'newsletter.Signup');
  const paths = (block?.translatable ?? []).map((entry) => entry.path);

  it('declares the attributes’ label and placeholder and the fields message', () => {
    expect(paths).toEqual(expect.arrayContaining(['attributes[].label', 'attributes[].placeholder', 'messages.fields']));
  });

  it('keeps every path it declared before', () => {
    expect(paths).toEqual(
      expect.arrayContaining([
        'heading',
        'text',
        'emailLabel',
        'placeholder',
        'buttonLabel',
        'topicsLegend',
        'topics[].label',
        'messages.pending',
        'messages.active',
        'messages.consent',
        'messages.email',
        'messages.topics',
        'messages.unavailable',
      ]),
    );
  });

  it('declares no data path as prose', () => {
    for (const path of ['attributes[].key', 'attributes[].type', 'attributes[].fieldLabel', 'topics[].tagCode', 'consents[].code']) {
      expect(paths).not.toContain(path);
    }
  });

  // `specs/196-newsletter-consents/` T048, research R-15: the footnote and the reload message are
  // prose; the legacy consent label is no longer displayed, so it is no longer offered for translation
  // (its stored value and translations are untouched).
  it('declares the footnote as a rich text and the reload message, and no longer the consent label', () => {
    expect(block?.translatable).toEqual(expect.arrayContaining([{ path: 'footnote', format: 'tiptap' }, { path: 'messages.consentReload' }]));
    expect(paths).not.toContain('consentLabel');
  });

  it('labels the new fields in English and in Polish', () => {
    for (const language of ['en', 'pl'] as const) {
      const keys = bundle(language);
      for (const key of [
        'blocks.signup.fields.consents.label',
        'blocks.signup.fields.consents.fields.code.label',
        'blocks.signup.fields.footnote.label',
        'blocks.signup.fields.legacyConsentLabel.label',
        'blocks.signup.fields.messages.fields.consentReload.label',
      ]) {
        expect(keys[key], `${language} ${key}`).toBeTruthy();
      }
      expect(keys, language).not.toHaveProperty('blocks.signup.fields.consentLabel.label');
    }
  });
});

/**
 * `specs/196-newsletter-consents/` T065, research R-14 — the `newsletter_consent` CMS block is no
 * longer seeded, so `cms` is no longer a dependency: with the CMS off the newsletter stays on, and
 * registration and the account page still offer its consents.
 */
describe('newsletter without cms (T065)', () => {
  it('does not depend on cms', () => {
    expect(manifest.dependencies).not.toContain('cms');
  });

  it('resolves no CMS block seed port when its routes register', async () => {
    const { registerModule } = await import('./index.js');
    const routes: Array<(app: unknown) => unknown> = [];
    const asked: string[] = [];
    const self: Record<string, unknown> = {};
    for (const option of ['singleton', 'scoped', 'transient', 'disposer']) self[option] = () => self;
    const noop = (): void => undefined;
    const cradle = new Proxy({} as Record<string, unknown>, {
      get(_target, name) {
        if (typeof name !== 'string') return undefined;
        asked.push(name);
        if (name === 'newsletterStorefrontRevalidator') return { setLogger: noop };
        if (name === 'newsletter') return async () => undefined;
        // Feature 196 — the maintenance clock builds no consumer where the process runs none.
        if (name === 'processRunsWorkers') return false;
        return { ensureBlock: async () => undefined, isPresent: () => true };
      },
    });
    const ctx = {
      module: { id: 'newsletter' },
      asFunction: () => self,
      asValue: () => self,
      di: { providePort: noop, register: noop },
      merge: { participate: noop },
      // 189 D-296.13 — the erasure grant, asked while registering.
      erasureGrant: noop,
      erasurePass: noop,
      subscribe: noop,
      onBoot: noop,
      routes: (register: (app: unknown) => unknown) => {
        routes.push(register);
      },
      worker: noop,
      cradle: () => cradle,
      log: { info: noop, warn: noop, error: noop, debug: noop },
    } as unknown as Parameters<typeof registerModule>[0];

    registerModule(ctx);
    for (const register of routes) await register({ log: { info: noop, warn: noop, error: noop }, addHook: noop });
    expect(asked).not.toContain('cmsBlockSeedPort');
    expect(asked).toContain('newsletter');
  });
});

/**
 * `specs/196-newsletter-consents/` T010 — the consent definitions' channel
 * bridge, declared by the module whose migration creates it (feature 120,
 * FR-015) and registered from its own boot hook. Empty means every channel
 * (data-model §2).
 */
describe('newsletter consent-definition channel bridge (T010)', () => {
  const BRIDGE = {
    entityType: 'newsletter-consent-definition',
    table: 'sales_channel_newsletter_consent_definitions',
    entityIdColumn: 'newsletter_consent_definition_id',
    emptyMeansEveryChannel: true,
  };

  it('declares the bridge on the ./backend subpath', async () => {
    const backend = await import('./index.js');
    expect(backend.salesChannelBridges).toEqual([BRIDGE]);
  });

  it('registers it on the platform registry from a boot hook', async () => {
    const { registerModule } = await import('./index.js');
    const registered: unknown[] = [];
    const emails: unknown[] = [];
    const boots: Array<() => unknown> = [];
    const self: Record<string, unknown> = {};
    for (const option of ['singleton', 'scoped', 'transient', 'disposer']) self[option] = () => self;
    const noop = (): void => undefined;
    const ctx = {
      asFunction: () => self,
      asValue: () => self,
      di: { providePort: noop, register: noop },
      merge: { participate: noop },
      // 189 D-296.13 — the erasure grant, asked while registering.
      erasureGrant: noop,
      erasurePass: noop,
      subscribe: noop,
      onBoot: (hook: () => unknown) => {
        boots.push(hook);
      },
      routes: noop,
      worker: noop,
      cradle: () => ({
        salesChannelBridgeRegistry: { register: (bridge: unknown) => registered.push(bridge) },
        emailDefaultsPort: { register: (code: string, _defaults: unknown, owner: string) => emails.push([code, owner]) },
      }),
      log: { info: noop, warn: noop, error: noop, debug: noop },
    } as unknown as Parameters<typeof registerModule>[0];

    registerModule(ctx);
    for (const boot of boots) await boot();
    expect(registered).toEqual([BRIDGE]);
    expect(emails).toEqual([
      ['newsletter_confirmation', 'newsletter'],
      ['newsletter_erasure_notice', 'newsletter'],
    ]);
  });
});

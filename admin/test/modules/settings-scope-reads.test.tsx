import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactNode } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DEFAULT_BRAND_TOKENS } from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';
import { BrandPage } from '../../../packages/modules/cms/src/admin/pages/BrandPage';
import { CategoryMappingPage } from '../../../packages/modules/product_feeds/src/admin/pages/CategoryMappingPage';
import { PwaPage } from '../../../packages/modules/pwa/src/admin/pages/PwaPage';
import { UrlKeysPanel } from '../../../packages/modules/blog/src/admin/components/UrlKeysPanel';
import { EmailBrandingPage } from '../../../packages/modules/transactional_emails/src/admin/pages/EmailBrandingPage';
import { DisplayModeOverridesPage } from '../../../packages/modules/price_lists/src/admin/pages/DisplayModeOverridesPage';

/**
 * Issue #3839 — a settings screen shows and stores only what belongs to the chosen channel,
 * language, provider or tab, however slow its read is and also when it fails.
 *
 * Every read is answered by the test, in the order it wants.
 */

const bundle = (module: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/${module}/i18n/en.json`), 'utf8')) as Record<string, string>;
const bundles = {
  core: bundle('_i18n'),
  cms: bundle('cms'),
  product_feeds: bundle('product_feeds'),
  pwa: bundle('pwa'),
  blog: bundle('blog'),
  transactional_emails: bundle('transactional_emails'),
  price_lists: bundle('price_lists'),
};

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const CHANNELS = [
  { id: A, code: 'a', name: { 'en-US': 'Shop A' }, active: true, defaultLanguage: 'en-US' },
  { id: B, code: 'b', name: { 'en-US': 'Shop B' }, active: true, defaultLanguage: 'en-US' },
];

interface Ask {
  url: string;
  answer: (value: unknown) => Promise<void>;
  fail: () => Promise<void>;
}
let asks: Ask[];
/** Reads a screen makes beside the one under test, answered at once. */
let atOnce: (url: string) => unknown;

/** The oldest unanswered read whose address holds `part`. */
async function ask(part: string): Promise<Ask> {
  await waitFor(() => expect(asks.map((a) => a.url)).toContainEqual(expect.stringContaining(part)));
  return asks.splice(
    asks.findIndex((a) => a.url.includes(part)),
    1,
  )[0]!;
}

function mount(children: ReactNode, present: string): ReturnType<typeof renderWithI18n> {
  return renderWithI18n(
    <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
      {withSession(<MemoryRouter>{children}</MemoryRouter>, {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: [present] }),
      })}
    </AppLanguageContext.Provider>,
    bundles,
  );
}

const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name }) as HTMLButtonElement;
const field = (name: string): HTMLInputElement => screen.getByRole('textbox', { name }) as HTMLInputElement;
const retry = (name = 'Retry'): HTMLButtonElement => button(name);

beforeEach(() => {
  asks = [];
  atOnce = () => undefined;
  vi.spyOn(apiClient, 'get').mockImplementation((url: string) => {
    if (url.includes('/sales-channels')) return Promise.resolve({ items: CHANNELS, page: 1, pageSize: 200, total: 2 } as never);
    const known = atOnce(url);
    if (known !== undefined) return Promise.resolve(known as never);
    return new Promise((ok, no) => {
      asks.push({
        url,
        answer: (value) => act(async () => ok(value as never)),
        fail: () => act(async () => no(new Error('no answer'))),
      });
    });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Brand', () => {
  const tokens = (primary: string): typeof DEFAULT_BRAND_TOKENS => ({
    ...DEFAULT_BRAND_TOKENS,
    colors: { ...DEFAULT_BRAND_TOKENS.colors, primary },
  });
  const read = (salesChannelId: string | null, own: string | null): unknown => ({
    data: {
      global: { tokens: tokens('#111111'), version: 3 },
      ...(salesChannelId ? { channel: { salesChannelId, tokens: own ? tokens(own) : null, version: 1 } } : {}),
      effective: tokens(own ?? '#111111'),
      warnings: [],
    },
  });
  const primary = (): HTMLElement | null => screen.queryByRole('button', { name: bundles.cms['brand.colors.primary']! });
  const save = (): HTMLButtonElement => button(bundles.cms['common.save']!);
  const choose = async (name: RegExp): Promise<void> => {
    fireEvent.click(screen.getByRole('combobox', { name: bundles.cms['brand.scope.channelLabel']! }));
    fireEvent.click(await screen.findByRole('option', { name }));
  };

  it('neither shows nor saves a channel’s set for another channel whose read failed', async () => {
    mount(<BrandPage />, 'cms');
    await (await ask('/brand-tokens')).answer(read(null, null));
    await choose(/Shop A/);
    await (await ask(A)).answer(read(A, null));
    fireEvent.click(button(bundles.cms['brand.scope.override']!));
    expect(save().disabled).toBe(false);

    await choose(/Shop B/);
    const slow = await ask(B);
    expect(save().disabled).toBe(true);
    expect(primary()).toBeNull();
    await slow.fail();

    expect(save().disabled).toBe(true);
    expect(primary()).toBeNull();
    fireEvent.click(retry(bundles.cms['brand.retry']));
    await (await ask(B)).answer(read(B, '#222222'));
    expect(primary()!.textContent).toContain('#222222');
    expect(save().disabled).toBe(false);
  });

  it('locks the form until the set is read again after a save', async () => {
    vi.spyOn(apiClient, 'put').mockResolvedValue({ data: { version: 4, warnings: [] } } as never);
    mount(<BrandPage />, 'cms');
    await (await ask('/brand-tokens')).answer(read(null, null));
    fireEvent.click(save());
    const again = await ask('/brand-tokens');
    expect((primary() as HTMLButtonElement).disabled).toBe(true);
    await again.answer(read(null, null));
    expect((primary() as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('Feed category mapping', () => {
  const row = (name: string): unknown => ({
    categoryId: 'c1',
    categoryName: name,
    categoryDepth: 0,
    origin: 'explicit',
    nodeExternalId: 'n1',
    nodeFullPath: 'Tools',
    inheritedFromCategoryName: null,
    stale: false,
  });

  beforeEach(() => {
    atOnce = (url) => {
      if (url.includes('/coverage')) {
        return { data: { totalCategories: 1, explicitlyMapped: 1, coveredByInheritance: 0, uncovered: 0, staleMappings: 0 } };
      }
      if (url.includes('/nodes')) return { data: [] };
      if (url.includes('/mappings')) return undefined;
      return { data: [{ providerCode: 'google_merchant', revision: '1' }, { providerCode: 'ceneo', revision: '1' }] };
    };
  });
  const provider = (code: string): void => {
    fireEvent.change(screen.getByRole('combobox', { name: bundles.product_feeds['mapping.provider']! }), { target: { value: code } });
  };

  it('takes the rows of the provider chosen before away, and keeps the last choice', async () => {
    mount(<CategoryMappingPage />, 'product_feeds');
    await (await ask('google_merchant')).answer({ data: [row('Google row')] });
    expect(screen.getByText('Google row')).toBeTruthy();

    provider('ceneo');
    expect(screen.queryByText('Google row')).toBeNull();
    const ceneo = await ask('ceneo');
    provider('google_merchant');
    await ceneo.answer({ data: [row('Ceneo row')] });
    expect(screen.getByText('Google row')).toBeTruthy();
    expect(screen.queryByText('Ceneo row')).toBeNull();
  });

  it('shows no rows of another provider after a failed read, and offers Retry', async () => {
    mount(<CategoryMappingPage />, 'product_feeds');
    await (await ask('google_merchant')).answer({ data: [row('Google row')] });
    provider('ceneo');
    await (await ask('ceneo')).fail();
    expect(screen.queryByText('Google row')).toBeNull();
    expect(screen.getByText(bundles.product_feeds['mapping.loadFailed']!)).toBeTruthy();
    fireEvent.click(retry());
    await (await ask('ceneo')).answer({ data: [row('Ceneo row')] });
    expect(screen.getByText('Ceneo row')).toBeTruthy();
  });

  it('does not put a mapping’s answer on the rows of a provider chosen meanwhile', async () => {
    let saved: (value: unknown) => void = () => {};
    const put = vi.spyOn(apiClient, 'put').mockReturnValue(new Promise((ok) => (saved = ok)) as never);
    mount(<CategoryMappingPage />, 'product_feeds');
    await (await ask('google_merchant')).answer({ data: [row('Google row')] });
    fireEvent.click(screen.getByRole('button', { name: /Clear/ }));
    await waitFor(() => expect(put).toHaveBeenCalled());
    provider('ceneo');
    await (await ask('ceneo')).answer({ data: [row('Ceneo row')] });
    await act(async () => saved({ data: { nodeExternalId: 'n9', nodeFullPath: 'Google path' } }));
    expect(screen.getByText('Ceneo row')).toBeTruthy();
    expect(screen.queryByText('Google path')).toBeNull();
  });
});

describe('PWA settings', () => {
  const config = (appName: string): unknown => ({
    salesChannelId: null,
    channelsWithOwnValues: [],
    appName,
    shortName: 'S',
    themeColor: '#1d4ed8',
    backgroundColor: '#fafafa',
    displayMode: 'standalone',
    iconAssetId: '',
    cachingEnabled: false,
    pushEnabled: true,
    vapidPublicKey: '',
    vapidPrivateKeyIsSet: false,
    fcmServiceAccountIsSet: false,
    orderStatusPushEnabled: false,
    quoteStatusPushEnabled: false,
  });
  beforeEach(() => {
    atOnce = (url) => (url.includes('/subscriptions') ? { active: 0, invalid: 0 } : undefined);
  });
  const scope = async (value: string): Promise<void> => {
    await screen.findByRole('option', { name: /Shop B/ });
    fireEvent.change(screen.getByRole('combobox', { name: bundles.pwa['settings.scope']! }), { target: { value } });
  };
  const appName = (): HTMLElement | null => screen.queryByRole('textbox', { name: bundles.pwa['settings.field.appName']! });
  const save = (): HTMLElement | null => screen.queryByRole('button', { name: bundles.pwa['settings.save']! });

  // Issue #3849 — *Global* names the channels a global save leaves alone; a channel says which it is.
  it('says which channels have settings of their own', async () => {
    mount(<PwaPage />, 'pwa');
    await (await ask('/pwa/config')).answer({ ...(config('All shops') as object), channelsWithOwnValues: [B] });
    expect(await screen.findByText(bundles.pwa['settings.scope.globalExcept']!.replace('{channels}', 'Shop B'))).toBeTruthy();

    await scope(B);
    await (await ask('/pwa/config')).answer({ ...(config('Shop of B') as object), channelsWithOwnValues: [B] });
    expect(screen.getByText(bundles.pwa['settings.scope.channelOwn']!)).toBeTruthy();

    await scope(A);
    await (await ask('/pwa/config')).answer({ ...(config('All shops') as object), channelsWithOwnValues: [B] });
    expect(screen.getByText(bundles.pwa['settings.scope.channelInherits']!)).toBeTruthy();
  });

  it('offers no form, and no Save, before the chosen channel’s settings are there', async () => {
    mount(<PwaPage />, 'pwa');
    await (await ask('/pwa/config')).answer(config('All shops'));
    expect(appName()).toHaveValue('All shops');

    await scope(A);
    expect(appName()).toBeNull();
    expect(save()).toBeNull();
    const first = await ask(A);
    await scope(B);
    await (await ask(B)).answer(config('Shop B app'));
    await first.answer(config('Shop A app'));
    expect(appName()).toHaveValue('Shop B app');
  });

  it('shows the error and Retry, and no form, when the read fails', async () => {
    mount(<PwaPage />, 'pwa');
    await (await ask('/pwa/config')).answer(config('All shops'));
    await scope(A);
    await (await ask(A)).fail();
    expect(appName()).toBeNull();
    expect(save()).toBeNull();
    fireEvent.click(retry());
    await (await ask(A)).answer(config('Shop A app'));
    expect(appName()).toHaveValue('Shop A app');
  });

  it('locks the form until the settings are read again after a save', async () => {
    vi.spyOn(apiClient, 'put').mockResolvedValue({ updated: 1 } as never);
    mount(<PwaPage />, 'pwa');
    await (await ask('/pwa/config')).answer(config('All shops'));
    fireEvent.click(save()!);
    const again = await ask('/pwa/config');
    expect(appName()).toBeDisabled();
    await again.answer(config('All shops'));
    expect(appName()).toBeEnabled();
  });

  it.each([
    ['an icon is uploaded', 'icon'],
    ['the push keys are generated', 'keys'],
  ])('keeps what was typed when %s', async (_, action) => {
    vi.spyOn(apiClient, 'post').mockResolvedValue({ data: {} } as never);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
    mount(<PwaPage />, 'pwa');
    await (await ask('/pwa/config')).answer(config('All shops'));
    fireEvent.change(appName()!, { target: { value: 'Typed name' } });
    if (action === 'icon') {
      fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'icon.png', { type: 'image/png' })] } });
    } else {
      fireEvent.click(button(bundles.pwa['settings.vapid.generate']!));
    }
    await (await ask('/pwa/config')).answer({
      ...(config('All shops') as object),
      iconAssetId: B,
      vapidPrivateKeyIsSet: true,
    });
    expect(appName()).toHaveValue('Typed name');
    expect(screen.getByText(action === 'icon' ? new RegExp(bundles.pwa['settings.icon.set']!) : bundles.pwa['settings.vapid.set']!)).toBeTruthy();

    // The next read is another channel's: nothing typed here goes there.
    await scope(A);
    await (await ask(A)).answer(config('Shop A app'));
    expect(appName()).toHaveValue('Shop A app');
  });
});

describe('Address of a blog post', () => {
  const keys = {
    data: {
      slug: 'drills',
      keys: [
        { languageCode: 'en-US', key: 'drills-en' },
        { languageCode: 'pl-PL', key: 'wiertarki' },
      ],
      effective: [],
      redirects: [],
      version: 1,
    },
  };
  const panel = (language: string): ReactNode => (
    <UrlKeysPanel kind="post" entityId={A} language={language} onSaved={() => {}} />
  );
  const input = (): HTMLInputElement => field(bundles.blog['urlKeys.key']!);
  const save = (): HTMLButtonElement => button(bundles.blog['urlKeys.save']!);

  it('never offers one language’s key for another', async () => {
    const { rerender } = mount(panel('en-US'), 'blog');
    await (await ask('/url-keys')).answer(keys);
    expect(input().value).toBe('drills-en');
    fireEvent.change(input(), { target: { value: 'power-drills' } });

    rerender(
      <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
        {withSession(<MemoryRouter>{panel('pl-PL')}</MemoryRouter>, {
          session: adminSession({ permissions: ['*'] }),
          presence: modulePresence({ present: ['blog'] }),
        })}
      </AppLanguageContext.Provider>,
    );
    expect(input().value).toBe('');
    expect(input().disabled).toBe(true);
    expect(save().disabled).toBe(true);
    await (await ask('/url-keys')).fail();
    expect(save().disabled).toBe(true);
    fireEvent.click(retry());
    await (await ask('/url-keys')).answer(keys);
    expect(input().value).toBe('wiertarki');
    expect(save().disabled).toBe(true);
  });
});

describe('Address of a blog post, after a former address is deleted', () => {
  it('keeps the key that was typed', async () => {
    const read = (redirects: unknown[], version: number): unknown => ({
      data: { slug: 'drills', keys: [{ languageCode: 'en-US', key: 'drills-en' }], effective: [], redirects, version },
    });
    vi.spyOn(apiClient, 'delete').mockResolvedValue(undefined as never);
    const put = vi.spyOn(apiClient, 'put').mockResolvedValue(read([], 3) as never);
    mount(<UrlKeysPanel kind="post" entityId={A} language="en-US" onSaved={() => {}} />, 'blog');
    await (await ask('/url-keys')).answer(read([{ id: 'r1', languageCode: 'en-US', key: 'old-drills' }], 1));
    const input = field(bundles.blog['urlKeys.key']!);
    fireEvent.change(input, { target: { value: 'power-drills' } });

    fireEvent.click(screen.getByRole('button', { name: /old-drills/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: bundles.blog['urlKeys.deleteRedirectConfirm']! }));
    await (await ask('/url-keys')).answer(read([], 2));
    expect(screen.queryByText('old-drills')).toBeNull();
    expect(input.value).toBe('power-drills');
    fireEvent.click(button(bundles.blog['urlKeys.save']!));
    await waitFor(() => expect(put).toHaveBeenCalledWith(expect.anything(), { keys: [{ languageCode: 'en-US', key: 'power-drills' }], version: 2 }));
  });
});

describe('E-mail branding', () => {
  const branding = (logoUrl: string, accentColor: string): unknown => ({
    data: {
      salesChannelId: null,
      logoAssetId: '',
      logoUrl,
      accentColor,
      headerBlockCode: 'default_email_header',
      footerBlockCode: 'default_email_footer',
      source: 'channel',
    },
  });

  it('keeps the values of the channel chosen last', async () => {
    atOnce = (url) => (url.endsWith('/branding') ? branding('', '#111111') : undefined);
    mount(<EmailBrandingPage />, 'transactional_emails');
    const accent = async (): Promise<HTMLElement> => screen.findByRole('button', { name: bundles.transactional_emails['branding.accent']! });
    expect((await accent()).textContent).toContain('#111111');
    await screen.findByRole('option', { name: 'Shop B' });
    const scope = screen.getByRole('combobox', { name: bundles.transactional_emails['editor.scope']! });
    fireEvent.change(scope, { target: { value: A } });
    const first = await ask(A);
    fireEvent.change(scope, { target: { value: B } });
    await (await ask(B)).answer(branding('', '#bbbbbb'));
    expect((await accent()).textContent).toContain('#bbbbbb');
    await first.answer(branding('', '#aaaaaa'));
    expect((await accent()).textContent).toContain('#bbbbbb');
  });
});

describe('Price display modes', () => {
  const list = (scope: string, targetId: string): unknown => ({
    data: { items: [{ scope, targetId, mode: 'net_only', updatedAt: '2026-10-22T10:00:00.000Z' }] },
  });
  beforeEach(() => {
    atOnce = (url) => {
      if (url.includes('/display-mode-overrides?')) return undefined;
      if (url.includes('/targets/')) return { data: { items: [] } };
      if (url.includes('/catalog/products')) return { data: [] };
      if (url.includes('/show-list-price')) return { data: { value: false } };
      if (url.includes('/admin/settings/')) return { defaultValue: 'gross_only' };
      return { data: { version: 1, preset: 'HY', categoryBeforeAttribute: true, depthMode: 'within_cell', cells: [] } };
    };
  });
  const tab = (name: string): void => {
    fireEvent.click(screen.getByRole('tab', { name }));
  };

  it('lists the overrides of the chosen tab only', async () => {
    mount(<DisplayModeOverridesPage />, 'price_lists');
    await (await ask('scope=organization')).answer(list('organization', 'org-1'));
    expect(screen.getByRole('table').textContent).toContain('org-1');

    tab('Category');
    const slow = await ask('scope=category');
    tab('Product');
    await (await ask('scope=product')).answer(list('product', 'product-1'));
    await slow.answer(list('category', 'category-1'));
    expect(screen.getByRole('table').textContent).toContain('product-1');

    tab('Category');
    await (await ask('scope=category')).fail();
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(retry());
    await (await ask('scope=category')).answer(list('category', 'category-1'));
    expect(screen.getByRole('table').textContent).toContain('category-1');
  });
});


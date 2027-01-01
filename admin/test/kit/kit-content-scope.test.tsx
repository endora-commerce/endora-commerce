import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { ContentLanguageTabs, ScopePicker } from '@endora-commerce/admin-kit/components';
import { apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * Feature 091, P8 — `ContentLanguageTabs` and `ScopePicker` are the kit's.
 *
 * Two things are asserted, and neither is what a props test would say.
 *
 * **The copy is `core`'s** (R-1, `admin-kit-surface.md` R6). Both components
 * read `useTranslation('cms')` until this merge request, over six keys `cms`'
 * bundle owned. Nothing about a namespace that does not carry a key is loud:
 * `resolver.ts` returns `` `${scope}.${key}` ``, so a component pointed at the
 * wrong namespace renders `core.scopePicker.title` into the operator's screen
 * and every existing test stays green, because those tests supply a
 * *passthrough* bundle in which the key and its value are the same string. So
 * the bundle here is `_i18n`'s **shipped** one, read off disk, and the
 * assertions name the English and Polish sentences.
 *
 * **The request is the kit's own** (P2's client exit). `ScopePicker` called
 * `sales_channels`' admin API client — the one entry
 * `cross-module-imports/cms.ts` held — and now builds both `GET`s from the
 * published `apiClient`. `apiClient` is stubbed at the **kit's `lib` barrel**,
 * which is the spelling the component resolves and the only one a test can
 * name, and the paths are asserted, because an exit that fetched from the wrong
 * endpoint would render an empty list and look like an empty catalogue.
 */

const REPO_ROOT = resolve(process.cwd(), '..');

function coreBundle(language: 'en' | 'pl'): Bundle {
  const raw = readFileSync(
    join(REPO_ROOT, 'packages/modules/_i18n/i18n', `${language}.json`),
    'utf8',
  );
  return { core: JSON.parse(raw) as Record<string, string> };
}

const EN = coreBundle('en');
const PL = coreBundle('pl');

function renderInCore(ui: ReactElement, language: 'en' | 'pl'): ReturnType<typeof render> {
  const bundle = language === 'en' ? EN : PL;
  const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
    <TranslationProvider language={language} initialBundle={bundle}>
      <>{children}</>
    </TranslationProvider>
  );
  return render(ui, { wrapper });
}

/** Every unresolved key renders as `core.<key>`; nothing else in the admin does. */
function expectNoRawKeys(container: HTMLElement): void {
  expect(container.innerHTML).not.toMatch(/\bcore\.[a-zA-Z]/);
}

describe('ContentLanguageTabs — the kit renders it from the shipped `core` bundle', () => {
  it('says so in English and in Polish when there is no language to offer', () => {
    const en = renderInCore(
      <ContentLanguageTabs languages={[]} activeLanguage={null} onChange={(): void => {}} />,
      'en',
    );
    expect(screen.getByText('No content languages selected.')).toBeTruthy();
    expectNoRawKeys(en.container);
    en.unmount();

    const pl = renderInCore(
      <ContentLanguageTabs languages={[]} activeLanguage={null} onChange={(): void => {}} />,
      'pl',
    );
    expect(screen.getByText('Nie wybrano języków treści.')).toBeTruthy();
    expectNoRawKeys(pl.container);
    pl.unmount();
  });

  it('labels the strip and marks the active tab', () => {
    const en = renderInCore(
      <ContentLanguageTabs
        languages={['en-US', 'pl-PL']}
        activeLanguage={'pl-PL'}
        onChange={(): void => {}}
      />,
      'en',
    );
    expect(screen.getByRole('tablist', { name: 'Content language' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'pl-PL' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'en-US' }).getAttribute('aria-selected')).toBe('false');
    expectNoRawKeys(en.container);
    en.unmount();
  });
});

describe('ScopePicker — the kit builds its own sales-channel requests', () => {
  const paths: string[] = [];

  beforeEach(() => {
    paths.length = 0;
    vi.spyOn(apiClient, 'get').mockImplementation((path: string) => {
      paths.push(path);
      if (path.startsWith('/api/v1/admin/sales-channels?')) {
        return Promise.resolve({
          items: [
            {
              id: 'channel-1',
              code: 'web',
              name: { 'en-US': 'Web store' },
              active: true,
              defaultLanguage: 'en-US',
            },
          ],
          page: 1,
          pageSize: 100,
          total: 1,
        } as never);
      }
      return Promise.resolve({
        id: 'channel-1',
        code: 'web',
        name: { 'en-US': 'Web store' },
        active: true,
        defaultLanguage: 'en-US',
        languages: ['en-US', 'pl-PL'],
      } as never);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists active channels off the published endpoint and renders `core` copy', async () => {
    const en = renderInCore(
      <ScopePicker
        value={{ salesChannelIds: [], languages: [] }}
        onChange={(): void => {}}
      />,
      'en',
    );

    await waitFor(() => expect(screen.getByText('Web store')).toBeTruthy());
    expect(paths).toEqual(['/api/v1/admin/sales-channels?activeOnly=true&pageSize=100']);
    expect(screen.getByText('Scope')).toBeTruthy();
    expect(screen.getByText('Languages')).toBeTruthy();
    expect(screen.getByText('Select at least one channel.')).toBeTruthy();
    expectNoRawKeys(en.container);
    en.unmount();
  });

  it('reads the selected channel by code for its languages, and speaks Polish', async () => {
    const pl = renderInCore(
      <ScopePicker
        value={{ salesChannelIds: ['channel-1'], languages: ['en-US'] }}
        onChange={(): void => {}}
      />,
      'pl',
    );

    await waitFor(() => expect(paths).toContain('/api/v1/admin/sales-channels/web'));
    await waitFor(() => expect(screen.getByText('pl-PL')).toBeTruthy());
    expect(screen.getByText('Zakres')).toBeTruthy();
    expect(screen.getByText('Języki')).toBeTruthy();
    expectNoRawKeys(pl.container);
    pl.unmount();
  });
});

/**
 * A stored scope must survive the window in which the channel's languages are
 * still in flight (found 2026-10-03 while proving PR #63 in a browser).
 *
 * The picker used to answer "which languages does this channel offer?" with
 * the channel's `defaultLanguage` until the per-channel read resolved, and a
 * pruning effect wrote that answer back through `onChange`. A page whose only
 * language was not the channel default therefore opened with nothing checked
 * and an empty canvas, and a page holding the default **and** another language
 * lost the other one silently — so the next save stored the shorter list. The
 * harness below holds the value in state the way every consumer does, so a
 * write-back is visible both as an `onChange` call and as what is rendered.
 */
describe('ScopePicker — a stored scope survives channel details loading late', () => {
  const CHANNEL = {
    id: 'channel-1',
    code: 'web',
    name: { 'en-US': 'Web store' },
    active: true,
    defaultLanguage: 'en-US',
  };

  let resolveDetail: (value: unknown) => void = () => {};
  let rejectDetail: (reason: unknown) => void = () => {};
  let detailRequests = 0;

  /** The per-channel read is in flight, so settling it now reaches this render. */
  async function detailRequested(): Promise<void> {
    await waitFor(() => expect(detailRequests).toBeGreaterThan(0));
  }

  beforeEach(() => {
    detailRequests = 0;
    vi.spyOn(apiClient, 'get').mockImplementation((path: string) => {
      if (path.startsWith('/api/v1/admin/sales-channels?')) {
        return Promise.resolve({ items: [CHANNEL], page: 1, pageSize: 100, total: 1 } as never);
      }
      detailRequests += 1;
      return new Promise((resolvePromise, rejectPromise) => {
        resolveDetail = resolvePromise;
        rejectDetail = rejectPromise;
      }) as never;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function Harness({
    initial,
    onChange,
  }: {
    initial: { salesChannelIds: string[]; languages: string[] };
    onChange: (value: { salesChannelIds: string[]; languages: string[] }) => void;
  }): ReactElement {
    const [value, setValue] = useState(initial);
    return (
      <>
        <ScopePicker
          value={value}
          onChange={(next): void => {
            onChange(next);
            setValue(next);
          }}
        />
        <output data-testid="stored-languages">{value.languages.join(',')}</output>
      </>
    );
  }

  function languageBox(language: string): HTMLInputElement {
    return screen.getByRole('checkbox', { name: language }) as HTMLInputElement;
  }

  it('keeps a non-default language and shows loading, not an empty selection, meanwhile', async () => {
    const onChange = vi.fn();
    renderInCore(
      <Harness initial={{ salesChannelIds: ['channel-1'], languages: ['pl-PL'] }} onChange={onChange} />,
      'en',
    );

    await waitFor(() => expect(screen.getByText('Web store')).toBeTruthy());
    await detailRequested();
    await waitFor(() => expect(screen.getByText('Loading channel languages…')).toBeTruthy());
    // While the channel's languages are unknown nothing is offered as unchecked.
    expect(screen.queryByRole('checkbox', { name: 'en-US' })).toBeNull();
    expect(screen.getByTestId('stored-languages').textContent).toBe('pl-PL');
    expect(onChange).not.toHaveBeenCalled();

    await act(async () => {
      resolveDetail({ ...CHANNEL, languages: ['en-US', 'pl-PL'] });
    });

    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'pl-PL' })).toBeTruthy());
    expect(languageBox('pl-PL').checked).toBe(true);
    expect(languageBox('en-US').checked).toBe(false);
    expect(screen.queryByText('Loading channel languages…')).toBeNull();
    expect(screen.getByTestId('stored-languages').textContent).toBe('pl-PL');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('keeps every language of a multi-language scope, so a save cannot shorten it', async () => {
    const onChange = vi.fn();
    renderInCore(
      <Harness
        initial={{ salesChannelIds: ['channel-1'], languages: ['en-US', 'pl-PL'] }}
        onChange={onChange}
      />,
      'en',
    );

    await waitFor(() => expect(screen.getByText('Web store')).toBeTruthy());
    await detailRequested();
    expect(screen.getByTestId('stored-languages').textContent).toBe('en-US,pl-PL');

    await act(async () => {
      resolveDetail({ ...CHANNEL, languages: ['en-US', 'pl-PL'] });
    });

    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'pl-PL' })).toBeTruthy());
    expect(languageBox('en-US').checked).toBe(true);
    expect(languageBox('pl-PL').checked).toBe(true);
    expect(screen.getByTestId('stored-languages').textContent).toBe('en-US,pl-PL');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows a stored language the channel no longer offers, checked, instead of dropping it', async () => {
    const onChange = vi.fn();
    renderInCore(
      <Harness initial={{ salesChannelIds: ['channel-1'], languages: ['de-DE'] }} onChange={onChange} />,
      'en',
    );

    await waitFor(() => expect(screen.getByText('Web store')).toBeTruthy());
    await detailRequested();
    await act(async () => {
      resolveDetail({ ...CHANNEL, languages: ['en-US', 'pl-PL'] });
    });

    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'de-DE' })).toBeTruthy());
    expect(languageBox('de-DE').checked).toBe(true);
    expect(onChange).not.toHaveBeenCalled();

    // The operator can still take it out themselves.
    await act(async () => {
      fireEvent.click(languageBox('de-DE'));
    });
    expect(onChange).toHaveBeenLastCalledWith({ salesChannelIds: ['channel-1'], languages: [] });
  });

  it('does not rewrite the scope when the channel read fails', async () => {
    const onChange = vi.fn();
    renderInCore(
      <Harness initial={{ salesChannelIds: ['channel-1'], languages: ['pl-PL'] }} onChange={onChange} />,
      'en',
    );

    await waitFor(() => expect(screen.getByText('Web store')).toBeTruthy());
    await detailRequested();
    await act(async () => {
      rejectDetail(new Error('channel read failed'));
    });

    await waitFor(() => expect(screen.getByText('channel read failed')).toBeTruthy());
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'pl-PL' })).toBeTruthy());
    expect(languageBox('pl-PL').checked).toBe(true);
    expect(screen.getByTestId('stored-languages').textContent).toBe('pl-PL');
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('ScopePicker — the languages are a group named by their label (issue #1599)', () => {
  beforeEach(() => {
    vi.spyOn(apiClient, 'get').mockImplementation((path: string) => {
      if (path.startsWith('/api/v1/admin/sales-channels?')) {
        return Promise.resolve({
          items: [{ id: 'channel-1', code: 'web', name: { 'en-US': 'Web store' }, active: true, defaultLanguage: 'en-US' }],
          page: 1,
          pageSize: 100,
          total: 1,
        } as never);
      }
      return Promise.resolve({
        id: 'channel-1',
        code: 'web',
        name: { 'en-US': 'Web store' },
        active: true,
        defaultLanguage: 'en-US',
        languages: ['en-US', 'pl-PL'],
      } as never);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('names the language checkboxes "Languages", and no <label> is left labelling nothing', async () => {
    const { container } = renderInCore(
      <ScopePicker value={{ salesChannelIds: ['channel-1'], languages: ['en-US'] }} onChange={(): void => {}} />,
      'en',
    );
    const group = await screen.findByRole('group', { name: 'Languages' });
    await waitFor(() => expect(within(group).getByRole('checkbox', { name: 'pl-PL' })).toBeTruthy());
    expect(within(group).getByRole('checkbox', { name: 'en-US' })).toBeTruthy();
    // Every <label> either points at a control or wraps one.
    const orphans = [...container.querySelectorAll('label')].filter(
      (label) => !label.htmlFor && !label.querySelector('input, button, select, textarea'),
    );
    expect(orphans.map((label) => label.textContent)).toEqual([]);
  });

  it('is named in Polish too', async () => {
    renderInCore(
      <ScopePicker value={{ salesChannelIds: [], languages: [] }} onChange={(): void => {}} />,
      'pl',
    );
    expect(await screen.findByRole('group', { name: 'Języki' })).toBeTruthy();
  });
});

describe('ScopePicker — a section of its host by default (issue #1503, SHELL-22; DS-03 #1437)', () => {
  beforeEach(() => {
    vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [], page: 1, pageSize: 100, total: 0 } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders as a section labelled by its heading, with no card of its own', async () => {
    const { container } = renderInCore(
      <ScopePicker value={{ salesChannelIds: [], languages: [] }} onChange={(): void => {}} />,
      'en',
    );
    await waitFor(() => expect(screen.getByText('Select at least one channel.')).toBeTruthy());
    expect(container.querySelector('[data-slot="card"]')).toBeNull();
    const section = screen.getByRole('region', { name: 'Scope' });
    expect(section.getAttribute('data-slot')).toBe('editor-section');
    expect(screen.getByRole('heading', { level: 2, name: 'Scope' })).toBeTruthy();
  });

  it('takes `chrome="card"` where it stands alone, and `titleAs` under a titled card', async () => {
    const { container } = renderInCore(
      <ScopePicker value={{ salesChannelIds: [], languages: [] }} onChange={(): void => {}} chrome="card" titleAs="h3" />,
      'en',
    );
    await waitFor(() => expect(screen.getByText('Select at least one channel.')).toBeTruthy());
    const card = container.querySelector('[data-slot="card"]');
    expect(card).not.toBeNull();
    expect(card!.querySelector('h3')).toHaveTextContent('Scope');
  });

  // Issue #1511 (CONTENT-01): the Page Builder shell draws one settings card, and its
  // groups — the scope among them — are `h3` sections inside it, not cards of their own.
  it('is mounted as an h3 section of the one settings card by every Page Builder editor', () => {
    for (const host of [
      'blog/src/admin/pages/BlogCategoryEditor.tsx',
      'blog/src/admin/pages/BlogPostEditor.tsx',
      'cms/src/admin/editors/BlockEditor.tsx',
      'cms/src/admin/editors/PageEditor.tsx',
      'cms/src/admin/editors/TemplateEditor.tsx',
    ]) {
      const source = readFileSync(join(REPO_ROOT, 'packages/modules', host), 'utf8');
      expect(source, host).toMatch(/<ScopePicker [^>]*titleAs="h3"/);
      expect(source, host).not.toMatch(/<ScopePicker [^>]*chrome="card"/);
    }
  });
});

/**
 * Issue #2597 — `ScopePicker` named a channel by its `en-US` name or its code,
 * whatever the admin language. A channel is named as every kit picker names
 * one: the admin's language, English, then any name, then its code.
 */
describe('ScopePicker — channel names follow the admin language', () => {
  const CHANNELS = [
    { id: 'channel-1', code: 'web', name: { 'en-US': 'Web store', 'de-DE': 'Webshop' }, active: true, defaultLanguage: 'en-US' },
    { id: 'channel-2', code: 'pl', name: { 'pl-PL': 'Sklep' }, active: true, defaultLanguage: 'pl-PL' },
  ];

  beforeEach(() => {
    vi.spyOn(apiClient, 'get').mockImplementation((path: string) => {
      if (path.startsWith('/api/v1/admin/sales-channels?')) {
        return Promise.resolve({ items: CHANNELS, page: 1, pageSize: 100, total: CHANNELS.length } as never);
      }
      return Promise.reject(new Error(`unexpected GET ${path}`)) as never;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('names a channel in a German admin’s language, and a Polish-only channel by its Polish name', async () => {
    render(
      <TranslationProvider language="de" initialBundle={EN} initialFallbackBundle={EN}>
        <ScopePicker value={{ salesChannelIds: [], languages: [] }} onChange={(): void => {}} />
      </TranslationProvider>,
    );
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(2));
    expect(screen.getByText('Webshop')).toBeTruthy();
    expect(screen.getByText('Sklep')).toBeTruthy();
    expect(screen.queryByText('Web store')).toBeNull();
  });

  it('names a channel in a Polish admin’s language', async () => {
    renderInCore(<ScopePicker value={{ salesChannelIds: [], languages: [] }} onChange={(): void => {}} />, 'pl');
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(2));
    expect(screen.getByText('Web store')).toBeTruthy();
    expect(screen.getByText('Sklep')).toBeTruthy();
  });
});

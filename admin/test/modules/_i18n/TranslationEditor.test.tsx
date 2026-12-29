import { useState, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { pressOnCommit } from '../../helpers/press-on-commit';
import type { TranslationEntry } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import {
  adminSession,
  everyDeclaredModule,
  modulePresence,
  renderWithSession,
} from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';
import { CHANNEL_ID, LANGUAGES, OTHER_CHANNEL_ID, messageEntry, pluralEntry } from './fixtures';

/**
 * Spec 206 WP-4 (#2420), T042, T043 and T045 — the editor side panel: one
 * field per plural category the target language requires (Polish 4, English
 * 2, Japanese 1) with a preview at counts exercising each; placeholder and tag
 * chips insert their tokens; the shared validator's findings show before a
 * save and refuse it; a save sends the contract's body; the server's 422
 * findings and a 409 version conflict are shown; revert (instance), reset
 * (channel), review (`base_changed`) and delete (`orphaned`) each call their
 * route; without `translations:write` the panel is read-only; axe finds nothing.
 */

const entrySpy = vi.fn();
const putSpy = vi.fn();
const deleteSpy = vi.fn();
const reviewSpy = vi.fn();
const orphanSpy = vi.fn();

vi.mock('../../../../packages/modules/_i18n/src/admin/api', () => ({
  listTranslations: vi.fn(),
  getTranslationSummary: vi.fn(),
  listTranslationLanguages: vi.fn(),
  getTranslationEntry: (...a: unknown[]) => entrySpy(...a),
  putTranslationOverride: (...a: unknown[]) => putSpy(...a),
  deleteTranslationOverride: (...a: unknown[]) => deleteSpy(...a),
  reviewTranslationOverride: (...a: unknown[]) => reviewSpy(...a),
  deleteTranslationOrphan: (...a: unknown[]) => orphanSpy(...a),
}));

const { TranslationEditor } = await import('../../../../packages/modules/_i18n/src/admin/components/TranslationEditor');

const EN = shippedCoreBundle('en');
const onClose = vi.fn();
const onChanged = vi.fn();

function renderEditor(
  options: { language?: string; scope?: string; scopeLabel?: string; permissions?: readonly string[]; target?: { namespace: string; key: string } } = {},
): ReturnType<typeof renderWithSession> {
  const target = options.target ?? { namespace: 'customer_accounts', key: 'greeting' };
  return renderWithSession(
    <TranslationEditor
      target={{ surface: 'platform', ...target }}
      language={options.language ?? 'pl'}
      scope={options.scope ?? 'instance'}
      {...(options.scopeLabel === undefined ? {} : { scopeLabel: options.scopeLabel })}
      languages={LANGUAGES}
      onClose={onClose}
      onChanged={onChanged}
    />,
    {
      session: adminSession({ permissions: options.permissions ?? ['translations:read', 'translations:write'] }),
      presence: modulePresence({ present: everyDeclaredModule() }),
      bundle: EN,
    },
  );
}

function withOverride(entry: TranslationEntry, language: string, status: 'current' | 'base_changed' | 'incompatible' | 'orphaned', extra: Record<string, unknown> = {}): TranslationEntry {
  const state = entry.perLanguage[language]!;
  return {
    ...entry,
    perLanguage: {
      ...entry.perLanguage,
      [language]: {
        ...state,
        effective: { other: 'Cześć, {name}' },
        inheritedFrom: null,
        override: { forms: { other: 'Cześć, {name}' }, status, revision: 4 },
        ...extra,
      },
    },
  };
}

const field = (name: RegExp | string): HTMLTextAreaElement => screen.getByRole('textbox', { name }) as HTMLTextAreaElement;
/** The confirmation opened over the editor — the second, topmost dialog. */
async function confirmDialog(): Promise<HTMLElement> {
  await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(2));
  return screen.getAllByRole('dialog').at(-1)!;
}

const saveButton = (): HTMLButtonElement => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;

describe('Settings → Translations — the editor (spec 206 WP-4)', () => {
  beforeEach(() => {
    for (const spy of [entrySpy, putSpy, deleteSpy, reviewSpy, orphanSpy, onClose, onChanged]) spy.mockReset();
    entrySpy.mockResolvedValue(messageEntry());
    putSpy.mockResolvedValue({ row: {}, warnings: [] });
    deleteSpy.mockResolvedValue(undefined);
    reviewSpy.mockResolvedValue(undefined);
    orphanSpy.mockResolvedValue(undefined);
  });

  describe('plural groups (FR-024, US3)', () => {
    beforeEach(() => entrySpy.mockResolvedValue(pluralEntry()));

    it('gives Polish four fields, each with its own preview', async () => {
      renderEditor({ language: 'pl', target: { namespace: 'carts', key: 'minicart.item_count' } });
      await waitFor(() => expect(screen.getAllByRole('textbox')).toHaveLength(4));
      for (const label of [/^One/, /^Few/, /^Many/, /^Other/]) expect(field(label)).toBeTruthy();
      expect(field(/^Few/).value).toBe('{count} produkty');
      // The preview renders each form at a count that selects it.
      const previews = screen.getAllByTestId('translation-preview');
      expect(previews.map((p) => p.textContent)).toEqual(['1 produkt', '2 produkty', '5 produktów', '1,5 produktu']);
    });

    it('gives English two fields and Japanese one', async () => {
      const { unmount } = renderEditor({ language: 'en', target: { namespace: 'carts', key: 'minicart.item_count' } });
      await waitFor(() => expect(screen.getAllByRole('textbox')).toHaveLength(2));
      unmount();
      renderEditor({ language: 'ja', target: { namespace: 'carts', key: 'minicart.item_count' } });
      await waitFor(() => expect(screen.getAllByRole('textbox')).toHaveLength(1));
      // No Japanese text ships: the English default is the source, the field opens empty (FR-011).
      expect(field(/^Other/).value).toBe('');
      expect(screen.getByText('{count} items')).toBeTruthy();
    });

    it('refuses a save missing a form and names it', async () => {
      renderEditor({ language: 'pl', target: { namespace: 'carts', key: 'minicart.item_count' } });
      await waitFor(() => expect(screen.getAllByRole('textbox')).toHaveLength(4));
      fireEvent.change(field(/^Many/), { target: { value: '' } });
      fireEvent.click(saveButton());
      expect(await screen.findByText(/Many: Write a text for this form/)).toBeTruthy();
      expect(putSpy).not.toHaveBeenCalled();
    });
  });

  describe('placeholders and tags (FR-025, FR-030, FR-033, FR-037, US5)', () => {
    it('inserts a placeholder chip at the caret and previews with sample values', async () => {
      renderEditor();
      await waitFor(() => expect(field(/^Text/).value).toBe('Witaj, {name}'));
      const input = field(/^Text/);
      fireEvent.change(input, { target: { value: 'Cześć, ' } });
      input.setSelectionRange(7, 7);
      fireEvent.focus(input);
      fireEvent.click(screen.getByRole('button', { name: 'Insert placeholder {name}' }));
      expect(field(/^Text/).value).toBe('Cześć, {name}');
      expect(screen.getByTestId('translation-preview').textContent).toBe('Cześć, name');
    });

    it('wraps a selection in a tag chip, and previews the tag as formatting', async () => {
      entrySpy.mockResolvedValue(
        messageEntry({
          key: 'terms',
          placeholders: [],
          tags: ['link'],
          reference: [{ language: 'en', forms: { other: 'Accept the <link>terms of sale</link>' } }],
          perLanguage: {
            pl: {
              effective: { other: 'Accept the <link>terms of sale</link>' },
              inheritedFrom: { layer: 'default', language: 'en' },
              requiredCategories: ['other'],
              chain: [],
            },
          },
        }),
      );
      renderEditor({ target: { namespace: 'customer_accounts', key: 'terms' } });
      const input = await screen.findByRole('textbox', { name: /^Text/ }) as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: 'Akceptuję regulamin' } });
      input.setSelectionRange(10, 19);
      fireEvent.focus(input);
      fireEvent.click(screen.getByRole('button', { name: 'Insert tag <link>' }));
      expect(field(/^Text/).value).toBe('Akceptuję <link>regulamin</link>');
      const preview = screen.getByTestId('translation-preview');
      expect(within(preview).getByText('regulamin').tagName).toBe('U');
    });

    it('refuses an unknown placeholder, listing the allowed ones', async () => {
      renderEditor();
      await waitFor(() => expect(field(/^Text/).value).toBe('Witaj, {name}'));
      fireEvent.change(field(/^Text/), { target: { value: 'Cześć, {customer}' } });
      fireEvent.click(saveButton());
      expect((await screen.findAllByText(/\{customer\} is not a placeholder of this text\. Allowed: \{name\}/)).length).toBeGreaterThan(0);
      expect(putSpy).not.toHaveBeenCalled();
    });

    it('refuses HTML', async () => {
      renderEditor();
      await waitFor(() => expect(field(/^Text/).value).toBe('Witaj, {name}'));
      fireEvent.change(field(/^Text/), { target: { value: 'Cześć, <a href="x">{name}</a>' } });
      fireEvent.click(saveButton());
      expect((await screen.findAllByText(/HTML is not allowed/)).length).toBeGreaterThan(0);
      expect(putSpy).not.toHaveBeenCalled();
    });

    it('saves with a warning when a placeholder is omitted, and sends the contract body', async () => {
      renderEditor();
      await waitFor(() => expect(field(/^Text/).value).toBe('Witaj, {name}'));
      fireEvent.change(field(/^Text/), { target: { value: 'Cześć!' } });
      fireEvent.blur(field(/^Text/));
      expect(await screen.findByText(/\{name\} is not used/)).toBeTruthy();
      fireEvent.click(saveButton());
      await waitFor(() => expect(putSpy).toHaveBeenCalledWith({
        surface: 'platform',
        namespace: 'customer_accounts',
        key: 'greeting',
        language: 'pl',
        salesChannelId: null,
        forms: { other: 'Cześć!' },
      }));
      await waitFor(() => expect(onChanged).toHaveBeenCalled());
    });

    it('shows the server’s findings on a 422', async () => {
      putSpy.mockRejectedValue(
        new ApiError(422, {
          error: {
            code: 'TRANSLATION_OVERRIDE_INVALID',
            message: 'invalid',
            details: { findings: [{ code: 'TOO_LONG', severity: 'error', form: 'other' }] },
          },
        } as never),
      );
      renderEditor();
      await waitFor(() => expect(field(/^Text/).value).toBe('Witaj, {name}'));
      fireEvent.change(field(/^Text/), { target: { value: 'Cześć, {name}' } });
      fireEvent.click(saveButton());
      expect((await screen.findAllByText(/longer than 2,000 characters/)).length).toBeGreaterThan(0);
    });
  });

  describe('scopes and statuses (FR-022, FR-023, FR-035, FR-044)', () => {
    it('reverts an instance override to the default, after confirming', async () => {
      entrySpy.mockResolvedValue(withOverride(messageEntry(), 'pl', 'current'));
      renderEditor();
      fireEvent.click(await screen.findByRole('button', { name: 'Revert to default' }));
      const confirm = await confirmDialog();
      fireEvent.click(within(confirm).getByRole('button', { name: 'Revert to default' }));
      await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith({
        surface: 'platform',
        namespace: 'customer_accounts',
        key: 'greeting',
        language: 'pl',
        salesChannelId: null,
        revision: 4,
      }));
      expect(screen.queryByRole('button', { name: 'Reset to inherited' })).toBeNull();
    });

    it('resets a channel override to inherited and shows where the text comes from', async () => {
      entrySpy.mockResolvedValue(
        withOverride(messageEntry(), 'pl', 'current', {
          chain: [
            { layer: 'channel', language: 'pl', forms: { other: 'Cześć, {name}' } },
            { layer: 'instance', language: 'pl', forms: { other: 'Dzień dobry, {name}' } },
          ],
        }),
      );
      renderEditor({ scope: CHANNEL_ID });
      expect(await screen.findByText('Dzień dobry, {name}')).toBeTruthy();
      expect(screen.getByText('Instance text')).toBeTruthy();
      expect(screen.getByText(/The admin always shows the instance wording/)).toBeTruthy();
      expect(entrySpy).toHaveBeenCalledWith(expect.objectContaining({ scope: CHANNEL_ID }));
      fireEvent.click(screen.getByRole('button', { name: 'Reset to inherited' }));
      const confirm = await confirmDialog();
      fireEvent.click(within(confirm).getByRole('button', { name: 'Reset to inherited' }));
      await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(expect.objectContaining({ salesChannelId: CHANNEL_ID, revision: 4 })));
      expect(screen.queryByRole('button', { name: 'Revert to default' })).toBeNull();
    });

    it('saves at a channel with the revision it opened', async () => {
      entrySpy.mockResolvedValue(withOverride(messageEntry(), 'pl', 'current'));
      renderEditor({ scope: CHANNEL_ID });
      await waitFor(() => expect(field(/^Text/).value).toBe('Cześć, {name}'));
      fireEvent.change(field(/^Text/), { target: { value: 'Hej, {name}' } });
      fireEvent.click(saveButton());
      await waitFor(() => expect(putSpy).toHaveBeenCalledWith(expect.objectContaining({ salesChannelId: CHANNEL_ID, revision: 4, forms: { other: 'Hej, {name}' } })));
    });

    it('shows the current text on a version conflict and loads it on request', async () => {
      entrySpy.mockResolvedValueOnce(withOverride(messageEntry(), 'pl', 'current'));
      entrySpy.mockResolvedValueOnce({
        ...withOverride(messageEntry(), 'pl', 'current'),
        perLanguage: {
          ...messageEntry().perLanguage,
          pl: { ...messageEntry().perLanguage.pl!, effective: { other: 'Siema, {name}' }, inheritedFrom: null, override: { forms: { other: 'Siema, {name}' }, status: 'current', revision: 5 } },
        },
      });
      putSpy.mockRejectedValue(new ApiError(409, { error: { code: 'VERSION_CONFLICT', message: 'changed' } } as never));
      renderEditor();
      await waitFor(() => expect(field(/^Text/).value).toBe('Cześć, {name}'));
      fireEvent.change(field(/^Text/), { target: { value: 'Hej, {name}' } });
      fireEvent.click(saveButton());
      expect(await screen.findByText(/Another administrator changed this text/)).toBeTruthy();
      // The current text is shown beside the draft before anything replaces the draft.
      const conflict = await screen.findByTestId('translation-conflict');
      expect(within(conflict).getByText('Your text')).toBeTruthy();
      expect(within(conflict).getByText('Hej, {name}')).toBeTruthy();
      expect(await within(conflict).findByText('Siema, {name}')).toBeTruthy();
      expect(field(/^Text/).value).toBe('Hej, {name}');
      fireEvent.click(screen.getByRole('button', { name: 'Load current text' }));
      await waitFor(() => expect(field(/^Text/).value).toBe('Siema, {name}'));
    });

    it('moves focus to the findings when Save is pressed as soon as the list behind has been read', async () => {
      let answer: () => void = () => undefined;
      function OverTheList(): ReactNode {
        const [read, setRead] = useState(false);
        answer = () => setRead(true);
        return (
          <>
            {read ? <p>The list is read</p> : null}
            <TranslationEditor
              target={{ surface: 'platform', namespace: 'customer_accounts', key: 'greeting' }}
              language="pl"
              scope="instance"
              languages={LANGUAGES}
              onClose={onClose}
              onChanged={onChanged}
            />
          </>
        );
      }
      entrySpy.mockResolvedValue(withOverride(messageEntry(), 'pl', 'current'));
      renderWithSession(<OverTheList />, {
        session: adminSession({ permissions: ['translations:read', 'translations:write'] }),
        presence: modulePresence({ present: everyDeclaredModule() }),
        bundle: EN,
      });
      await waitFor(() => expect(field(/^Text/).value).toBe('Cześć, {name}'));
      fireEvent.change(field(/^Text/), { target: { value: '' } });
      await pressOnCommit({
        after: () => setTimeout(answer, 5),
        ready: () => screen.queryByText('The list is read'),
        press: saveButton,
        then: () => expect(document.activeElement).toBe(screen.getByTestId('translation-findings-errors')),
      });
    });

    it('shows the old and new default of a needs-review override and marks it reviewed (US9)', async () => {
      entrySpy.mockResolvedValue(withOverride(messageEntry(), 'pl', 'base_changed', { previousBase: { other: 'Witamy, {name}' } }));
      renderEditor();
      expect(await screen.findByText('Witamy, {name}')).toBeTruthy();
      expect(screen.getByText('Translated from')).toBeTruthy();
      expect(screen.getByText('Current default')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Mark as reviewed' }));
      await waitFor(() => expect(reviewSpy).toHaveBeenCalledWith(expect.objectContaining({ key: 'greeting', language: 'pl', salesChannelId: null, revision: 4 })));
    });

    it('says an incompatible override is not applied', async () => {
      entrySpy.mockResolvedValue(withOverride(messageEntry(), 'pl', 'incompatible'));
      renderEditor();
      expect(await screen.findByText(/so it is not applied/)).toBeTruthy();
    });

    it('deletes an orphaned override, after confirming', async () => {
      entrySpy.mockResolvedValue(withOverride(messageEntry(), 'pl', 'orphaned'));
      renderEditor();
      fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
      const confirm = await confirmDialog();
      fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(orphanSpy).toHaveBeenCalledWith({
        surface: 'platform',
        namespace: 'customer_accounts',
        key: 'greeting',
        language: 'pl',
        salesChannelId: null,
      }));
    });
  });

  describe('review fixes (designer review of #2439)', () => {
    it('ties each refused form’s finding to its field, and moves focus to the summary above the fields', async () => {
      entrySpy.mockResolvedValue(pluralEntry());
      renderEditor({ language: 'pl', target: { namespace: 'carts', key: 'minicart.item_count' } });
      await waitFor(() => expect(screen.getAllByRole('textbox')).toHaveLength(4));
      fireEvent.change(field(/^Many/), { target: { value: '' } });
      fireEvent.click(saveButton());
      const summary = await screen.findByTestId('translation-findings-errors');
      await waitFor(() => expect(document.activeElement).toBe(summary));
      const many = field(/^Many/);
      expect(many.getAttribute('aria-invalid')).toBe('true');
      const describedBy = (many.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
      const described = describedBy.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
      expect(described).toMatch(/Write a text for this form/);
      expect(field(/^Few/).getAttribute('aria-invalid')).toBeNull();
      // The summary comes before the fields.
      expect(summary.compareDocumentPosition(many) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('shows a finding only for the form that was left, until a save is attempted', async () => {
      entrySpy.mockResolvedValue(pluralEntry());
      renderEditor({ language: 'pl', target: { namespace: 'carts', key: 'minicart.item_count' } });
      await waitFor(() => expect(screen.getAllByRole('textbox')).toHaveLength(4));
      fireEvent.change(field(/^Many/), { target: { value: '' } });
      fireEvent.change(field(/^Few/), { target: { value: '' } });
      fireEvent.blur(field(/^Many/));
      await waitFor(() => expect(field(/^Many/).getAttribute('aria-invalid')).toBe('true'));
      expect(field(/^Few/).getAttribute('aria-invalid')).toBeNull();
    });

    it('names the language and the scope in the title', async () => {
      renderEditor({ scope: CHANNEL_ID, scopeLabel: 'B2B' });
      expect(await screen.findByRole('dialog', { name: 'Edit translation: Polski · B2B' })).toBeTruthy();
    });

    it('says View, not Edit, to a reader without translations:write', async () => {
      renderEditor({ permissions: ['translations:read'] });
      expect(await screen.findByRole('dialog', { name: 'View translation: Polski · Whole instance' })).toBeTruthy();
    });

    it('keeps Save disabled until a text changes, so an unchanged inherited text is not saved', async () => {
      renderEditor();
      await waitFor(() => expect(field(/^Text/).value).toBe('Witaj, {name}'));
      expect(saveButton().disabled).toBe(true);
      fireEvent.change(field(/^Text/), { target: { value: 'Cześć, {name}' } });
      expect(saveButton().disabled).toBe(false);
      fireEvent.change(field(/^Text/), { target: { value: 'Witaj, {name}' } });
      expect(saveButton().disabled).toBe(true);
    });

    it('asks before Cancel drops a changed text, and closes at once when nothing changed', async () => {
      const { unmount } = renderEditor();
      await waitFor(() => expect(field(/^Text/).value).toBe('Witaj, {name}'));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(onClose).toHaveBeenCalledTimes(1);
      unmount();
      onClose.mockReset();

      renderEditor();
      await waitFor(() => expect(field(/^Text/).value).toBe('Witaj, {name}'));
      fireEvent.change(field(/^Text/), { target: { value: 'Cześć, {name}' } });
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(await screen.findByTestId('unsaved-changes-stay')).toBeTruthy();
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('unsaved-changes-discard'));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('asks before Escape drops a changed text', async () => {
      renderEditor();
      await waitFor(() => expect(field(/^Text/).value).toBe('Witaj, {name}'));
      fireEvent.change(field(/^Text/), { target: { value: 'Cześć, {name}' } });
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(await screen.findByTestId('unsaved-changes-stay')).toBeTruthy();
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('unsaved-changes-stay'));
      await waitFor(() => expect(screen.queryByTestId('unsaved-changes-stay')).toBeNull());
      expect(field(/^Text/).value).toBe('Cześć, {name}');
    });

    it('focuses the first field when it opens', async () => {
      renderEditor();
      await waitFor(() => expect(field(/^Text/).value).toBe('Witaj, {name}'));
      await waitFor(() => expect(document.activeElement).toBe(field(/^Text/)));
    });
  });

  describe('an orphan listed at the instance scope (WP-3 `override.salesChannelId`)', () => {
    function renderOrphan(permissions: readonly string[] = ['translations:read', 'translations:write']): void {
      renderWithSession(
        <TranslationEditor
          target={{ surface: 'platform', namespace: 'quote_requests', key: 'old.label' }}
          language="pl"
          scope="instance"
          scopeLabel="B2C"
          orphan={{ forms: { other: 'Stara etykieta' }, revision: 7, salesChannelId: OTHER_CHANNEL_ID }}
          languages={LANGUAGES}
          onClose={onClose}
          onChanged={onChanged}
        />,
        {
          session: adminSession({ permissions }),
          presence: modulePresence({ present: everyDeclaredModule() }),
          bundle: EN,
        },
      );
    }

    it('shows the stored text, says why, and deletes it for its own channel', async () => {
      renderOrphan();
      const dialog = await screen.findByRole('dialog', { name: 'Edit translation: Polski · B2C' });
      expect(within(dialog).getByText('Stara etykieta')).toBeTruthy();
      expect(within(dialog).getByText(/no longer exists/)).toBeTruthy();
      expect(within(dialog).queryByRole('textbox')).toBeNull();
      expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
      expect(entrySpy).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
      const confirm = await confirmDialog();
      fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(orphanSpy).toHaveBeenCalledWith({
        surface: 'platform',
        namespace: 'quote_requests',
        key: 'old.label',
        language: 'pl',
        salesChannelId: OTHER_CHANNEL_ID,
      }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
    });

    it('offers no Delete to a reader without translations:write', async () => {
      renderOrphan(['translations:read']);
      const dialog = await screen.findByRole('dialog', { name: 'View translation: Polski · B2C' });
      expect(within(dialog).getByText('Stara etykieta')).toBeTruthy();
      expect(within(dialog).queryByRole('button', { name: 'Delete' })).toBeNull();
    });
  });

  it('is read-only without translations:write (FR-060)', async () => {
    entrySpy.mockResolvedValue(withOverride(messageEntry(), 'pl', 'current'));
    renderEditor({ permissions: ['translations:read'] });
    await waitFor(() => expect(field(/^Text/).readOnly).toBe(true));
    expect(screen.getByText('You can view translations but not change them.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Revert to default' })).toBeNull();
  });

  it('has no axe violations', async () => {
    entrySpy.mockResolvedValue(pluralEntry());
    renderEditor({ target: { namespace: 'carts', key: 'minicart.item_count' } });
    await waitFor(() => expect(screen.getAllByRole('textbox')).toHaveLength(4));
    await expectNoAxeViolations(screen.getByRole('dialog'));
  });
});

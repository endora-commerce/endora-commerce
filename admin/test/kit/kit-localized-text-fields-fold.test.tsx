import { useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { LocalizedTextFields, foldsLocalizedTexts, type LocalizedTextFieldsProps } from '@endora-commerce/admin-kit/components';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { expectNoAxeViolations } from '../helpers/axe';
import coreEn from '../../../packages/modules/_i18n/i18n/en.json';
import corePl from '../../../packages/modules/_i18n/i18n/pl.json';

/**
 * Issue #3775 — more than two languages fold behind one button, for a form that
 * repeats the fields. Two, an English and Polish shop, are drawn as before.
 */

const offer = (editable: string[], patch: Partial<LocalizedTextFieldsProps['offer']> = {}): LocalizedTextFieldsProps['offer'] => ({
  editable,
  outside: [],
  degraded: null,
  ...patch,
});

function Host({ always, onBlur, ...props }: Partial<LocalizedTextFieldsProps> & { always?: string[]; onBlur?: () => void }): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <div onBlur={onBlur}>
      <LocalizedTextFields
        idBase="x"
        offer={offer(['en', 'pl', 'de'])}
        source="translationLanguages"
        values={{ en: 'Red', de: ' ' }}
        onChange={vi.fn()}
        fieldLabel={(language): string => `${language} label`}
        fold={{ name: 'Red', open, onOpenChange: setOpen, ...(always ? { always } : {}) }}
        {...props}
      />
    </div>
  );
}

const mount = (props: Parameters<typeof Host>[0] = {}, language: 'en' | 'pl' = 'en'): ReturnType<typeof renderWithI18n> =>
  renderWithI18n(<Host {...props} />, { core: (language === 'pl' ? corePl : coreEn) as Record<string, string> }, { language });
const fold = (): HTMLElement => screen.getByRole('button', { name: /^Translations: / });

describe('LocalizedTextFields, folded', () => {
  it('counts what it would draw, a language only a text holds included', () => {
    expect(foldsLocalizedTexts(offer(['en', 'pl']))).toBe(false);
    expect(foldsLocalizedTexts(offer(['en', 'pl', 'de']))).toBe(true);
    expect(foldsLocalizedTexts(offer(['en', 'pl'], { outside: ['fr'] }))).toBe(true);
  });

  it('draws two languages at once, with no button', () => {
    mount({ offer: offer(['en', 'pl']) });
    expect(screen.getAllByRole('textbox')).toHaveLength(2);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is closed at first, says how many are filled in, and names what they translate', async () => {
    const { container } = mount();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(fold()).toHaveTextContent('Translations: 1 of 3 filled in');
    expect(fold()).toHaveAccessibleName('Translations: 1 of 3 filled in, Red');
    expect(fold()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(fold());
    expect(fold()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('textbox').map((field) => field.getAttribute('lang'))).toEqual(['en', 'pl', 'de']);
    await expectNoAxeViolations(container);
  });

  it('says it in Polish', () => {
    mount({}, 'pl');
    expect(screen.getByRole('button')).toHaveTextContent('Tłumaczenia: 1 z 3');
  });

  it('leaves the focused field on closing, so what was typed is saved, and takes the focus', () => {
    const onBlur = vi.fn();
    mount({ onBlur });
    fireEvent.click(fold());
    screen.getByRole('textbox', { name: 'German label' }).focus();
    onBlur.mockClear();
    fireEvent.click(fold());
    expect(onBlur).toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(fold()).toHaveFocus();
  });

  it('keeps a required language in view, and the languages’ status line', () => {
    mount({ always: ['en'], offer: offer(['en', 'pl', 'de'], { degraded: 'failed' }) });
    expect(screen.getAllByRole('textbox').map((field) => field.getAttribute('lang'))).toEqual(['en']);
    expect(screen.getByRole('status')).toHaveTextContent((coreEn as Record<string, string>)['localizedTextFields.languages.failed']!);
  });

  it('is open while a folded text is refused, says it at that language, and stays open after', () => {
    const view = mount({ always: ['en'], errors: { de: 'Too long' } });
    const german = screen.getByRole('textbox', { name: 'German label' });
    expect(german).toHaveAttribute('aria-invalid', 'true');
    expect(german).toHaveAccessibleDescription('Too long');
    expect(screen.getByRole('textbox', { name: 'English label' })).not.toHaveAttribute('aria-invalid', 'true');
    // The button cannot hide the refusal.
    fireEvent.click(fold());
    expect(screen.getByRole('textbox', { name: 'German label' })).toBeInTheDocument();
    view.rerender(<Host always={['en']} />);
    expect(screen.getByRole('textbox', { name: 'German label' })).toBeInTheDocument();
  });

  it('stays closed for a refusal of a language in view', () => {
    mount({ always: ['en'], errors: { en: 'Missing' } });
    expect(screen.getByRole('textbox', { name: 'English label' })).toHaveAccessibleDescription('Missing');
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
  });
});

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { ApiError, cn, useAuth } from '@endora-commerce/admin-kit/lib';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  InlineStatus,
} from '@endora-commerce/admin-kit/ui';
import {
  getTranslationLanguages,
  useAppLanguage,
  setPreferredLanguage,
  useTranslation,
} from '@endora-commerce/admin-kit/i18n';
import type { TranslationLanguage, TranslationLanguageEntry } from '@endora-commerce/admin-kit/i18n';

/**
 * Compact language picker for the top bar (feature 019 / FR-017).
 *
 * Replaces the read-only PL/EN badge — clicking it opens a tiny menu so the
 * admin can switch the UI language from any screen. It is the one place the
 * preference is set: the profile's own language card was removed (issue #1553,
 * UX audit SHELL-17), because it repeated this menu with a second Save.
 *
 * The menu is the kit's `DropdownMenu` (issue #1783): arrow keys, Home/End,
 * type-ahead on the language name, Escape giving focus back to the trigger —
 * the contract every other admin menu keeps (Jakob's Law).
 *
 * It offers every enabled translation language (spec 206, FR-013), as
 * `GET /api/v1/admin/i18n/languages` lists them: each in its own name, so an
 * operator who landed in a language they cannot read still finds theirs, and a
 * partly translated one with its share of the interface ("Deutsch · 12%
 * translated"); the rest of it reads in English. The list is asked for once,
 * when the menu first opens; until it arrives, or if it cannot, the menu offers
 * the two shipped languages. No flags: a flag names a country, not a language.
 */
interface LanguageOption {
  code: TranslationLanguage;
  label: string;
  /** Set when `label` is the language's own name, written in that language. */
  nativeLanguage?: TranslationLanguage;
  /** Share of the interface translated, `0`–`1`; absent when unknown. */
  completeness?: number;
}

/**
 * The shipped languages, offered while the enabled list is unknown — each in its
 * own name, like the list the server sends, so the menu reads the same way
 * whether or not that list has arrived. A language's name for itself is data,
 * not interface copy, and is the same in every admin language.
 */
const SHIPPED_LANGUAGES: ReadonlyArray<LanguageOption> = [
  { code: 'en', label: 'English', nativeLanguage: 'en' },
  { code: 'pl', label: 'Polski', nativeLanguage: 'pl' },
];

export function LanguagePicker(): ReactNode {
  const t = useTranslation('core');
  const { language, setLanguage } = useAppLanguage();
  const { refresh } = useAuth();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const errorId = useId();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [enabled, setEnabled] = useState<TranslationLanguageEntry[] | null>(null);
  const listRequested = useRef(false);

  const loadLanguages = useCallback((): void => {
    if (listRequested.current) return;
    listRequested.current = true;
    getTranslationLanguages()
      .then(setEnabled)
      .catch((err: unknown) => {
        // The shipped pair stays on offer, and the next opening asks again.
        listRequested.current = false;
        if (import.meta.env.DEV) {
          console.warn('[i18n] language list fetch failed', err);
        }
      });
  }, []);

  const options = useMemo<LanguageOption[]>(() => {
    const listed: LanguageOption[] =
      enabled === null
        ? [...SHIPPED_LANGUAGES]
        : enabled.map(({ code, nativeLabel, completeness }) => ({
            code,
            label: nativeLabel,
            nativeLanguage: code,
            completeness,
          }));
    // The current language stays checkable even when the list no longer has it.
    return listed.some((option) => option.code === language)
      ? listed
      : [...listed, { code: language, label: language.toUpperCase() }];
  }, [enabled, language]);

  const percent = useMemo(
    () => new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 0 }),
    [language],
  );

  // A save error outlives the menu, which Radix dismisses itself; dismiss the
  // error the same two ways while the menu is closed — outside click, Escape.
  useEffect(() => {
    if (!saveFailed || open) return;
    const onPointer = (e: MouseEvent): void => {
      const node = wrapperRef.current;
      if (node && !node.contains(e.target as Node)) setSaveFailed(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setSaveFailed(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return (): void => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, saveFailed]);

  const onOpenChange = useCallback(
    (next: boolean): void => {
      // Busy, the trigger is `aria-disabled` rather than `disabled`, so it can
      // take focus back from the menu; it is this guard that keeps it shut.
      if (next && submitting) return;
      if (next) {
        setSaveFailed(false);
        loadLanguages();
      }
      setOpen(next);
    },
    [submitting, loadLanguages],
  );

  const pick = useCallback(
    async (next: TranslationLanguage): Promise<void> => {
      setOpen(false);
      if (next === language || submitting) return;
      const previous = language;
      setSaveFailed(false);
      setSubmitting(true);
      setLanguage(next);
      let saved = false;
      try {
        await setPreferredLanguage(next);
        saved = true;
        await refresh();
      } catch (err) {
        if (!saved) {
          setSaveFailed(true);
          // Roll back only when the preference save failed; a refresh failure
          // must not undo the language the server already stored.
          setLanguage(previous);
        }
        if (import.meta.env.DEV) {
          // eslint-disable-next-line no-console
          console.warn(
            '[i18n] preferred-language PATCH failed',
            err instanceof ApiError ? err.envelope.error : err,
          );
        }
      } finally {
        setSubmitting(false);
      }
    },
    [language, refresh, setLanguage, submitting],
  );

  return (
    <div ref={wrapperRef} className="relative lg:mx-1.5">
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            title={t('appShell.languageIndicator.label')}
            aria-label={t('appShell.languageIndicator.label')}
            aria-describedby={saveFailed ? errorId : undefined}
            aria-disabled={submitting || undefined}
            // A pill, not `.b2b-topbar__icon-btn`: that class fixes the box at
            // 34×34px, which clips the code + chevron pair. Same height,
            // colours and hover as the icon buttons beside it; the width grows.
            // On a coarse pointer the top bar's shared rule makes it 44 px (#1784).
            className={cn(
              'inline-flex h-[34px] cursor-pointer items-center gap-1.5 rounded-[var(--r-sm)] border border-transparent px-2.5',
              'text-[11px] font-semibold leading-none tracking-[0.5px] text-[var(--fg-muted)] transition-colors',
              'hover:bg-[var(--surface-sunken)] hover:text-[var(--fg)]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              'aria-disabled:cursor-default',
              open && 'bg-[var(--surface-sunken)]',
            )}
          >
            <span>{language.toUpperCase()}</span>
            <ChevronDown className="b2b-lang-picker__chevron" size={14} aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        {/* Radix names the menu by its trigger: "UI language". */}
        <DropdownMenuContent className="min-w-[180px]">
          <DropdownMenuRadioGroup
            value={language}
            onValueChange={(next): void => {
              void pick(next);
            }}
          >
            {options.map(({ code, label, nativeLanguage, completeness }) => (
              <DropdownMenuRadioItem
                key={code}
                value={code}
                // Type-ahead matches the name, not the code the entry starts with.
                textValue={label}
                className="text-[13px]"
              >
                <span className="text-[11px] font-semibold tracking-[0.5px]">{code.toUpperCase()}</span>
                <span lang={nativeLanguage}>{label}</span>
                {completeness !== undefined && completeness < 1 ? (
                  <span className="ml-auto pl-3 text-[11px] text-[var(--fg-muted)]">
                    {t('appShell.languageIndicator.completeness', {
                      percent: percent.format(Math.floor(completeness * 100) / 100),
                    })}
                  </span>
                ) : null}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="absolute right-0 top-[calc(100%+4px)] z-[60] flex w-max max-w-[min(20rem,calc(100vw-16px))] flex-col items-end gap-1">
        <InlineStatus
          id={errorId}
          tone="error"
          className={cn(
            'm-0',
            saveFailed && 'max-w-full rounded-md border border-border bg-popover p-2 shadow-md',
          )}
        >
          {saveFailed ? t('appShell.languageIndicator.saveFailed') : null}
        </InlineStatus>
      </div>
    </div>
  );
}

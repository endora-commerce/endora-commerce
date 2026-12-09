import type { LanguageReadPort } from '@endora-commerce/contracts';

/**
 * Spec 206 (FR-007, FR-014, research R15.2) — the set of translation languages:
 * `{ en, pl } ∪ { primary subtag of every active row in languages }`, held in
 * memory so `normalise` answers synchronously and a request pays nothing.
 *
 * The port is a thunk: a gated port name, resolved per call (D-70).
 */

export interface TranslationLanguageEntry {
  readonly code: string;
  readonly nativeLabel: string;
}

export interface TranslationLanguagesOptions {
  languageReadPort: () => Pick<LanguageReadPort, 'listActive'>;
}

/** English and Polish are always translation languages: the shipped bundles need them. */
const ALWAYS: ReadonlyArray<TranslationLanguageEntry> = [
  { code: 'en', nativeLabel: 'English' },
  { code: 'pl', nativeLabel: 'Polski' },
];

const TAG = /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/;

/** The primary subtag of a well-formed language tag, lower-cased; `null` otherwise. */
export function primarySubtagOf(tag: string | null | undefined): string | null {
  if (typeof tag !== 'string') return null;
  const normalised = tag.trim().toLowerCase().replace(/_/g, '-');
  if (!TAG.test(normalised)) return null;
  return normalised.split('-')[0] ?? null;
}

export class TranslationLanguages {
  private entries: ReadonlyArray<TranslationLanguageEntry> = ALWAYS;
  private codes: ReadonlySet<string> = new Set(ALWAYS.map((entry) => entry.code));

  constructor(private readonly options: TranslationLanguagesOptions) {}

  /**
   * Re-read the active languages. A failing port (languages off, database
   * down) keeps the set already held and answers `false`.
   */
  async refresh(): Promise<boolean> {
    let rows;
    try {
      rows = await this.options.languageReadPort().listActive();
    } catch {
      return false;
    }
    const labels = new Map<string, string>();
    for (const row of rows) {
      const code = primarySubtagOf(row.code);
      if (code !== null && !labels.has(code)) labels.set(code, row.nativeLabel);
    }
    const entries: TranslationLanguageEntry[] = ALWAYS.map((entry) => ({
      code: entry.code,
      nativeLabel: labels.get(entry.code) ?? entry.nativeLabel,
    }));
    for (const [code, nativeLabel] of labels) {
      if (code !== 'en' && code !== 'pl') entries.push({ code, nativeLabel });
    }
    this.entries = entries;
    this.codes = new Set(entries.map((entry) => entry.code));
    return true;
  }

  enabled(): ReadonlySet<string> {
    return this.codes;
  }

  isEnabled(code: string): boolean {
    return this.codes.has(code);
  }

  /** A tag becomes an enabled translation language, or nothing. */
  normalise(tag: string | null | undefined): string | null {
    const code = primarySubtagOf(tag);
    return code !== null && this.codes.has(code) ? code : null;
  }

  list(): TranslationLanguageEntry[] {
    return this.entries.map((entry) => ({ ...entry }));
  }
}

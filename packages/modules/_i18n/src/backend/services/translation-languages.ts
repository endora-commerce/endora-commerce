import { translationLanguageOf, type LanguageReadPort } from '@endora-commerce/contracts';

/**
 * Spec 206 (FR-007, FR-014, research R15.2) — the set of translation languages:
 * `{ en, pl } ∪ { primary subtag of every active row in languages }`, held in
 * memory so `normalise` answers synchronously and a request pays nothing.
 *
 * The port is a thunk: a gated port name, resolved per call (D-70).
 */

export interface TranslationLanguageLabel {
  readonly code: string;
  readonly nativeLabel: string;
}

export interface TranslationLanguagesOptions {
  languageReadPort: () => Pick<LanguageReadPort, 'listActive'>;
  now?: () => number;
  /**
   * Runs a background re-read once the set is older than
   * {@link TRANSLATION_LANGUAGES_TTL_MS}. The composition runs it in a system
   * scope; the default just starts it.
   */
  schedule?: (refresh: () => Promise<unknown>) => void;
}

/**
 * The backstop for a missed cross-process signal: a read of a set older than
 * this re-reads it in the background. The signal on the translations channel
 * is what normally carries a change to every process.
 */
export const TRANSLATION_LANGUAGES_TTL_MS = 30_000;

/** English and Polish are always translation languages: the shipped bundles need them. */
const ALWAYS: ReadonlyArray<TranslationLanguageLabel> = [
  { code: 'en', nativeLabel: 'English' },
  { code: 'pl', nativeLabel: 'Polski' },
];

export class TranslationLanguages {
  private entries: ReadonlyArray<TranslationLanguageLabel> = ALWAYS;
  private codes: ReadonlySet<string> = new Set(ALWAYS.map((entry) => entry.code));
  private readonly now: () => number;
  /** When the set was last read, or a read of it last started. */
  private checkedAt: number;
  private refreshing = false;

  constructor(private readonly options: TranslationLanguagesOptions) {
    this.now = options.now ?? (() => Date.now());
    this.checkedAt = this.now();
  }

  /**
   * Re-read the active languages. A failing port (languages off, database
   * down) keeps the set already held and answers `false`.
   */
  async refresh(): Promise<boolean> {
    this.checkedAt = this.now();
    let rows;
    try {
      rows = await this.options.languageReadPort().listActive();
    } catch {
      return false;
    }
    const labels = new Map<string, string>();
    for (const row of rows) {
      const code = translationLanguageOf(row.code);
      if (code !== null && !labels.has(code)) labels.set(code, row.nativeLabel);
    }
    const entries: TranslationLanguageLabel[] = ALWAYS.map((entry) => ({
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
    this.refreshWhenStale();
    return this.codes;
  }

  isEnabled(code: string): boolean {
    this.refreshWhenStale();
    return this.codes.has(code);
  }

  /** A tag becomes an enabled translation language, or nothing. */
  normalise(tag: string | null | undefined): string | null {
    this.refreshWhenStale();
    const code = translationLanguageOf(tag);
    return code !== null && this.codes.has(code) ? code : null;
  }

  list(): TranslationLanguageLabel[] {
    this.refreshWhenStale();
    return this.entries.map((entry) => ({ ...entry }));
  }

  /** Start one background re-read when the set is older than the TTL; answer from the set held. */
  private refreshWhenStale(): void {
    if (this.refreshing || this.now() - this.checkedAt < TRANSLATION_LANGUAGES_TTL_MS) return;
    this.checkedAt = this.now();
    this.refreshing = true;
    const run = (): Promise<unknown> =>
      this.refresh().finally(() => {
        this.refreshing = false;
      });
    if (this.options.schedule) this.options.schedule(run);
    else void run();
  }
}

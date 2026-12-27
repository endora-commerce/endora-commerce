import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useConfirmDialog } from '@endora-commerce/admin-kit/components';
import type { DictionaryEntryType, DictionaryLanguage, DictionaryTranslation } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, Input } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { dictionaryClient } from '../api/client.js';

interface TranslationsDrawerProps {
  entryType: DictionaryEntryType;
  entryCode: string | null;
  languages: DictionaryLanguage[];
  /**
   * Issue #3238 — whether the operator holds `dictionary.write`. Without it each
   * label is read-only (still focusable and readable) and there is no Save or
   * Remove.
   */
  canWrite: boolean;
}

export function TranslationsDrawer({
  entryType,
  entryCode,
  languages,
  canWrite,
}: TranslationsDrawerProps): ReactNode {
  const t = useTranslation('dictionaries');
  const { confirm, confirmDialog } = useConfirmDialog();
  const [rows, setRows] = useState<DictionaryTranslation[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingLanguage, setSavingLanguage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!entryCode) {
      setRows([]);
      setDrafts({});
      return;
    }
    let cancelled = false;
    setError(null);
    void dictionaryClient
      .listTranslations(entryType, entryCode)
      .then((res) => {
        if (cancelled) return;
        setRows(res.data);
        setDrafts(Object.fromEntries(res.data.map((row) => [row.languageCode, row.label])));
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(formatError(err, t('translations.error.load')));
      });
    return () => {
      cancelled = true;
    };
  }, [entryCode, entryType, t]);

  const byLanguage = useMemo(
    () => new Map(rows.map((row) => [row.languageCode, row])),
    [rows],
  );

  // An entry is translated into the languages that are switched on. The
  // dictionary lists every ISO 639-1 language as *available*, and the backend
  // refuses a label in an inactive one, so offering a field per row would be a
  // hundred and eighty inputs that cannot be saved. An inactive language that
  // already holds a label stays, so the label can still be read and removed.
  const offered = useMemo(
    () => languages.filter((language) => language.isActive || byLanguage.has(language.code)),
    [languages, byLanguage],
  );

  if (!entryCode) return null;

  const save = async (languageCode: string): Promise<void> => {
    const label = drafts[languageCode]?.trim() ?? '';
    if (!label) return;
    setSavingLanguage(languageCode);
    setError(null);
    try {
      const res = await dictionaryClient.upsertTranslation(entryType, entryCode, languageCode, {
        label,
      });
      setRows((prev) => [
        ...prev.filter((row) => row.languageCode !== languageCode),
        res.data,
      ].sort((a, b) => a.languageCode.localeCompare(b.languageCode)));
    } catch (err) {
      setError(formatError(err, t('translations.error.save')));
    } finally {
      setSavingLanguage(null);
    }
  };

  const remove = async (languageCode: string): Promise<void> => {
    const ok = await confirm({
      message: t('translations.confirmRemove', { languageCode }),
      confirmLabel: t('translations.remove'),
      destructive: true,
    });
    if (!ok) return;
    setSavingLanguage(languageCode);
    setError(null);
    try {
      await dictionaryClient.removeTranslation(entryType, entryCode, languageCode);
      setRows((prev) => prev.filter((row) => row.languageCode !== languageCode));
      setDrafts((prev) => ({ ...prev, [languageCode]: '' }));
    } catch (err) {
      setError(formatError(err, t('translations.error.remove')));
    } finally {
      setSavingLanguage(null);
    }
  };

  return (
    <div className="border-t pt-4">
      <div className="mb-2 text-sm font-medium">{t('translations.title')}</div>
      {error ? (
        <Alert variant="destructive" className="mb-3">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="space-y-2 rounded-md border p-2">
        {offered.map((language) => {
          const existing = byLanguage.get(language.code);
          const value = drafts[language.code] ?? '';
          return (
            <div
              key={language.code}
              className={canWrite ? 'grid gap-2 md:grid-cols-[110px_1fr_auto_auto]' : 'grid gap-2 md:grid-cols-[110px_1fr]'}
            >
              <div className="flex items-center gap-2 text-sm">
                <span className="font-mono text-xs">{language.code}</span>
                {!language.isActive ? (
                  <span className="text-xs text-muted-foreground">{t('translations.inactive')}</span>
                ) : null}
              </div>
              <Input
                value={value}
                maxLength={160}
                placeholder={language.label}
                readOnly={!canWrite}
                onChange={(event) =>
                  setDrafts((prev) => ({ ...prev, [language.code]: event.target.value }))
                }
              />
              {canWrite ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    disabled={savingLanguage === language.code || value.trim().length === 0}
                    onClick={() => void save(language.code)}
                  >
                    {t('translations.save')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={savingLanguage === language.code || !existing}
                    onClick={() => void remove(language.code)}
                  >
                    {t('translations.remove')}
                  </Button>
                </>
              ) : null}
            </div>
          );
        })}
        {offered.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('translations.noLanguages')}</p>
        ) : null}
      </div>
      {confirmDialog}
    </div>
  );
}

function formatError(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.envelope.error.message;
  return fallback;
}

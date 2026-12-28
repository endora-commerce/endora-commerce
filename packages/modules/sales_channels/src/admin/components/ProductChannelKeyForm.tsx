import { useEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import {
  ERROR_CODES,
  normaliseUrlKey,
  productSlugSchema,
  urlKeyTakenDetailsSchema,
  type PutProductUrlKeysRequest,
  type UrlKeyTakenDetails,
} from '@endora-commerce/contracts';
import { ApiError, apiClient } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, FormField, Input } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #3268 — a product cannot join a sales channel where another product has its URL key. This
 * form sets the product's own key on that channel, where the product is not yet, and then does what
 * was refused (`onKeySet`), so the operator need not leave the screen. One field per address the
 * joining product has there: its key for the whole channel, or one language's.
 *
 * It writes through `catalog`'s own route (`PUT …/products/:id/url-keys`), as the membership
 * component rebuilds its calls from `apiClient`.
 */
export interface ProductChannelKeyFormProps {
  productId: string;
  /** Shown as the form's heading where a screen lists several products. */
  productName?: string;
  /** Why the product cannot join, in the operator's language. */
  message: string;
  details: UrlKeyTakenDetails;
  submitLabel: string;
  /** Runs once the keys are stored. A rejection is shown here; the keys stay set. */
  onKeySet: () => Promise<void>;
  onCancel?: () => void;
}

/** The details of `409 URL_KEY_TAKEN` for a product that cannot join a channel, or `null`. */
export function joinRefusalDetails(code: string, details: unknown): UrlKeyTakenDetails | null {
  if (code !== ERROR_CODES.URL_KEY_TAKEN) return null;
  const parsed = urlKeyTakenDetailsSchema.safeParse(details);
  return parsed.success && parsed.data.code !== undefined && parsed.data.conflicts.length > 0 ? parsed.data : null;
}

export function ProductChannelKeyForm({
  productId,
  productName,
  message,
  details,
  submitLabel,
  onKeySet,
  onCancel,
}: ProductChannelKeyFormProps): ReactNode {
  const t = useTranslation('sales_channels');
  const channel = details.channel ?? '';
  // The languages whose key is taken; '' is the key every language of the channel uses.
  const languages = useMemo(
    () => [...new Set(details.conflicts.map((conflict) => conflict.claimLanguageCode ?? ''))].sort(),
    [details],
  );
  const [keys, setKeys] = useState<Readonly<Record<string, string>>>({});
  const [invalid, setInvalid] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstField = useRef<HTMLInputElement | null>(null);
  const onlyFormer = details.conflicts.every((conflict) => conflict.kind === 'redirect');

  // The control that was used is disabled or gone, so the form takes the focus (WCAG 2.4.3).
  useEffect(() => {
    if (productName === undefined) firstField.current?.focus();
  }, [productName]);

  const write = async (body: PutProductUrlKeysRequest): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.put(`/api/v1/admin/catalog/products/${encodeURIComponent(productId)}/url-keys`, body);
      await onKeySet();
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('membership.key.error'));
    } finally {
      setBusy(false);
    }
  };

  const channelId = details.conflicts[0]!.channelId!;

  const handleSubmit = (event: SyntheticEvent): void => {
    event.preventDefault();
    // Rendered inside an editor's own form in some mounts.
    event.stopPropagation();
    const typed = languages.map((language) => ({ language, key: normaliseUrlKey((keys[language] ?? '').trim()) }));
    const wrong = typed.filter(({ key }) => !productSlugSchema.safeParse(key).success).map(({ language }) => language);
    setInvalid(wrong);
    if (wrong.length > 0) return;
    void write({ channelKeys: typed.map(({ language, key }) => ({ channelId, languageCode: language || null, key })) });
  };

  const takeOver = (): void => {
    const own = new Map(details.conflicts.map((conflict) => [conflict.claimLanguageCode ?? '', conflict.key]));
    void write({
      channelKeys: [...own].map(([language, key]) => ({ channelId, languageCode: language || null, key })),
      confirmTakeover: [...new Set(own.values())],
    });
  };

  return (
    <div role="group" aria-label={productName ?? t('membership.key.title', { channel })} className="rounded-md border border-border p-4">
      {productName === undefined ? null : <p className="mb-1 font-medium">{productName}</p>}
      <p className="text-sm">{message}</p>
      <p className="mt-2 text-sm text-muted-foreground">{t('membership.key.notYet', { channel })}</p>
      {error === null ? null : (
        <Alert variant="destructive" className="mt-3">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="mt-3 flex flex-col gap-3">
        {languages.map((language, index) => (
          <FormField
            key={language}
            label={
              language === ''
                ? t('membership.key.channel', { channel })
                : t('membership.key.language', { channel, language })
            }
            hint={t('membership.key.hint')}
            required
            {...(invalid.includes(language) ? { error: t('membership.key.invalid') } : {})}
          >
            <Input
              {...(index === 0 ? { ref: firstField } : {})}
              value={keys[language] ?? ''}
              disabled={busy}
              onChange={(event) => {
                const { value } = event.target;
                setKeys((previous) => ({ ...previous, [language]: value }));
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') handleSubmit(event);
              }}
            />
          </FormField>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="button" onClick={handleSubmit} disabled={busy}>
          {submitLabel}
        </Button>
        {onlyFormer ? (
          <Button type="button" variant="outline" onClick={takeOver} disabled={busy}>
            {t('membership.key.takeOver')}
          </Button>
        ) : null}
        {onCancel ? (
          <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
            {t('membership.key.cancel')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

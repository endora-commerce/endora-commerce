import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  COMMUNICATION_CONSENT_PROOF_LOOKUP_LIMIT,
  communicationConsentProofLookupBodySchema,
  type CommunicationConsentProof,
  type CommunicationConsentProofLookupReason,
  type CommunicationConsentProofLookupResult,
  type CommunicationConsentProofSearchOptions,
} from '@endora-commerce/contracts';
import { ApiError, formatDate, formatDateTime } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Button,
  EditorSection,
  FormField,
  Input,
  PageHeader,
  Select,
} from '@endora-commerce/admin-kit/ui';
import { useBreadcrumbTrail } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { consentProofsClient } from '../api/consent-proofs-client.js';
import {
  proofEndingLabels,
  proofKindLabels,
  proofReasonLabels,
  proofSourceLabels,
  proofTypeLabels,
} from '../lib/labels.js';

type SearchBy = 'address' | 'order';

const messageOf = (error: unknown, fallback: string): string =>
  error instanceof ApiError ? error.envelope.error.message : fallback;

/**
 * The proofs of consents to e-mails of anonymised customers (issue #3020) and erased newsletter subscribers
 * (issue #3755): one search with a reason, and no list. What was typed stays in this component, and never reaches the address bar or the browser's storage.
 */
export function ConsentProofsPage(): ReactNode {
  const t = useTranslation('customer_accounts');
  // No sidebar row covers this address, so the screen names itself (issue #3882).
  useBreadcrumbTrail([{ label: t('proofs.page.title') }]);
  const [options, setOptions] = useState<CommunicationConsentProofSearchOptions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    consentProofsClient.searchOptions().then(
      (loaded) => current && setOptions(loaded),
      (error: unknown) => current && setLoadError(messageOf(error, t('proofs.error.load'))),
    );
    return () => {
      current = false;
    };
  }, [t]);

  return (
    <div>
      <PageHeader title={t('proofs.page.title')} description={t('proofs.page.description')} />
      {loadError ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : options === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('proofs.page.loading')}
        </p>
      ) : options.byAddress || options.byOrder ? (
        <ProofSearch options={options} />
      ) : (
        <Alert variant="warning">
          <AlertDescription>{t('proofs.search.none')}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function ProofSearch({ options }: { options: CommunicationConsentProofSearchOptions }): ReactNode {
  const t = useTranslation('customer_accounts');
  const [by, setBy] = useState<SearchBy>(options.byAddress ? 'address' : 'order');
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState<CommunicationConsentProofLookupReason | ''>('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CommunicationConsentProofLookupResult | null>(null);

  const query = communicationConsentProofLookupBodySchema.safeParse(
    by === 'address' ? { by, address: typed, reason } : { by, orderNumber: typed, reason },
  );
  const wrong = new Set(query.success ? [] : query.error.issues.map((issue) => String(issue.path[0])));
  const typedError =
    checked && (wrong.has('address') || wrong.has('orderNumber'))
      ? t(by === 'address' ? 'proofs.search.addressRequired' : 'proofs.search.orderRequired')
      : undefined;

  const search = useCallback(
    async (event: FormEvent): Promise<void> => {
      event.preventDefault();
      setChecked(true);
      if (!query.success || busy) return;
      setBusy(true);
      setError(null);
      setResult(null);
      try {
        setResult(await consentProofsClient.lookup(query.data));
      } catch (failure) {
        setError(messageOf(failure, t('proofs.error.search')));
      } finally {
        setBusy(false);
      }
    },
    [query, busy, t],
  );

  const choose = (next: SearchBy): void => {
    setBy(next);
    setTyped('');
    setChecked(false);
  };

  return (
    <div className="space-y-6">
      <form noValidate onSubmit={(event) => void search(event)} className="max-w-xl space-y-4">
        {options.byAddress && options.byOrder ? (
          <fieldset>
            <legend className="mb-1 text-sm font-medium leading-none">{t('proofs.search.by')}</legend>
            <div className="flex flex-wrap gap-x-6">
              {(['address', 'order'] as const).map((value) => (
                <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-8">
                  <input
                    type="radio"
                    name="consent-proof-search-by"
                    value={value}
                    checked={by === value}
                    onChange={() => choose(value)}
                    className="h-4 w-4 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  />
                  {t(value === 'address' ? 'proofs.search.byAddress' : 'proofs.search.byOrder')}
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t(options.byAddress ? 'proofs.search.noOrders' : 'proofs.search.noKey')}
          </p>
        )}
        <FormField
          label={t(by === 'address' ? 'proofs.search.address' : 'proofs.search.order')}
          required
          error={typedError}
        >
          <Input
            type={by === 'address' ? 'email' : 'text'}
            autoComplete="off"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </FormField>
        <FormField
          label={t('proofs.search.reason')}
          required
          error={checked && wrong.has('reason') ? t('proofs.search.reasonRequired') : undefined}
        >
          <Select
            value={reason}
            onChange={(event) => setReason(event.target.value as CommunicationConsentProofLookupReason | '')}
          >
            <option value="">{t('proofs.search.reasonChoose')}</option>
            {proofReasonLabels.options(t).map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </FormField>
        <Button type="submit" disabled={busy} aria-busy={busy}>
          {t('proofs.search.submit')}
        </Button>
      </form>
      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {/* Mounted before it has text, so a screen reader hears the outcome (SC 4.1.3). */}
      <p role="status" className="text-sm font-medium">
        {result === null
          ? ''
          : result.proofs.length === 0
            ? t('proofs.results.none')
            : t('proofs.results.count', { count: result.proofs.length })}
      </p>
      {result ? <Results result={result} /> : null}
    </div>
  );
}

function Results({ result }: { result: CommunicationConsentProofLookupResult }): ReactNode {
  const t = useTranslation('customer_accounts');
  return (
    <div className="space-y-4">
      {result.unreadable > 0 ? (
        <Alert variant="warning">
          <AlertDescription>{t('proofs.results.unreadable', { count: result.unreadable })}</AlertDescription>
        </Alert>
      ) : null}
      {result.withoutAddress > 0 ? (
        <p className="text-sm text-muted-foreground">
          {t('proofs.results.withoutAddress', { count: result.withoutAddress })}
        </p>
      ) : null}
      {result.truncated ? (
        <p className="text-sm text-muted-foreground">
          {t('proofs.results.truncated', { limit: COMMUNICATION_CONSENT_PROOF_LOOKUP_LIMIT })}
        </p>
      ) : null}
      {result.proofs.length === 0 ? (
        <p className="max-w-prose text-sm text-muted-foreground">{t('proofs.results.noneBody')}</p>
      ) : (
        <EditorSection title={t('proofs.results.title')} chrome="card">
          <ul className="divide-y divide-border">
            {result.proofs.map((proof) => (
              <Proof key={proof.id} proof={proof} />
            ))}
          </ul>
        </EditorSection>
      )}
    </div>
  );
}

function Proof({ proof }: { proof: CommunicationConsentProof }): ReactNode {
  const t = useTranslation('customer_accounts');
  const { language } = useTranslationContext();
  const facts: [string, string][] = [
    [t('proofs.field.kind'), proofKindLabels.label(t, proof.kind)],
    ...(proof.consentType ? [[t('proofs.field.type'), proofTypeLabels.label(t, proof.consentType)] as [string, string]] : []),
    [
      t('proofs.field.given'),
      `${formatDateTime(proof.grantedAt, language)}, ${proofSourceLabels.label(t, proof.source)}`,
    ],
    ...(proof.kind === 'newsletter'
      ? [
          [
            t('proofs.field.confirmed'),
            proof.confirmedAt ? formatDateTime(proof.confirmedAt, language) : t('proofs.field.notConfirmed'),
          ] as [string, string],
        ]
      : []),
    [t('proofs.field.ended'), `${formatDateTime(proof.endedAt, language)}, ${proofEndingLabels.label(t, proof.ending)}`],
    [
      t('proofs.field.lastEmail'),
      proof.lastEmailAt ? formatDateTime(proof.lastEmailAt, language) : t('proofs.field.noEmail'),
    ],
    [
      t('proofs.field.shop'),
      proof.shopName ?? t(proof.salesChannelId === null ? 'proofs.field.notRecorded' : 'proofs.field.shopGone'),
    ],
    [t('proofs.field.language'), proof.language],
    [t('proofs.field.sender'), proof.senderName || t('proofs.field.notRecorded')],
    [
      t('proofs.field.address'),
      t(proof.addressKept ? 'proofs.field.addressEncrypted' : 'proofs.field.addressNotKept'),
    ],
    [t('proofs.field.deleteAfter'), formatDate(proof.deleteAfter, language)],
  ];
  return (
    <li className="space-y-3 py-4 text-sm first:pt-0 last:pb-0">
      <h3 className="font-medium">{proof.label ?? proof.purposeCode}</h3>
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr]">
        {facts.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <Shown title={t('proofs.field.text')} language={proof.language} text={proof.text} />
      {/* Ruling 3 of issue #3755: what was not recorded says so, rather than being left out. An empty text comes
          from a consent given before the register kept it, so it was not recorded either. */}
      {proof.notice ? (
        <Shown title={t('proofs.field.notice')} language={proof.language} text={proof.notice} />
      ) : (
        <NotRecorded title={t('proofs.field.notice')} />
      )}
      {proof.privacyPolicyUrl ? (
        <div className="space-y-1">
          <p className="text-muted-foreground">{t('proofs.field.privacyPolicy')}</p>
          <p className="break-all">{proof.privacyPolicyUrl}</p>
        </div>
      ) : (
        <NotRecorded title={t('proofs.field.privacyPolicy')} />
      )}
    </li>
  );
}

function NotRecorded({ title }: { title: string }): ReactNode {
  const t = useTranslation('customer_accounts');
  return (
    <div className="space-y-1">
      <p className="text-muted-foreground">{title}</p>
      <p>{t('proofs.field.notRecorded')}</p>
    </div>
  );
}

/** A text as the customer was shown it, in its own language. */
function Shown({ title, language, text }: { title: string; language: string; text: string }): ReactNode {
  return (
    <div className="space-y-1">
      <p className="text-muted-foreground">{title}</p>
      <p lang={language} className="whitespace-pre-line break-words">
        {text}
      </p>
    </div>
  );
}

export default ConsentProofsPage;

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ERROR_CODES, type NewsletterConsentDefinition } from '@endora-commerce/contracts';
import { ApiError, useAuth } from '@endora-commerce/admin-kit/lib';
import {
  ListPage,
  ReorderControls,
  ResponsiveTable,
  useConfirmDialog,
  type ListPageLoad,
} from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Badge, Button, EmptyState } from '@endora-commerce/admin-kit/ui';
import { ListChecks, Plus } from 'lucide-react';
import { newsletterClient } from '../api/newsletter-client.js';
import { describeDeleteError } from '../describe-delete-error.js';
import { consentTypeLabels } from '../lib/labels.js';

/** A delete the server refused because the consent was given meanwhile (US2-2). */
interface GrantedRefusal {
  readonly consent: NewsletterConsentDefinition;
  readonly message: string;
}

/**
 * The newsletter's consent definitions (`specs/196-newsletter-consents/` US2,
 * FR-025): what every signup form asks a person to agree to, in the order the
 * forms show it.
 *
 * Each row says what an operator has to act on without opening it (Hick): the
 * seeded default that nobody has reviewed yet, and the active storefront
 * languages a consent has no text in. A consent somebody has given cannot be
 * deleted — the evidence names it — so its row offers *Deactivate* instead of
 * *Delete*; a delete refused because it was given in the meantime says so and
 * offers the same.
 */
export function ConsentsPage(): React.ReactElement {
  const { hasPermission } = useAuth();
  const t = useTranslation('newsletter');
  const tc = useTranslation('core');
  const { confirm, confirmDialog } = useConfirmDialog();
  const canWrite = hasPermission('newsletter:write');
  const [items, setItems] = useState<NewsletterConsentDefinition[]>([]);
  const [listLoad, setListLoad] = useState<ListPageLoad>({ kind: 'loading' });
  const [error, setError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<GrantedRefusal | null>(null);
  const [moving, setMoving] = useState(false);

  const load = useCallback(() => {
    newsletterClient
      .listConsents()
      .then((r) => {
        setItems(r.items);
        setListLoad({ kind: 'ready' });
      })
      .catch((e: unknown) => setListLoad({ kind: 'error', message: e instanceof Error ? e.message : String(e) }));
  }, []);
  useEffect(() => load(), [load]);

  const describe = (err: unknown): string => (err instanceof ApiError ? err.envelope.error.message : t('consents.failed'));

  function move(consent: NewsletterConsentDefinition, delta: number): void {
    const index = items.findIndex((item) => item.id === consent.id);
    const target = index + delta;
    if (moving || index < 0 || target < 0 || target >= items.length) return;
    setMoving(true);
    setError(null);
    newsletterClient
      .moveConsent(consent.id, { position: target, expectedVersion: consent.version })
      .then((r) => setItems(r.items))
      .catch((err: unknown) => {
        setError(describe(err));
        load();
      })
      .finally(() => setMoving(false));
  }

  async function deactivate(consent: NewsletterConsentDefinition): Promise<void> {
    setError(null);
    try {
      await newsletterClient.updateConsent(consent.id, { expectedVersion: consent.version, active: false });
      setRefusal(null);
      load();
    } catch (err) {
      setError(describe(err));
    }
  }

  async function confirmDelete(consent: NewsletterConsentDefinition): Promise<void> {
    setError(null);
    setRefusal(null);
    await confirm({
      title: t('consents.delete.title'),
      message: t('consents.delete.message', { code: consent.code }),
      confirmLabel: t('consents.delete.action'),
      destructive: true,
      action: async () => {
        try {
          await newsletterClient.deleteConsent(consent.id);
        } catch (err) {
          // Given meanwhile: not a failure of the dialog but a different answer,
          // shown on the page with the way forward (US2-2).
          if (err instanceof ApiError && err.envelope.error.code === ERROR_CODES.NEWSLETTER_CONSENT_GRANTED) {
            setRefusal({ consent, message: err.envelope.error.message });
          } else {
            throw err;
          }
        }
        load();
      },
      describeError: describeDeleteError(t),
    });
  }

  if (!hasPermission('newsletter:read')) {
    return (
      <Alert>
        <AlertDescription>{t('common.noPermission')}</AlertDescription>
      </Alert>
    );
  }

  const newConsent = (
    <Button asChild>
      <Link to="/newsletter/consents/new">
        <Plus aria-hidden="true" />
        {t('consents.new')}
      </Link>
    </Button>
  );
  const nothingYet = listLoad.kind === 'ready' && items.length === 0;

  const notice = (
    <>
      {refusal ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>{refusal.message}</span>
            {canWrite && refusal.consent.active ? (
              <Button size="sm" variant="outline" onClick={() => void deactivate(refusal.consent)}>
                {t('consents.action.deactivate')}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </>
  );

  return (
    <>
      <ListPage
        title={t('consents.title')}
        description={t('consents.description')}
        actions={canWrite && !nothingYet ? newConsent : null}
        count={t('consents.count', { count: items.length })}
        notice={refusal || error ? notice : null}
        load={listLoad}
        onRetry={load}
      >
        <ResponsiveTable
          data={items}
          keyExtractor={(c) => c.id}
          emptyState={
            <EmptyState
              icon={<ListChecks size={20} />}
              title={t('consents.empty')}
              description={t('consents.emptyBody')}
              action={canWrite ? newConsent : null}
            />
          }
          columns={[
            {
              id: 'code',
              header: t('common.column.code'),
              primary: true,
              render: (c) => (
                <span className="flex flex-wrap items-center gap-2">
                  <Link to={`/newsletter/consents/${c.id}`} className="font-mono text-sm font-medium underline-offset-2 hover:underline">
                    {c.code}
                  </Link>
                  {!c.reviewed ? <Badge variant="warning">{t('consents.badge.notReviewed')}</Badge> : null}
                  {c.untranslatedLanguages.length > 0 ? (
                    <Badge variant="outline">
                      {t('consents.badge.untranslated', { languages: c.untranslatedLanguages.join(', ') })}
                    </Badge>
                  ) : null}
                </span>
              ),
            },
            { id: 'type', header: t('consents.column.type'), render: (c) => consentTypeLabels.label(t, c.type) },
            {
              id: 'required',
              header: t('consents.column.required'),
              render: (c) => t(c.required ? 'consents.required.yes' : 'consents.required.no'),
            },
            {
              id: 'status',
              header: t('consents.column.status'),
              render: (c) => (
                <Badge variant={c.active ? 'success' : 'secondary'}>
                  {t(c.active ? 'consents.status.active' : 'consents.status.inactive')}
                </Badge>
              ),
            },
            {
              id: 'channels',
              header: t('consents.column.channels'),
              hideOnMobile: true,
              render: (c) =>
                c.salesChannelIds.length === 0
                  ? t('consents.channels.all')
                  : t('consents.channels.some', { count: c.salesChannelIds.length }),
            },
          ]}
          {...(canWrite
            ? {
                renderActions: (c: NewsletterConsentDefinition) => {
                  const index = items.findIndex((item) => item.id === c.id);
                  return (
                    <div className="flex items-center justify-end gap-1">
                      <ReorderControls
                        name={c.code}
                        isFirst={index === 0}
                        isLast={index === items.length - 1}
                        disabled={moving}
                        onMove={(delta) => move(c, delta)}
                      />
                      {c.granted ? (
                        c.active ? (
                          <Button variant="ghost" size="sm" onClick={() => void deactivate(c)}>
                            {t('consents.action.deactivate')}
                          </Button>
                        ) : null
                      ) : (
                        <Button variant="ghost" size="sm" onClick={() => void confirmDelete(c)}>
                          {tc('common.action.delete')}
                        </Button>
                      )}
                    </div>
                  );
                },
              }
            : {})}
        />
      </ListPage>
      {confirmDialog}
    </>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default ConsentsPage;

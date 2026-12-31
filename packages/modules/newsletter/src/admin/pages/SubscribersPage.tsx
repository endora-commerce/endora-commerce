import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Users } from 'lucide-react';
import type {
  NewsletterConsentDefinition,
  ScopeNoticeCode,
  SubscriberDeletionProof,
  SubscriberSummary,
} from '@endora-commerce/contracts';
import {
  ListPage,
  ListToolbar,
  ListToolbarSearch,
  ResponsiveTable,
  ScopeNotice,
  useConfirmDialog,
  useDebouncedValue,
  useListPagination,
  type ListPageLoad,
} from '@endora-commerce/admin-kit/components';
import { useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Button, EmptyState, Input, Select } from '@endora-commerce/admin-kit/ui';
import { newsletterClient } from '../api/newsletter-client.js';
import { describeDeleteError } from '../describe-delete-error.js';
import { subscriberStatusLabels } from '../lib/labels.js';

/** `GET …/newsletter/subscribers` serves at most 200 rows a page (`subscriberListQuerySchema`). */
const MAX_PAGE_SIZE = 200;

/**
 * The newsletter subscribers. The kit's `ListPage` since issue #1749: the
 * search and the tag filter are the toolbar row and run as the operator types
 * (one request per pause), the subscriber count is the list's count, and the
 * pager pages the whole list — the screen used to show the first 50 and stop.
 *
 * Feature 196 — each row opens the subscriber's detail, where the consent
 * evidence is (FR-022), and the "Missing consent" filter lists the subscribers
 * with no current record of a definition (FR-024): a definition made required
 * applies to new signups only, and this is how an operator finds the rest. The
 * export carries the same filter.
 */
/** Issue #3755 — the sentence the delete dialog adds for each answer about the subscriber's consents. */
const PROOF_SENTENCE: Record<SubscriberDeletionProof['proof'], string> = {
  none: 'delete.subscriber.proof.none',
  kept: 'delete.subscriber.proof.kept',
  kept_without_email: 'delete.subscriber.proof.keptWithoutEmail',
  not_kept: 'delete.subscriber.proof.notKept',
};

export function SubscribersPage(): React.ReactElement {
  const { hasPermission } = useAuth();
  const t = useTranslation('newsletter');
  const tc = useTranslation('core');
  const { language, tPlural } = useTranslationContext();
  const { confirm, confirmDialog } = useConfirmDialog();
  const canWrite = hasPermission('newsletter:write');
  const pager = useListPagination({ scope: 'newsletter-subscribers', maxPageSize: MAX_PAGE_SIZE });
  const { resetPage, syncTotal } = pager;
  const { page, pageSize } = pager.query;
  const [items, setItems] = useState<SubscriberSummary[]>([]);
  const [total, setTotal] = useState(0);
  // Feature 087 — an empty list is not the same statement as "there are no
  // subscribers", and only the server knows which one it just made.
  const [scopeNotice, setScopeNotice] = useState<ScopeNoticeCode | null>(null);
  const [load, setLoad] = useState<ListPageLoad>({ kind: 'loading' });
  const [actionError, setActionError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const [missingConsent, setMissingConsent] = useState('');
  const [definitions, setDefinitions] = useState<NewsletterConsentDefinition[]>([]);
  const query = useDebouncedValue(q.trim());
  const tagQuery = useDebouncedValue(tag.trim());
  const searchRef = useRef<HTMLInputElement>(null);
  // "Nothing matches" is decided from what the rows were asked for, not from what is still being typed.
  const filtered = query !== '' || tagQuery !== '' || missingConsent !== '';

  // The filter's options: every definition, inactive ones too — a subscriber
  // can lack a consent whatever the definition's state now.
  useEffect(() => {
    let alive = true;
    newsletterClient
      .listConsents()
      .then((res) => {
        if (alive) setDefinitions(res.items);
      })
      .catch(() => {
        // The filter is an aid; without the definitions it offers "any" only.
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoad((prev) => (prev.kind === 'ready' ? prev : { kind: 'loading' }));
    newsletterClient
      .listSubscribers({
        page,
        pageSize,
        ...(query ? { q: query } : {}),
        ...(tagQuery ? { tag: tagQuery } : {}),
        ...(missingConsent ? { missingConsent } : {}),
      })
      .then((res) => {
        if (!alive) return;
        setItems(res.items);
        setTotal(res.total);
        syncTotal(res.total);
        setScopeNotice(res.scopeNotice);
        setLoad({ kind: 'ready' });
      })
      .catch((err: unknown) => {
        if (alive) setLoad({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      alive = false;
    };
  }, [page, pageSize, query, tagQuery, missingConsent, reloadKey, syncTotal]);

  const reload = useCallback((): void => setReloadKey((key) => key + 1), []);

  if (!hasPermission('newsletter:read')) {
    return (
      <Alert>
        <AlertDescription>{t('common.noPermission')}</AlertDescription>
      </Alert>
    );
  }

  const exportHref = newsletterClient.subscribersExportUrl({
    ...(query ? { q: query } : {}),
    ...(tagQuery ? { tag: tagQuery } : {}),
    ...(missingConsent ? { missingConsent } : {}),
  });

  const clearFilters = (): void => {
    setQ('');
    setTag('');
    setMissingConsent('');
    resetPage();
  };

  /**
   * Issue #1464 — a delete asks first, and runs inside the dialog. Issue #3755 — and says beforehand what is
   * kept of this subscriber's consents and whether the address is e-mailed, as the server answers for them
   * now; without an answer it says nothing about either.
   */
  async function confirmDelete(subscriber: SubscriberSummary): Promise<void> {
    setActionError(null);
    const answer = await newsletterClient
      .subscriberDeletionProof(subscriber.id)
      .then((reply) => reply.proof)
      .catch(() => null);
    const proof = answer === null ? '' : ` ${t(PROOF_SENTENCE[answer])}`;
    await confirm({
      title: t('delete.subscriber.title'),
      message: `${t('delete.subscriber.message', { email: subscriber.email })}${proof}`,
      confirmLabel: t('delete.subscriber.action'),
      destructive: true,
      action: async () => {
        await newsletterClient.deleteSubscriber(subscriber.id);
        reload();
      },
      describeError: describeDeleteError(t),
    });
  }

  async function action(fn: () => Promise<unknown>): Promise<void> {
    setActionError(null);
    try {
      await fn();
      reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <>
      <ListPage
        title={t('subscribers.title')}
        toolbar={
          <ListToolbar
            className="min-w-0 flex-1"
            label={t('subscribers.toolbar')}
            search={
              <ListToolbarSearch
                ref={searchRef}
                label={t('subscribers.search')}
                placeholder={t('subscribers.search')}
                value={q}
                onValueChange={(next): void => {
                  setQ(next);
                  resetPage();
                }}
              />
            }
            filters={
              <>
                <Input
                  aria-label={t('subscribers.tagFilter')}
                  placeholder={t('subscribers.tagFilter')}
                  className="w-40"
                  value={tag}
                  onChange={(e): void => {
                    setTag(e.target.value);
                    resetPage();
                  }}
                />
                <Select
                  aria-label={t('subscribers.missingConsentFilter')}
                  className="w-56"
                  value={missingConsent}
                  onChange={(e): void => {
                    setMissingConsent(e.target.value);
                    resetPage();
                  }}
                >
                  <option value="">{t('subscribers.missingConsentFilter.any')}</option>
                  {definitions.map((definition) => (
                    <option key={definition.id} value={definition.code}>
                      {definition.active
                        ? definition.code
                        : t('subscribers.missingConsentFilter.inactive', { code: definition.code })}
                    </option>
                  ))}
                </Select>
              </>
            }
            actions={
              <Button asChild variant="outline">
                <a href={exportHref}>{t('subscribers.export')}</a>
              </Button>
            }
            filtersActive={q.trim() !== '' || tag.trim() !== '' || missingConsent !== ''}
            onClearFilters={clearFilters}
          />
        }
        count={tPlural('newsletter', 'subscribers.count', total, {
          count: new Intl.NumberFormat(language).format(total),
        })}
        notice={
          actionError ? (
            <Alert variant="destructive">
              <AlertDescription>{actionError}</AlertDescription>
            </Alert>
          ) : null
        }
        load={load}
        onRetry={reload}
        pagination={pager.footer(total)}
      >
        <ResponsiveTable
          data={items}
          keyExtractor={(s) => s.id}
          emptyState={
            // The server's scope notice says why first (feature 087);
            // otherwise "nobody yet" and "nobody matches" are two
            // situations with two next steps (#1448, DS-15).
            scopeNotice ? (
              <ScopeNotice notice={scopeNotice} />
            ) : filtered ? (
              <EmptyState variant="no-results" title={t('subscribers.empty')} onClearFilters={clearFilters} focusAfterClear={searchRef} />
            ) : (
              <EmptyState icon={<Users size={20} />} title={t('subscribers.emptyState.title')} description={t('subscribers.emptyState.body')} />
            )
          }
          columns={[
            {
              id: 'email',
              header: t('subscribers.column.email'),
              primary: true,
              render: (s) => (
                <Link to={`/newsletter/subscribers/${s.id}`} className="font-medium hover:underline">
                  {s.email}
                </Link>
              ),
            },
            { id: 'status', header: t('common.column.status'), render: (s) => subscriberStatusLabels.label(t, s.status) },
            { id: 'tags', header: t('subscribers.column.tags'), render: (s) => <span className="text-xs">{s.tags.join(', ') || '—'}</span> },
            { id: 'source', header: t('subscribers.column.source'), hideOnMobile: true, render: (s) => <span className="text-xs">{s.source ?? '—'}</span> },
          ]}
          {...(canWrite
            ? {
                renderActions: (s: SubscriberSummary) => (
                  <div className="flex justify-end gap-1">
                    {s.status === 'active' ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          void action(async () => {
                            const detail = await newsletterClient.getSubscriber(s.id);
                            await newsletterClient.unsubscribe(s.id, detail.version);
                          })
                        }
                      >
                        {t('subscribers.action.unsubscribe')}
                      </Button>
                    ) : null}
                    <Button variant="ghost" size="sm" onClick={() => void confirmDelete(s)}>
                      {tc('common.action.delete')}
                    </Button>
                  </div>
                ),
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
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default SubscribersPage;

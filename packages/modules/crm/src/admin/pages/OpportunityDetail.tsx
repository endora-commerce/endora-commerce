import {
  Fragment,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Trash2 } from 'lucide-react';
import type {
  OpportunityDetail as OpportunityDetailData,
  OpportunityTransitionResult,
  PropagationOutcome,
} from '@endora-commerce/contracts';
import { statusBadgeStyle, useAuth } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  PageHeader,
  RecordTabs,
} from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { AdminZone, useRecordTabZone } from '@endora-commerce/admin-kit/zones';
import { crmApi, type OrderStatusOption } from '../api.js';
import { salesChannelLabel } from '../components/LookupPickers.js';
import { ModalDialog, useBreadcrumbTrail } from '@endora-commerce/admin-kit/components';
import { PropagationOutcomes } from '../components/PropagationOutcomes.js';
import { StageBar } from '../components/StageBar.js';
import { errorMessage } from '../lib/labels.js';
import { OpportunitySidebar } from './opportunity-detail/OpportunitySidebar.js';
import { OpportunityTitle } from './opportunity-detail/OpportunityTitle.js';
import { StallBadgeWithHelp } from '../components/StallBadge.js';
import { OverdueBadge } from '../components/OverdueBadge.js';
import { OpportunityEditForm } from './opportunity-detail/edit-form.js';
import { OpportunityExtensionModulesContext } from '../lib/use-opportunity-update.js';
import {
  DEFAULT_TAB_ID,
  EVENTS_TAB_ID,
  OPPORTUNITY_TABS,
  searchForTab,
  TAB_PARAM,
  tabFromSearch,
} from './opportunity-detail/tabs.js';
import { opportunityHref, QUOTE_LED_NOTICE } from '../lib/opportunity-address.js';

const LIST_PATH = '/crm/opportunities';

/** A quiet "·" between two parts of the header's meta line. */
function MetaSeparator(): ReactNode {
  return (
    <span aria-hidden="true" className="px-1.5">
      ·
    </span>
  );
}

/**
 * One Opportunity (`specs/143-crm-sales-opportunities/`, User Stories 1 and 20;
 * `contracts/admin-surfaces.md` §1).
 *
 * Top to bottom, the way the eye asks its questions:
 *
 * 1. **the header** — what it is called, its status, and one quiet line of who
 *    it is for and who holds it; *Delete* on the right. The title is edited
 *    where it is read, as every other field of the screen is
 *    (`specs/158-crm-opportunity-inline-editing/`) — there is no one Save; the
 *    facts are laid out by the declared form `opportunity.edit`
 *    (`specs/193-admin-form-extensions/` WP-E4);
 * 2. **two columns**, from the header down. On the left: the stage bar — where
 *    it is in the workflow and where it may go — then what became of the linked
 *    Orders after a move, then the tabs (declared as data in
 *    `opportunity-detail/tabs.ts`). On the right, beside all three: the facts,
 *    in a card. Below `lg` the facts come after the stage bar and before the
 *    tabs.
 *
 * **The selected tab is in the address** (`?tab=<id>`), so it survives a
 * reload and can be linked to; the default tab is the bare address.
 *
 * **Other modules add tabs** through the `opportunity.detail.tabs` zone
 * (`specs/183-record-tab-contributions/`): the contributed tabs sit after
 * Events and before Notes, each with its own label and count, and this screen
 * names none of them. A contributed tab the reader cannot see is not in the
 * strip, and its address opens the default tab.
 *
 * The outcomes of the last move are kept **here**, between the bar that
 * produces them and the section that shows them: a move's answer carries every
 * Order's outcome, applied ones included, while the Opportunity itself only
 * remembers the ones still unresolved. Showing both is what tells a Sales Rep
 * "three Orders moved, one did not" rather than only the exception.
 *
 * **Deleting is the page's**, not a tab's: it removes the Opportunity with its
 * links and its history, is gated `crm:configure` like the endpoint, asks
 * first, and leaves for the list.
 */
export function OpportunityDetail(): ReactNode {
  const { id = '' } = useParams<{ id: string }>();
  const t = useTranslation('crm');
  const tCore = useTranslation('core');
  const { language } = useAppLanguage();
  const [opportunity, setOpportunity] = useState<OpportunityDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const sequence = useRef(0);
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('crm:write');
  const canDelete = hasPermission('crm:configure');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [orderStatuses, setOrderStatuses] = useState<OrderStatusOption[]>([]);
  const [salesChannelName, setSalesChannelName] = useState<string | null>(null);
  /** Outcomes of the moves and retries made during this visit, newest move first. */
  const [recent, setRecent] = useState<PropagationOutcome[]>([]);
  const [outcomesShown, setOutcomesShown] = useState(false);

  const zoneProps = useMemo(() => ({ opportunityId: id }), [id]);
  // The ids no contribution may take are this screen's declaration in
  // `RECORD_TAB_HOSTS`, which the kit reads itself (spec 197 RT9); a test holds
  // it equal to `OPPORTUNITY_TAB_IDS`.
  const contributed = useRecordTabZone('opportunity.detail.tabs', zoneProps, {
    fallback: (
      <p role="status" className="text-sm text-muted-foreground">
        {tCore('common.state.loading')}
      </p>
    ),
  });
  const activeTab = tabFromSearch(
    searchParams,
    contributed.tabs.map((candidate) => candidate.id),
  );

  const selectTab = useCallback(
    (tabId: string): void => {
      // The tab is a view of the same page: it replaces the entry instead of
      // adding one, and keeps the navigation state a create screen handed over.
      setSearchParams((previous) => searchForTab(previous, tabId), {
        replace: true,
        state: location.state as unknown,
      });
    },
    [setSearchParams, location.state],
  );

  const remove = async (): Promise<void> => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await crmApi.deleteOpportunity(id);
      void navigate(LIST_PATH);
    } catch (failure) {
      setDeleteError(errorMessage(failure, t('opportunity.delete.error'), t));
      setDeleting(false);
    }
  };

  /**
   * `specs/193-admin-form-extensions/` D-300.1 — the slot fields' values come
   * with the record, from exactly the modules whose slots the declared form
   * renders (`?extensions=`); with none, the read is the one it always was.
   * Set by the form once it knows them.
   */
  const extensionModules = useRef('');
  /** The same modules, for every save's `?extensions=` (`OpportunityExtensionModulesContext`). */
  const [renderedModules, setRenderedModules] = useState('');
  /**
   * The read that carries the slot values failed: the slots say so, offer no
   * Edit, and the banner offers to read again — never an empty value an Edit
   * could overwrite a stored one with (T136).
   */
  const [extensionsFailed, setExtensionsFailed] = useState(false);
  const reload = useCallback(async (): Promise<void> => {
    const current = ++sequence.current;
    const withExtensions = extensionModules.current !== '';
    setError(null);
    try {
      const loaded = await crmApi.getOpportunity(id, extensionModules.current);
      if (current === sequence.current) {
        setOpportunity(loaded);
        if (withExtensions) setExtensionsFailed(false);
      }
    } catch (failure) {
      if (current === sequence.current) {
        setError(errorMessage(failure, t('opportunity.detail.error'), t));
        if (withExtensions) setExtensionsFailed(true);
      }
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [id, t]);

  /**
   * An answer of a write takes its slot values with it: the Opportunity's
   * `PATCH` answers the rendered modules' `extensions` (`field-slots.md` §4).
   * An answer that carries none — a move, a tag, an assignment, which write
   * no slot field — leaves the values on screen until the next read.
   */
  const accept = useCallback((next: OpportunityDetailData): void => {
    setOpportunity((previous) =>
      next.extensions === undefined && previous?.extensions !== undefined && previous.id === next.id
        ? { ...next, extensions: previous.extensions }
        : next,
    );
  }, []);

  /** A slot module that became present (or left) after the read: read again with the modules the form renders now. */
  const onExtensionModules = useCallback(
    (modules: string): void => {
      if (extensionModules.current === modules) return;
      extensionModules.current = modules;
      setRenderedModules(modules);
      void reload();
    },
    [reload],
  );

  useEffect(() => {
    setOpportunity(null);
    setLoading(true);
    // What was said about one Opportunity is not said about the next.
    setRecent([]);
    setOutcomesShown(false);
    void reload();
  }, [reload]);

  // Order status names are `orders`' and need `orders:read`. Without them the
  // codes are shown — less friendly, still true.
  useEffect(() => {
    let alive = true;
    crmApi
      .listOrderStatuses()
      .then((statuses) => {
        if (alive) setOrderStatuses(statuses);
      })
      .catch(() => {
        if (alive) setOrderStatuses([]);
      });
    return (): void => {
      alive = false;
    };
  }, []);

  const salesChannelId = opportunity?.salesChannelId ?? null;
  useEffect(() => {
    if (!salesChannelId) {
      setSalesChannelName(null);
      return undefined;
    }
    let alive = true;
    crmApi
      .lookupSalesChannels()
      .then((channels) => {
        if (!alive) return;
        const channel = channels.find((item) => item.id === salesChannelId);
        setSalesChannelName(channel ? salesChannelLabel(channel, language) : null);
      })
      .catch(() => {
        if (alive) setSalesChannelName(null);
      });
    return (): void => {
      alive = false;
    };
  }, [salesChannelId, language]);

  const unresolved = opportunity?.unresolvedPropagations;
  const unresolvedIds = useMemo(
    () => new Set((unresolved ?? []).map((outcome) => outcome.id)),
    [unresolved],
  );

  // This visit's outcomes first, then the refusals left open by earlier ones.
  const outcomes = useMemo(() => {
    const seen = new Set(recent.map((outcome) => outcome.id));
    return [...recent, ...(unresolved ?? []).filter((outcome) => !seen.has(outcome.id))];
  }, [recent, unresolved]);

  useEffect(() => {
    if (outcomes.length > 0) setOutcomesShown(true);
  }, [outcomes.length]);

  // The breadcrumb names the Opportunity ("…" until it has loaded).
  useBreadcrumbTrail([{ label: opportunity?.title ?? '' }]);

  const back = { label: t('opportunity.detail.back'), to: LIST_PATH };

  if (opportunity === null) {
    return (
      <>
        <PageHeader title={t('opportunity.detail.title')} back={back} />
        {loading ? (
          <>
            <p role="status" className="text-sm text-muted-foreground">
              {t('opportunity.detail.loading')}
            </p>
            {/* The shape of what is coming: the bar and the tabs, the facts beside them. */}
            <div aria-hidden="true" className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
              <div className="space-y-6">
                <div className="h-24 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" />
                <div className="h-72 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" />
              </div>
              <div className="h-72 animate-pulse rounded-lg bg-muted motion-reduce:animate-none lg:h-full" />
            </div>
          </>
        ) : (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{error ?? t('opportunity.detail.error')}</span>
              <span className="flex gap-2">
                <Button className="min-h-11 sm:min-h-8" variant="outline" size="sm" onClick={(): void => void reload()}>
                  {tCore('common.action.retry')}
                </Button>
                <Button className="min-h-11 sm:min-h-8" asChild variant="ghost" size="sm">
                  <Link to={LIST_PATH}>{t('opportunity.detail.back')}</Link>
                </Button>
              </span>
            </AlertDescription>
          </Alert>
        )}
      </>
    );
  }

  // `specs/209-quote-led-crm/` T067, research R-09 — a quote's Opportunity in quote-led mode is
  // worked on the quote's page: once the read succeeded (CRM's own access check, so no quote id
  // reaches a reader who could not read the Opportunity), the address leads there, its tab and
  // Event mapped. A reader who may not open quotes (A-4) stays here.
  if (opportunity.quoteRequest !== undefined) {
    const askedTab = searchParams.get(TAB_PARAM);
    // `EventsTab`'s `EVENT_PARAM`, named here without pulling the tab's chunk into this one.
    const askedEvent = searchParams.get('event');
    const quotePage = opportunityHref(opportunity, hasPermission, {
      ...(askedTab === null ? {} : { tab: askedTab }),
      ...(askedEvent === null ? {} : { event: askedEvent }),
    });
    if (quotePage !== null) return <Navigate replace to={quotePage} state={{ [QUOTE_LED_NOTICE]: 'opportunity' }} />;
  }

  const onMoved = (result: OpportunityTransitionResult): void => {
    setRecent(result.propagation);
    accept(result.opportunity);
  };

  const onRetried = async (previousId: string, outcome: PropagationOutcome): Promise<void> => {
    await reload();
    setRecent((previous) =>
      previous.some((item) => item.id === previousId)
        ? previous.map((item) => (item.id === previousId ? outcome : item))
        : [outcome, ...previous],
    );
  };

  const onDismissed = async (outcomeId: string): Promise<void> => {
    await reload();
    setRecent((previous) => previous.filter((item) => item.id !== outcomeId));
  };

  const hostTab = OPPORTUNITY_TABS.find((candidate) => candidate.id === activeTab);
  const contributedTab = hostTab ? undefined : contributed.tabs.find((candidate) => candidate.id === activeTab);
  const tab = hostTab ?? (contributedTab ? undefined : OPPORTUNITY_TABS[0]);
  const TabComponent = tab?.component;

  // A tab's count is read from the Opportunity the page holds; zero draws
  // nothing. The kit names a counted tab "Notes, items: 3" unless the tab says
  // what it counts ("Messages, unread: 2").
  const hostItems = OPPORTUNITY_TABS.map((candidate) => {
    const label = t(candidate.labelKey);
    const count = candidate.count?.(opportunity) ?? 0;
    return {
      value: candidate.id,
      label,
      count,
      ...(candidate.countLabelKey ? { countLabel: t(candidate.countLabelKey, { label, count }) } : {}),
    };
  });
  // The contributed tabs go after Events — what is planned for the deal — and
  // each brings its own label and count (none until it is known), and its
  // module, which the kit draws as `data-module` (spec 197 FR-006b).
  const contributedItems = contributed.tabs.map((candidate) => ({
    value: candidate.id,
    label: candidate.label,
    module: candidate.module,
    count: candidate.count ?? 0,
    ...(candidate.countLabel === undefined ? {} : { countLabel: candidate.countLabel }),
  }));
  const afterEvents = OPPORTUNITY_TABS.findIndex((candidate) => candidate.id === EVENTS_TAB_ID) + 1;
  const items = [...hostItems.slice(0, afterEvents), ...contributedItems, ...hostItems.slice(afterEvents)];

  return (
    <OpportunityExtensionModulesContext.Provider value={renderedModules}>
      <OpportunityTitle
        // A title is the operator's and may be one long word: it wraps inside
        // the header instead of pushing the page sideways.
        className="[&>div:first-child]:min-w-0 [&_h1]:flex-wrap"
        opportunity={opportunity}
        canWrite={canWrite}
        onChange={accept}
        beside={
          <Badge className="shrink-0 font-medium" style={statusBadgeStyle(opportunity.status.color)}>
            {opportunity.status.name}
          </Badge>
        }
        // `specs/224-crm-stalled-opportunities/` FR-031 — the two marks beside the status, outside
        // the heading so its name stays the title; what a day is, once, behind the ⓘ.
        marks={
          opportunity.stall || (opportunity.overdue && opportunity.expectedCloseDate) ? (
            <>
              {opportunity.stall ? (
                <StallBadgeWithHelp mark={opportunity.stall} statusName={opportunity.status.name} />
              ) : null}
              {opportunity.overdue && opportunity.expectedCloseDate ? (
                <OverdueBadge expectedCloseDate={opportunity.expectedCloseDate} />
              ) : null}
            </>
          ) : undefined
        }
        description={
          <>
            <span>{opportunity.number}</span>
            <MetaSeparator />
            <span className="[overflow-wrap:anywhere]">{opportunity.organization.name}</span>
            <MetaSeparator />
            <span>{opportunity.assignee?.name ?? t('assignment.unassigned')}</span>
            {salesChannelName ? (
              <>
                <MetaSeparator />
                <span>{salesChannelName}</span>
              </>
            ) : null}
          </>
        }
        back={back}
        actions={
          canDelete ? (
            <Button
              variant="outline"
              className="min-h-11 text-destructive hover:text-destructive sm:min-h-9"
              onClick={(): void => {
                setDeleteError(null);
                setConfirmingDelete(true);
              }}
            >
              <Trash2 aria-hidden="true" className="size-4" />
              {t('opportunity.delete.open')}
            </Button>
          ) : undefined
        }
      />

      {confirmingDelete ? (
        <ModalDialog
          title={t('opportunity.delete.title')}
          busy={deleting}
          onClose={(): void => setConfirmingDelete(false)}
          footer={
            <>
              <Button
                variant="outline"
                className="min-h-11 sm:min-h-9"
                disabled={deleting}
                onClick={(): void => setConfirmingDelete(false)}
              >
                {tCore('common.action.cancel')}
              </Button>
              <Button
                variant="destructive"
                className="min-h-11 sm:min-h-9"
                disabled={deleting}
                aria-busy={deleting}
                onClick={(): void => void remove()}
              >
                {t('opportunity.delete.confirm')}
              </Button>
            </>
          }
        >
          <p className="text-sm">
            {t('opportunity.delete.body', { number: opportunity.number, title: opportunity.title })}
          </p>
          {deleteError ? (
            <Alert variant="destructive" className="mt-4">
              <AlertDescription>{deleteError}</AlertDescription>
            </Alert>
          ) : null}
        </ModalDialog>
      ) : null}

      {/* A later read that failed leaves the last good one on screen. */}
      {error ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{error}</span>
            <Button className="min-h-11 sm:min-h-8" variant="outline" size="sm" onClick={(): void => void reload()}>
              {tCore('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {/*
        One grid from the header down. In the markup: the stage bar, what became
        of the Orders, the facts, the tabs — the order a narrow screen stacks
        them in, so value and deadline are never under a long tab. From `lg` the
        facts are the right column, beside all three; the last row is the
        flexible one, so a facts column taller than the left one stretches the
        space under the tabs and never the gaps between the cards.
      */}
      {/*
        `specs/193-admin-form-extensions/` WP-E4 — the editable facts of the
        sidebar and the Overview tab are the declared form `opportunity.edit`.
      */}
      <OpportunityEditForm
        // The form holds staged slot values about one Opportunity; another one starts clean.
        key={opportunity.id}
        opportunity={opportunity}
        canWrite={canWrite}
        salesChannelName={salesChannelName}
        orderStatuses={orderStatuses}
        onChange={accept}
        reload={reload}
        onExtensionModules={onExtensionModules}
        extensionsFailed={extensionsFailed}
        // The description is the Overview tab's: a refusal naming it shows that tab.
        onReveal={(key): void => {
          if (key === 'description') selectTab(DEFAULT_TAB_ID);
        }}
      >
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-[auto_auto_1fr]">
        <Card className="min-w-0 lg:col-start-1">
          <CardContent>
            <StageBar
              // The reason typed for one Opportunity is not the next one's.
              key={opportunity.id}
              opportunity={opportunity}
              canWrite={canWrite}
              onMoved={onMoved}
              reload={reload}
            />
          </CardContent>
        </Card>

        {outcomesShown || outcomes.length > 0 ? (
          <Card className="min-w-0 lg:col-start-1">
            <CardContent>
              <PropagationOutcomes
                opportunityId={opportunity.id}
                outcomes={outcomes}
                unresolvedIds={unresolvedIds}
                orderStatuses={orderStatuses}
                language={language}
                canWrite={canWrite}
                onRetried={onRetried}
                onDismissed={onDismissed}
              />
            </CardContent>
          </Card>
        ) : null}

        <OpportunitySidebar
          key={opportunity.id}
          className="min-w-0 lg:col-start-2 lg:row-span-3 lg:row-start-1"
          opportunity={opportunity}
          canWrite={canWrite}
          salesChannelName={salesChannelName}
          onChange={accept}
          reload={reload}
        />

        <RecordTabs
          className="min-w-0 overflow-hidden lg:col-start-1"
          items={items}
          value={tab?.id ?? contributedTab?.id ?? DEFAULT_TAB_ID}
          onValueChange={selectTab}
          idBase="crm-opportunity"
          aria-label={t('opportunity.tabs.label')}
        >
          <Suspense
            fallback={
              <p role="status" className="text-sm text-muted-foreground">
                {tCore('common.state.loading')}
              </p>
            }
          >
            {TabComponent ? (
              <TabComponent
                // A tab holds state about one Opportunity; another one starts clean.
                key={opportunity.id}
                opportunity={opportunity}
                onChange={accept}
                reload={reload}
                orderStatuses={orderStatuses}
              />
            ) : contributedTab ? (
              // A contributed panel holds state about one Opportunity too.
              <Fragment key={opportunity.id}>{contributed.renderPanel(contributedTab.id)}</Fragment>
            ) : null}
          </Suspense>
        </RecordTabs>

      </div>
      </OpportunityEditForm>

      {/*
        Panels other modules add about this Opportunity as a whole. The zone
        renders nothing when empty; at page level each contribution is a card
        of its own (`chrome="card"`, issue #1437). `crm` names no contributor.
      */}
      <AdminZone name="opportunity.detail.after" props={{ opportunityId: id }} chrome="card" />
    </OpportunityExtensionModulesContext.Provider>
  );
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default OpportunityDetail;

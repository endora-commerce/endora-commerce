import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useParams, useSearchParams } from 'react-router-dom';
import {
  CUSTOMER_ACCOUNT_FIELD_SET,
  CUSTOMER_ACCOUNT_FORMS,
  ENTITY_EXTENSIONS_INPUT_KEY,
  ERROR_CODES,
  type CustomFieldDefinitionDto,
  type ImpersonationStartResponse,
} from '@endora-commerce/contracts';
import {
  ApiError,
  SaveSessionProvider,
  apiClient,
  formatDateTime,
  refusedFieldPath,
  useAuth,
  useDetailResource,
  useModulePresence,
  useSaveSession,
  useUnsavedChangesPrompt,
  type DeclaredFormSubmission,
  type SavePart,
} from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Button,
  Badge,
  DetailSkeleton,
  EditorSection,
  Label,
  PageHeader,
  RecordTabs,
  Textarea,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { OrdersPanel, QuoteRequestsPanel, CartsPanel } from '../panels/HistoryPanels.js';
import { ConsentsPanel } from '../panels/ConsentsPanel.js';
import {
  OrganizationAssignmentField,
  CustomerGroupField,
  AddressesPanel,
} from '../panels/ManagementPanels.js';
import {
  ConfirmDialog,
  CustomFieldValuesPanel,
  DeclaredFormNotices,
  DeclaredFormProvider,
  DeclaredFormSection,
  DetailHeaderActions,
  RowActionMenuItem,
  RowActionMenuSeparator,
  SaveSessionActions,
  SaveSessionSummary,
  customFieldErrorsOf,
  ImmediateBadge,
  useDeclaredForm,
} from '@endora-commerce/admin-kit/components';
import { AdminZone, useRecordTabZone } from '@endora-commerce/admin-kit/zones';
import { History, ShoppingCart, UserRound } from 'lucide-react';
import { CustomerHistory } from '../components/CustomerHistory.js';
import { DeleteCustomerDialog } from '../components/DeleteCustomerDialog.js';
import { CUSTOMER_TAB_IDS, DEFAULT_TAB_ID, customerTabOf } from '../lib/customer-detail-tabs.js';
import { languageName } from '../lib/language-name.js';

interface AdminCustomerDetail {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  organizationId: string | null;
  organizationName: string | null;
  customerGroupId: string | null;
  customerGroupName: string | null;
  blocked: boolean;
  deleted: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  /** Issue #652 (D-292) — the customer's e-mail language; `null` while unknown. */
  preferredLanguage?: string | null;
  block: { blockedAt: string; blockReason: string | null } | null;
  deletion: { deletedAt: string; anonymizedAt: string | null } | null;
  customFieldValues?: Record<string, unknown>;
  /**
   * `specs/193-admin-form-extensions/` D-300.1 — the slot values of the modules the read named
   * with `?extensions=`; absent when it named none.
   */
  extensions?: Record<string, Record<string, unknown> | null>;
}

/** The e-mail language row's value: the language's name, the tag as secondary text. */
function EmailLanguage({ tag, adminLanguage }: { tag: string; adminLanguage: string }): ReactNode {
  const name = languageName(tag, adminLanguage);
  if (name === null) return <span data-language-tag="">{tag}</span>;
  return (
    <>
      <span data-language-name="">{name}</span>{' '}
      <span data-language-tag="" className="text-xs text-muted-foreground">
        {tag}
      </span>
    </>
  );
}

/**
 * Issue #1328 — what the operator's last impersonation step left: nothing yet, a
 * session this screen started (so it offers no second start), or one it ended.
 */
type ImpersonationState =
  | { phase: 'idle' }
  /**
   * Issue #3912 — `storefrontUrl` is the start's single-use hand-off link to the
   * channel's storefront, which sets the session on its own host. The cookie the
   * start set belongs to the API host, which a storefront on another host never reads.
   */
  | { phase: 'active'; storefrontUrl: string }
  | { phase: 'ended' };

/**
 * Issue #1471 — the account actions that take something away from the
 * customer, each asked about before it runs: its request, and the bundle prefix
 * of its question (`detail.confirm.<kind>.{title,message,action}`).
 */
type ConfirmedAction = 'block' | 'resetMfa';

/**
 * Issue #1517 (UX audit SALES-22) — the screen's own tabs, Profile, Activity and History, kept in `?tab=` so
 * a link can open either; `specs/197-universal-record-tabs/` WP-6 — and the tabs other modules add
 * through `customer.detail.tabs`. The screen's own tabs are `../lib/customer-detail-tabs.ts`.
 */
export { customerTabOf };

/**
 * `specs/193-admin-form-extensions/` WP-E3 — the declared form `customer_account.edit` shows no
 * core field (the page edits none of the profile), so its values never change.
 */
const NO_CORE_VALUES: Readonly<Record<string, unknown>> = Object.freeze({});

/** The slot fields the declared form would submit changed values of. */
function changedSlotCount(declared: DeclaredFormSubmission): number {
  return Object.values(declared.extensions ?? {}).reduce((sum, slice) => sum + Object.keys(slice).length, 0);
}

/**
 * `specs/193-admin-form-extensions/` D-300.56 — a stored customer field keyed `extensions` takes
 * the key, so the server refuses the slot values as a whole (`CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`,
 * which names no slot). Said at every slot this save changed, so the summary's "Show" and
 * `aria-invalid` point at them rather than at a custom field; any other refusal is the server's own.
 */
function refusalAtChangedSlots(err: unknown, submission: DeclaredFormSubmission): unknown {
  if (!(err instanceof ApiError) || err.envelope.error.code !== ERROR_CODES.CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN) return err;
  const message = err.envelope.error.message;
  const details = Object.entries(submission.extensions ?? {}).flatMap(([moduleId, slice]) =>
    Object.keys(slice).map((key) => ({ path: `extensions.${moduleId}.${key}`, message })),
  );
  return new ApiError(err.status, { ...err.envelope, error: { ...err.envelope.error, details } } as never);
}

/**
 * `specs/193-admin-form-extensions/` T138 (D-300.56) — the upgrade note that says what to do about a
 * customer field keyed `extensions`. The public documentation site rather than an instance's own,
 * as the sign-in screen's help link does: an instance may build no documentation site at all.
 */
const UPGRADE_NOTE = 'upgrading-an-instance/0.113.0/#customer-field-extensions-key';

/** That note in the admin's language: Polish under `pl`, English (the site's default) otherwise. */
export function extensionsKeyNoteUrl(language: string): string {
  const locale = language.split('-')[0]?.toLowerCase() === 'pl' ? 'pl/' : '';
  return `https://docs.commerce.endora.software/${locale}${UPGRADE_NOTE}`;
}

/**
 * The customer's custom-field definitions, read once by the page: the custom-field panel is handed
 * them (it asks for none of its own), and the page learns from them whether a stored field takes the
 * `extensions` key. `null` while the read is out or after it failed; the panel then reads them
 * itself and says a failure as it always has.
 */
function useCustomerDefinitions(): { definitions: CustomFieldDefinitionDto[] | null; settled: boolean } {
  const [state, setState] = useState<{ definitions: CustomFieldDefinitionDto[] | null; settled: boolean }>({
    definitions: null,
    settled: false,
  });
  useEffect(() => {
    let live = true;
    apiClient
      .get<{ data: CustomFieldDefinitionDto[] }>('/api/v1/admin/custom-fields/definitions?entityType=customer')
      .then(
        (res) => {
          if (live) setState({ definitions: res.data, settled: true });
        },
        () => {
          if (live) setState({ definitions: null, settled: true });
        },
      );
    return () => {
      live = false;
    };
  }, []);
  return state;
}

/** The host part's unsaved changes: one per edited custom field (feature 180, WP-8). */
function customFieldChangeCount(
  edited: Record<string, unknown> | undefined,
  stored: Record<string, unknown>,
): number {
  if (edited === undefined) return 0;
  return Object.entries(edited).filter(
    ([key, value]) => JSON.stringify(value ?? null) !== JSON.stringify(stored[key] ?? null),
  ).length;
}

/**
 * Feature 180, WP-8 (`specs/180-one-save-zone-editors/contracts/other-editors-save-ui.md` §3;
 * OQ-9 = A, FR-060, FR-061) — the customer detail runs one save session per customer. Its one
 * Save, in the page head, writes the customer's custom fields first (the host part, blocking) and
 * then every panel `customer.detail.after` contributed, in zone order. The account actions, the
 * organization and the customer-group assignments stay immediate and say so.
 *
 * Issue #1517 (UX audit SALES-22) — one card of two tabs instead of eleven stacked cards: the
 * account actions are the header's "More" menu, the organization and the group are fields of
 * the account section, and the history is the Activity tab.
 */
export function CustomerDetail(): ReactNode {
  const { id = '' } = useParams();
  return (
    <SaveSessionProvider resetKey={id} hostModule="customers">
      <CustomerDetailScreen key={id} id={id} />
    </SaveSessionProvider>
  );
}

function CustomerDetailScreen({ id }: { id: string }): ReactNode {
  const t = useTranslation('customers');
  const tCore = useTranslation('core');
  const adminLanguage = useTranslationContext().language;
  const { hasPermission, productVisibilityRestricted } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  // `specs/197-universal-record-tabs/` WP-6 (RT10 – RT12): the tabs other modules add, between
  // Profile and Activity. The kit has already applied both presence axes and the permission, and
  // reserves the screen's own ids from the zone's declaration. Called before the loading and error
  // returns below, so the hook order never changes. WP-12 (layer 2a, FR-030): the props carry the
  // page's save session, so a panel may join the one Save. No `panelKey`: the page has no
  // discard-and-reload, so there is no reload key to remount a panel with (FR-034).
  const session = useSaveSession();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const tabZoneProps = useMemo(() => ({ customerId: id, saveSession: session.handle }), [id, session.handle]);
  const contributed = useRecordTabZone('customer.detail.tabs', tabZoneProps, {
    fallback: (
      <p role="status" className="text-sm text-muted-foreground">
        {tCore('common.state.loading')}
      </p>
    ),
  });
  // An own tab, or a contributed one the reader can see now; anything else — a hidden or unknown
  // id — opens Profile and the address is left as it is.
  const tab = customerTabOf(
    searchParams.get('tab'),
    contributed.tabs.map((item) => item.id),
  );
  const navigationState: unknown = useLocation().state;
  // Selecting a tab replaces the history entry and keeps every other parameter and the
  // navigation state; Profile is the bare address.
  const selectTab = (next: string): void => {
    setSearchParams(
      (params) => {
        const updated = new URLSearchParams(params);
        if (next === DEFAULT_TAB_ID) updated.delete('tab');
        else updated.set('tab', next);
        return updated;
      },
      { replace: true, state: navigationState },
    );
  };
  /**
   * Opens a contributed tab and focuses its first marked field once its panel has mounted — the
   * panel and its fields load lazily, so the field is looked for a few times before the panel
   * itself takes focus (spec 197 P2, FR-052).
   */
  const showContributedTab = (next: string): void => {
    selectTab(next);
    let tries = 0;
    const focusFirstMarked = (): void => {
      const panel = document.querySelector<HTMLElement>('[data-customer-contributed-tab]');
      const marked = panel?.querySelector<HTMLElement>('[aria-invalid="true"]');
      if (marked) marked.focus();
      else if ((tries += 1) < 20) setTimeout(focusFirstMarked, 50);
      else panel?.focus();
    };
    setTimeout(focusFirstMarked, 0);
  };
  // The last account action's result, said beside the header's actions (DEC-12 a).
  const actionStatus = useInlineStatus();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Issue #1328 — the reason dialog, its in-flight start and refusal, and the outcome.
  const [impersonateOpen, setImpersonateOpen] = useState(false);
  const [impersonateReason, setImpersonateReason] = useState('');
  const [impersonateBusy, setImpersonateBusy] = useState(false);
  const [impersonateError, setImpersonateError] = useState<string | null>(null);
  const [impersonation, setImpersonation] = useState<ImpersonationState>({ phase: 'idle' });
  const [endingImpersonation, setEndingImpersonation] = useState(false);
  // Issue #1471 — the account action being asked about, its in-flight request and refusal.
  const [confirming, setConfirming] = useState<ConfirmedAction | null>(null);
  // Deleting has its own dialog: other modules may ask there what else ends with the account.
  const [deleting, setDeleting] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  // Where focus goes once the dialog or the session closes: the control that held it is
  // disabled or gone by then (WCAG 2.4.3).
  const storefrontLinkRef = useRef<HTMLAnchorElement>(null);
  // Impersonate is an entry of the header's "More" menu; once the session ends, focus goes
  // back to that menu's trigger, where the next start is.
  const headerActionsRef = useRef<HTMLDivElement>(null);
  // After a delete the menu holds nothing for a deleted account; Restore, which replaces it,
  // takes focus.
  const restoreButtonRef = useRef<HTMLButtonElement>(null);
  const focusRestoreOnceDeleted = useRef(false);
  useEffect(() => {
    if (!focusRestoreOnceDeleted.current || restoreButtonRef.current === null) return;
    focusRestoreOnceDeleted.current = false;
    restoreButtonRef.current.focus();
  });
  useEffect(() => {
    if (impersonation.phase === 'active') storefrontLinkRef.current?.focus();
    if (impersonation.phase === 'ended') {
      headerActionsRef.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
    }
  }, [impersonation]);

  // Issue #1447 (DS-14) — a skeleton on the first load only; every re-read after
  // an account action or a panel change keeps the customer on screen, marked
  // `aria-busy`.
  // `specs/193-admin-form-extensions/` D-300.1 — the slot fields' values come with the customer,
  // from exactly the modules whose slots the declared form renders (`?extensions=`); with none,
  // the read is the one it always was. Set below, once the declared form knows them.
  const extensionQuery = useRef('');
  const resource = useDetailResource<AdminCustomerDetail>(id, async () => {
    const query = extensionQuery.current === '' ? '' : `?extensions=${extensionQuery.current}`;
    const res = await apiClient.get<{ data: AdminCustomerDetail }>(`/api/v1/admin/customers/${id}${query}`);
    return res.data;
  });
  const c = resource.data;
  const reread = resource.refresh;
  const loadError =
    resource.error === null
      ? null
      : resource.error instanceof ApiError
        ? resource.error.envelope.error.message
        : t('detail.error');
  // A re-read clears the previous action's error, as it always has.
  const refresh = useCallback(async (): Promise<void> => {
    setError(null);
    await reread();
  }, [reread]);

  // --- The one Save (feature 180, WP-8) ---------------------------------------------------
  // The edited custom-field bag — `undefined` until the operator edits a field, so a Save that
  // touched none sends no custom-fields request (feature 175's embedded mode).
  const [customFieldDraft, setCustomFieldDraft] = useState<Record<string, unknown> | undefined>(undefined);
  const [customFieldErrors, setCustomFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const storedValues = c?.customFieldValues ?? {};

  /**
   * `specs/193-admin-form-extensions/` WP-E3 (FR-080, FR-083) — the declared form
   * `customer_account.edit`, which `customers` declares over `customer_accounts`' field set. It
   * shows no core field: it lays out the slot fields of present modules in its one section,
   * *Additional details* (shown beside the custom fields only while a slot is in it), and splits
   * off their values, which the host part sends as `extensions` in its one custom-field request
   * (FR-016).
   */
  const canManage = hasPermission('customers:manage');
  /**
   * Issue #3238 — each account action is offered on the code its own route enforces:
   * `POST …/mfa/reset` asks `mfa:reset` and `POST …/impersonate` asks
   * `customers:impersonate`; Block, Unblock, Reset password, Delete and Restore ask
   * `customers:manage` ({@link canManage}). The reset is `mfa`'s route, so it goes with that module (#3845).
   */
  const { isPresent } = useModulePresence();
  const canResetMfa = isPresent('mfa') && hasPermission('mfa:reset');
  const canImpersonate = hasPermission('customers:impersonate');
  // Issue #3239 — what the last detach did; cleared by an assignment or a new detach.
  const [orgNotice, setOrgNotice] = useState<string | null>(null);
  // T138 (D-300.56) — while a stored customer field is keyed `extensions`, the route refuses every
  // slot value, so the page does not offer that save: the slot fields are read-only, and a notice
  // in their section says why. Unknown (still reading, or the read failed) is not taken: the
  // refusal is then still said at the slots after a save (`refusalAtChangedSlots`).
  const customerDefinitions = useCustomerDefinitions();
  const extensionsKeyTaken =
    customerDefinitions.definitions?.some((definition) => definition.key === ENTITY_EXTENSIONS_INPUT_KEY) ?? false;
  const declared = useDeclaredForm({
    form: CUSTOMER_ACCOUNT_FORMS.edit,
    fieldSet: CUSTOMER_ACCOUNT_FIELD_SET,
    recordId: id,
    values: NO_CORE_VALUES,
    initialValues: NO_CORE_VALUES,
    onChange: () => undefined,
    extensions: c?.extensions ?? null,
    readOnly: !canManage,
    // A read-only slot is never submitted, so a staged value cannot reach the refusing route.
    slotsReadOnly: extensionsKeyTaken,
    render: {},
  });
  extensionQuery.current = declared.extensionModules.join(',');
  // A slot module that became present (or left) after the customer was read: read it again with
  // the modules the form now renders.
  const extensionModulesKey = extensionQuery.current;
  const readWith = useRef(extensionModulesKey);
  useEffect(() => {
    if (readWith.current === extensionModulesKey) return;
    readWith.current = extensionModulesKey;
    void reread();
  }, [extensionModulesKey, reread]);
  const declaredRef = useRef(declared);
  declaredRef.current = declared;

  const customFieldCount = customFieldChangeCount(customFieldDraft, storedValues);
  const hostCount = customFieldCount + changedSlotCount(declared.submission());
  // Leaving the page — an in-app link, a reload, closing the tab — asks once for every part.
  useUnsavedChangesPrompt(hostCount + session.dirtyCount > 0);

  const save = async (): Promise<void> => {
    const bag = customFieldDraft;
    const submission = declared.submission();
    const host: SavePart | null =
      hostCount > 0
        ? {
            id: 'host',
            label: t('detail.save.hostPartLabel'),
            blocking: true,
            count: hostCount,
            // The declared form's client rules, inside the session, so its summary would name them
            // and "Show" focus the first. `check()` judges core keys only, and this form shows none:
            // a slot field is judged on the server by its module's hook, and mapped back below.
            validate: async () => ({ fields: declaredRef.current.check() }),
            save: async () => {
              setCustomFieldErrors({});
              declaredRef.current.clearErrors();
              // The bag as the screen has always sent it, and the slot values beside it
              // (`specs/193-admin-form-extensions/` FR-016): one request, one Command.
              const body: Record<string, unknown> = {
                ...(bag !== undefined && customFieldCount > 0 ? bag : {}),
                ...(submission.extensions !== undefined ? { extensions: submission.extensions } : {}),
              };
              try {
                await apiClient.patch(`/api/v1/admin/customers/${id}/custom-fields`, body);
              } catch (err) {
                setCustomFieldErrors(customFieldErrorsOf(err) ?? {});
                // A slot's refusal, said at the slot it names (FR-044); a taken `extensions` key at
                // every slot this save changed (D-300.56). A slot on a contributed tab says it
                // there: its tab opens (spec 197 FR-052).
                const refusal = refusalAtChangedSlots(err, submission);
                declaredRef.current.applyError(refusal);
                const refusedTab = declaredRef.current.tabOfKey(refusedFieldPath(refusal) ?? '');
                if (refusedTab !== null) showContributedTab(refusedTab);
                throw err;
              }
              setCustomFieldDraft(undefined);
              await refresh();
            },
          }
        : null;
    if (host === null && sessionRef.current.dirtyCount === 0) return;
    setSaving(true);
    setError(null);
    try {
      await sessionRef.current.run(host);
    } finally {
      setSaving(false);
    }
  };

  /**
   * The summary's "Show": the host part's first marked field — a slot field or a custom field —
   * else its first custom field, on the Profile tab, which is opened first (a hidden control
   * cannot take focus). A participant of a contributed tab names its tab itself (spec 197 P2):
   * that tab is selected, which mounts its panel, and then its first marked field takes focus.
   */
  const showPart = (partId: string): void => {
    // A host-part refusal of a slot field on a contributed tab names that tab through the key
    // (spec 197 FR-052), as a participant names its own (P2).
    const firstRefused = Object.keys(declared.errors)[0];
    const contributedTab =
      partId === 'host' ? (firstRefused === undefined ? null : declared.tabOfKey(firstRefused)) : session.tabOf(partId);
    if (contributedTab !== null) {
      showContributedTab(contributedTab);
      return;
    }
    if (partId !== 'host') return;
    selectTab('profile');
    setTimeout(() => {
      const target =
        document.querySelector<HTMLElement>('[data-declared-section] [aria-invalid="true"], [id^="cf-"][aria-invalid="true"]') ??
        document.querySelector<HTMLElement>('[id^="cf-"]');
      target?.focus();
    }, 0);
  };

  const { show: showActionStatus, clear: clearActionStatus } = actionStatus;
  const act = useCallback(
    async (run: () => Promise<unknown>, done: string): Promise<void> => {
      setBusy(true);
      setError(null);
      clearActionStatus();
      try {
        await run();
        await refresh();
        showActionStatus(done);
      } catch (err) {
        setError(err instanceof ApiError ? err.envelope.error.message : t('detail.actionError'));
      } finally {
        setBusy(false);
      }
    },
    [refresh, showActionStatus, clearActionStatus, t],
  );

  const askToConfirm = (action: ConfirmedAction): void => {
    setConfirmError(null);
    setConfirming(action);
  };

  /**
   * Runs the confirmed action with its dialog still open: busy, so it cannot
   * be sent twice; a refusal stays in the dialog, next to the button that
   * retries it; success closes it and re-reads the customer.
   */
  const runConfirmed = async (action: ConfirmedAction): Promise<void> => {
    setConfirmBusy(true);
    setConfirmError(null);
    actionStatus.clear();
    try {
      if (action === 'block') await apiClient.post(`/api/v1/admin/customers/${id}/block`, {});
      else await apiClient.post(`/api/v1/admin/customers/${id}/mfa/reset`, {});
      setConfirming(null);
      await refresh();
      actionStatus.show(t(`detail.done.${action}`));
    } catch (err) {
      setConfirmError(err instanceof ApiError ? err.envelope.error.message : t('detail.actionError'));
    } finally {
      setConfirmBusy(false);
    }
  };

  /** The delete dialog closed after the account was deleted, whatever became of the choices beside it. */
  const afterDelete = async (): Promise<void> => {
    setDeleting(false);
    actionStatus.clear();
    focusRestoreOnceDeleted.current = true;
    await refresh();
    actionStatus.show(t('detail.done.delete'));
  };

  const startImpersonation = async (): Promise<void> => {
    setImpersonateBusy(true);
    setImpersonateError(null);
    const reason = impersonateReason.trim();
    try {
      // The customer route takes the reason and stores it outside the audit log (#1317),
      // and serves org-less customers too — the organization route needs an organization.
      const started = await apiClient.post<{ data: ImpersonationStartResponse }>(
        `/api/v1/admin/customers/${id}/impersonate`,
        reason === '' ? {} : { reason },
      );
      setImpersonation({ phase: 'active', storefrontUrl: started.data.storefrontHandoff.url });
      setImpersonateOpen(false);
      setImpersonateReason('');
    } catch (err) {
      setImpersonateError(err instanceof ApiError ? err.envelope.error.message : t('detail.actionError'));
    } finally {
      setImpersonateBusy(false);
    }
  };

  const endImpersonation = async (): Promise<void> => {
    setEndingImpersonation(true);
    setError(null);
    try {
      await apiClient.post('/api/v1/admin/impersonation/end', {});
      setImpersonation({ phase: 'ended' });
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('detail.actionError'));
    } finally {
      setEndingImpersonation(false);
    }
  };

  if (resource.initialLoading) return <DetailSkeleton label={t('detail.loading')} />;
  if (!c) {
    return (
      <>
        <PageHeader title={t('detail.title')} />
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            {loadError ?? t('detail.error')}
            <Button variant="outline" size="sm" onClick={(): void => void refresh()}>
              {tCore('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      </>
    );
  }

  // The organization and the group are fields below the list, not read-only rows of it: the
  // pickers show the current value (#1517).
  const info: Array<[string, ReactNode]> = [
    [t('detail.field.email'), c.email],
    [t('detail.field.created'), formatDateTime(c.createdAt, adminLanguage)],
    [
      t('detail.field.status'),
      c.deleted ? (
        <Badge variant="outline">{t('status.deleted')}</Badge>
      ) : c.blocked ? (
        <Badge variant="destructive">{t('status.blocked')}</Badge>
      ) : (
        <Badge>{t('status.active')}</Badge>
      ),
    ],
    [t('detail.field.lastLogin'), c.lastLoginAt ? formatDateTime(c.lastLoginAt, adminLanguage) : t('list.none')],
    // Issue #652 (D-292) — read-only: only the buyer changes it, on the storefront.
    // Issue #1328 — by name, in the admin's language; the tag stays as secondary text.
    [
      t('detail.field.emailLanguage'),
      c.preferredLanguage ? (
        <EmailLanguage tag={c.preferredLanguage} adminLanguage={adminLanguage} />
      ) : (
        t('detail.field.emailLanguageUnset')
      ),
    ],
  ];

  const fullName = `${c.firstName} ${c.lastName}`;
  // Profile's marker counts the host part and the stack zone's panels; a participant of a
  // contributed tab is that tab's, which the kit marks itself (spec 197 P2, FR-032).
  const profilePanelCount = session
    .dirtyParticipants()
    .filter((part) => session.tabOf(part.id) === null)
    .reduce((sum, part) => sum + (part.count ?? 1), 0);
  const unsaved = hostCount + profilePanelCount > 0;

  return (
    <DeclaredFormProvider form={CUSTOMER_ACCOUNT_FORMS.edit} declared={declared}>
      <PageHeader
        title={fullName}
        description={c.email}
        actions={
          // Issue #1517 (SALES-22, SALES-05) — the page Save is the one primary (Von Restorff);
          // the account's standing remedy (Unblock, Restore) is the one visible secondary; every
          // other account action is an entry of "More", Delete last and set apart (Hick, Fitts).
          <div ref={headerActionsRef} className="contents">
            <DetailHeaderActions
              status={actionStatus.props}
              moreBusy={busy}
              secondary={
                canManage && (c.blocked || c.deleted) ? (
                  <>
                    {c.blocked ? (
                      <Button
                        variant="outline"
                        disabled={busy}
                        aria-busy={busy}
                        onClick={(): void =>
                          void act(
                            () => apiClient.post(`/api/v1/admin/customers/${id}/unblock`, {}),
                            t('detail.done.unblock'),
                          )
                        }
                      >
                        {t('detail.action.unblock')}
                      </Button>
                    ) : null}
                    {c.deleted ? (
                      <Button
                        ref={restoreButtonRef}
                        variant="outline"
                        disabled={busy}
                        aria-busy={busy}
                        onClick={(): void =>
                          void act(
                            () => apiClient.post(`/api/v1/admin/customers/${id}/restore`, {}),
                            t('detail.done.restore'),
                          )
                        }
                      >
                        {t('detail.action.restore')}
                      </Button>
                    ) : null}
                  </>
                ) : null
              }
              primary={
                <SaveSessionActions
                  hostCount={hostCount}
                  canSave={canManage}
                  saving={saving}
                  onSave={(): void => void save()}
                />
              }
            >
              {/* A deleted account takes none of these: Restore comes first. Block is
                  reversible (Unblock), so it is not styled destructive; its weight is in the
                  confirmation (issue #1471). */}
              {canManage && !c.deleted && !c.blocked ? (
                <RowActionMenuItem onSelect={(): void => askToConfirm('block')}>
                  {t('detail.action.block')}
                </RowActionMenuItem>
              ) : null}
              {canManage && !c.deleted ? (
                <RowActionMenuItem
                  onSelect={(): void =>
                    void act(
                      () => apiClient.post(`/api/v1/admin/customers/${id}/password-reset`, {}),
                      t('detail.done.passwordReset'),
                    )
                  }
                >
                  {t('detail.action.passwordReset')}
                </RowActionMenuItem>
              ) : null}
              {/* Feature 042 — Platform-Admin 2FA reset (gated by mfa:reset). */}
              {canResetMfa && !c.deleted ? (
                <RowActionMenuItem onSelect={(): void => askToConfirm('resetMfa')}>
                  {t('detail.action.resetMfa')}
                </RowActionMenuItem>
              ) : null}
              {/* Issue #1328 — asks for a reason first; no second start while this one is open.
                  `specs/202-product-visibility-rules/` FR-102 — the server refuses a restricted
                  administrator the start (FR-099), so the entry says why instead, in a short
                  reason, and stays reachable with the arrow keys. `disabled` keeps its one meaning
                  here: this screen's own session is already running. */}
              {canImpersonate && !c.deleted && productVisibilityRestricted ? (
                <RowActionMenuItem disabledReason={t('detail.impersonate.restricted.hint')}>
                  {t('detail.action.impersonate')}
                </RowActionMenuItem>
              ) : null}
              {canImpersonate && !c.deleted && !productVisibilityRestricted ? (
                <RowActionMenuItem
                  disabled={impersonation.phase === 'active'}
                  onSelect={(): void => {
                    setImpersonateError(null);
                    setImpersonateOpen(true);
                  }}
                >
                  {t('detail.action.impersonate')}
                </RowActionMenuItem>
              ) : null}
              {canManage && !c.deleted ? <RowActionMenuSeparator /> : null}
              {canManage && !c.deleted ? (
                <RowActionMenuItem destructive onSelect={(): void => setDeleting(true)}>
                  {t('detail.action.delete')}
                </RowActionMenuItem>
              ) : null}
            </DetailHeaderActions>
          </div>
        }
      />

      <div className="mb-4 empty:hidden">
        <SaveSessionSummary outcome={session.lastOutcome} notices={session.notices} onShow={showPart} />
      </div>

      {/* A slot field's module switched off with an unsaved value: said, once (FR-052). */}
      <DeclaredFormNotices />

      {(error ?? loadError) ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error ?? loadError}</AlertDescription>
        </Alert>
      ) : null}

      {/* A support session is a standing state with its own remedy, so it is the one banner
          above the tabs. Mounted before it has text, so the outcome that arrives is announced. */}
      <div role="status" data-testid="impersonation-status" className="mb-4 empty:hidden">
        {impersonation.phase === 'idle' ? null : impersonation.phase === 'active' ? (
          <Alert>
            <AlertDescription className="space-y-3">
              <p>
                <strong>{t('detail.impersonate.started', { name: fullName })}</strong>{' '}
                {t('detail.impersonate.startedHelp')}
              </p>
              <div className="flex flex-wrap gap-3">
                <Button asChild>
                  <a ref={storefrontLinkRef} href={impersonation.storefrontUrl} target="_blank" rel="noopener noreferrer">
                    {t('detail.impersonate.openStorefront')}
                    <span className="sr-only"> {t('detail.impersonate.newTab')}</span>
                  </a>
                </Button>
                <Button
                  variant="outline"
                  disabled={endingImpersonation}
                  aria-busy={endingImpersonation}
                  onClick={(): void => void endImpersonation()}
                >
                  {t('detail.impersonate.end')}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : (
          <Alert>
            <AlertDescription>{t('detail.impersonate.ended')}</AlertDescription>
          </Alert>
        )}
      </div>

      <RecordTabs
        className="mb-4"
        items={[
          {
            value: 'profile',
            label: t('detail.tabs.profile'),
            icon: <UserRound />,
            // Zeigarnik: the tab says it holds what the page Save has not written yet.
            unsaved: unsaved ? t('detail.tabs.unsaved') : undefined,
          },
          // The contributed run goes before Activity and History, which stay last
          // (RT11), each with its own label, count and module, which the kit draws as
          // `data-module` (FR-006b).
          ...contributed.tabs.map((item) => ({
            value: item.id,
            label: item.label,
            module: item.module,
            count: item.count ?? 0,
            ...(item.countLabel === undefined ? {} : { countLabel: item.countLabel }),
            // Layer 2a: the kit's words while a participant of this tab holds a change (FR-032).
            unsaved: item.unsaved,
          })),
          { value: 'activity', label: t('detail.tabs.activity'), icon: <ShoppingCart /> },
          { value: 'history', label: t('detail.tabs.history'), icon: <History /> },
        ]}
        value={tab}
        onValueChange={selectTab}
        idBase="customer-detail"
        aria-label={t('detail.tabs.label')}
        panelProps={resource.busyProps}
      >
        {/* Profile stays mounted while Activity or a contributed tab is open: the zone's panels
            are participants of the page Save, and unmounting them would drop their drafts. */}
        <div hidden={tab !== 'profile'} className="space-y-(--section-gap)">
          <EditorSection title={t('detail.info.title')} action={<ImmediateBadge />}>
            <dl className="grid gap-3 sm:grid-cols-2">
              {info.map(([label, value]) => (
                <div key={label} className="space-y-1">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="text-sm">{value}</dd>
                </div>
              ))}
            </dl>
            {/* Issue #1517 — fields of this section, applied at once (the badge above), rather
                than two cards of one picker and one button each (Common Region). */}
            <div className="grid gap-4 pt-2 sm:grid-cols-2">
              <OrganizationAssignmentField
                key={c.organizationId ?? 'none'}
                customerId={id}
                customerName={`${c.firstName} ${c.lastName}`.trim() || c.email}
                customerEmail={c.email}
                organizationId={c.organizationId}
                organizationName={c.organizationName}
                canManage={canManage}
                onNotice={setOrgNotice}
                onChanged={(): void => void refresh()}
              />
              <CustomerGroupField
                key={c.customerGroupId ?? 'none'}
                customerId={id}
                customerGroupId={c.customerGroupId}
                onChanged={(): void => void refresh()}
              />
            </div>
            {/* Issue #3239 — outside the organization field, which remounts on the new
                organization: this live region stays mounted, so the change is announced. */}
            <p id="customer-organization-status" role="status" className="text-sm text-muted-foreground">
              {orgNotice ?? ''}
            </p>
          </EditorSection>
          <AddressesPanel customerId={id} organizationId={c.organizationId} onChanged={(): void => void refresh()} />
          {/* Feature 091 / P7b — the twin of `organization.detail.after`. **One mount**: the
              member carries no prop that could tell two mounts apart, so a second one would
              render every contribution twice; its own member rather than shared with the
              organization screen, because `unrendered-zone` is computed per member (Z13).
              Feature 180 — the page's save session: every panel here saves with the page Save.
              Issue #1517 — inside the Profile card, so its sections are sections, not cards. */}
          <AdminZone name="customer.detail.after" props={{ customerId: id, saveSession: session.handle }} />

          {/* `specs/193-admin-form-extensions/` WP-E3 — the declared form's one section: the slot
              fields present modules add to the customer. They save with the page Save, in the
              custom fields' request, so they sit beside the custom fields rather than in the
              immediate account section; the section is shown only while a slot is in it. */}
          {declared.extensionModules.length > 0 ? (
            <DeclaredFormSection
              section="details"
              frame={(content) => (
                <EditorSection title={t('detail.details.title')}>
                  {/* T138 — why these fields cannot be edited, in their own section (Common
                      Region), and where to read what to do. Static: present on load, not the
                      result of an action, so it is not announced. */}
                  {extensionsKeyTaken ? (
                    <Alert variant="warning" className="mb-4">
                      <AlertDescription>
                        {t('detail.details.extensionsKeyTaken')}{' '}
                        <a
                          className="underline underline-offset-2"
                          href={extensionsKeyNoteUrl(adminLanguage)}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {t('detail.details.extensionsKeyTakenLink')}
                          <span className="sr-only"> {t('detail.impersonate.newTab')}</span>
                        </a>
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {content}
                </EditorSection>
              )}
            />
          ) : null}

          {/* Feature 055 — operator-defined custom fields for this customer. Embedded (feature 180,
              WP-8): the bag is the host part of the page Save, one `PATCH …/custom-fields`, blocking,
              so a refused custom field writes no panel. T138 — handed the definitions the page read, once
              that read has answered; after a failed one the panel reads them itself. */}
          {customerDefinitions.settled ? (
            <CustomFieldValuesPanel
              entityType="customer"
              {...(customerDefinitions.definitions === null ? {} : { definitions: customerDefinitions.definitions })}
              values={customFieldDraft === undefined ? storedValues : { ...storedValues, ...customFieldDraft }}
              storedValues={storedValues}
              onChange={(bag): void => {
                setCustomFieldDraft(bag);
                setCustomFieldErrors({});
                // The last save's summary belongs to it: an edit clears it (FR-016).
                sessionRef.current.clearOutcome();
              }}
              fieldErrors={customFieldErrors}
            />
          ) : null}
        </div>

        {tab === 'activity' ? (
          <div className="space-y-(--section-gap)">
            <OrdersPanel customerId={id} />
            {isPresent('quote_requests') ? <QuoteRequestsPanel customerId={id} /> : null}
            <CartsPanel customerId={id} />
            <ConsentsPanel customerId={id} />
          </div>
        ) : null}

        {tab === 'history' ? <CustomerHistory customerId={id} reloadKey={JSON.stringify(c)} /> : null}

        {/* A contributed tab (spec 197 RT10 item 5): its panel, in the zone's error boundary. It
            saves its own data, immediately, or joins the page's one Save through the session in
            its props (layer 2a), its draft kept by the session while the panel is unmounted. */}
        {!(CUSTOMER_TAB_IDS as readonly string[]).includes(tab) ? (
          <div data-customer-contributed-tab={tab}>{contributed.renderPanel(tab)}</div>
        ) : null}
      </RecordTabs>

      {impersonateOpen ? (
        <ConfirmDialog
          title={t('detail.impersonate.title', { name: fullName })}
          message={
            <div className="space-y-3">
              <p>{t('detail.impersonate.message')}</p>
              <div className="space-y-1">
                <Label htmlFor="impersonation-reason">{t('detail.impersonate.reasonLabel')}</Label>
                <Textarea
                  id="impersonation-reason"
                  value={impersonateReason}
                  maxLength={1000}
                  rows={3}
                  aria-describedby="impersonation-reason-hint"
                  onChange={(e): void => setImpersonateReason(e.target.value)}
                />
                <p id="impersonation-reason-hint" className="text-xs text-muted-foreground">
                  {t('detail.impersonate.reasonHint')}
                </p>
              </div>
            </div>
          }
          confirmLabel={t('detail.impersonate.confirm')}
          busy={impersonateBusy}
          error={impersonateError}
          onConfirm={(): void => void startImpersonation()}
          onCancel={(): void => setImpersonateOpen(false)}
        />
      ) : null}

      {confirming ? (
        <ConfirmDialog
          title={t(`detail.confirm.${confirming}.title`, { name: fullName })}
          message={t(`detail.confirm.${confirming}.message`, { name: fullName, email: c.email })}
          confirmLabel={t(`detail.confirm.${confirming}.action`)}
          destructive
          busy={confirmBusy}
          error={confirmError}
          onConfirm={(): void => void runConfirmed(confirming)}
          onCancel={(): void => setConfirming(null)}
        />
      ) : null}

      {deleting ? (
        <DeleteCustomerDialog
          customerId={c.id}
          name={fullName}
          email={c.email}
          onCancel={(): void => setDeleting(false)}
          onDeleted={(): void => void afterDelete()}
        />
      ) : null}
    </DeclaredFormProvider>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default CustomerDetail;

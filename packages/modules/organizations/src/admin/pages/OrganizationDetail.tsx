import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Briefcase, Building2, History, Receipt, ShoppingCart, Users } from 'lucide-react';
import {
  ORGANIZATION_FIELD_SET,
  ORGANIZATION_FORMS,
  type AdminOrganization,
  type AdminOrganizationDetail,
  type OrganizationRoleRef,
  type OrganizationRoleView,
  type Warehouse,
} from '@endora-commerce/contracts';
import {
  ApiError,
  SaveSessionProvider,
  apiClient,
  formatDateTime,
  refusedFieldPath,
  useAuth,
  useDetailResource,
  useSaveSession,
  useSurfaceVisibility,
  useUnsavedChangesPrompt,
  type DeclaredFormSubmission,
  type SaveOutcome,
  type SavePart,
} from '@endora-commerce/admin-kit/lib';
import { FulfilmentStrategyPanel } from '../panels/FulfilmentStrategyPanel.js';
import { OrganizationHistory } from '../components/OrganizationHistory.js';
import { OrganizationSalesRepsTab } from '../components/OrganizationSalesRepsTab.js';
import { OrganizationRolesTab } from '../components/OrganizationRolesTab.js';
import { OrganizationAddressesSection } from '../components/OrganizationAddressesSection.js';
import { OrganizationMembersSection } from '../components/OrganizationMembersSection.js';
import { ConvertToCompanyForm, type ConvertToCompanyResult } from '../components/ConvertToCompanyForm.js';
import { ChangeTaxIdForm, taxIdChangeMessage, type ChangeTaxIdResult } from '../components/ChangeTaxIdForm.js';
import { ChangeVatStatusForm } from '../components/ChangeVatStatusForm.js';
import { organizationRolesClient } from '../api/roles.js';
import { ModerationActionsPanel } from '../panels/ModerationActionsPanel.js';
import { ApplicablePriceListsPanel } from '../panels/ApplicablePriceListsPanel.js';
import { HierarchyPanel } from '../panels/HierarchyPanel.js';
import { VatValidationPanel } from '../panels/VatValidationPanel.js';
import { newestRegistrationRow } from '../panels/vat-validation-view.js';
import { RestrictionsPanel, changedRestrictionLists, type RestrictionsSelection } from '../panels/RestrictionsPanel.js';
import { SalesChannelsPanel } from '../panels/SalesChannelsPanel.js';
import { MergedBanner } from '../merge/MergedBanner.js';
import { OrganizationMergeFlow } from '../merge/OrganizationMergeFlow.js';
import { MergedFromSection, OrganizationMergeNotices, useOrganizationMerges } from '../merge/OrganizationMergesSection.js';
import {
  CustomFieldValuesPanel,
  DeclaredFormNotices,
  DeclaredFormProvider,
  DeclaredFormSection,
  DetailHeaderActions,
  ImmediateBadge,
  ModalDialog,
  RowActionMenuItem,
  SaveSessionActions,
  SaveSessionSummary,
  customFieldErrorsOf,
  useBreadcrumbTrail,
  useDeclaredForm,
  type FulfilmentStrategyValue,
  OrganizationStatusBadge,
} from '@endora-commerce/admin-kit/components';
import { AdminZone, useAdminZone, useRecordTabZone } from '@endora-commerce/admin-kit/zones';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  DetailSkeleton,
  EditorSection,
  EditorSectionCollapseProvider,
  EditorSectionWork,
  FormField,
  InlineStatus,
  PageHeader,
  revealEditorSections,
  RecordTabs,
  Textarea,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { DEFAULT_ORGANIZATION_TAB, organizationTabOf, type OrganizationTab } from '../lib/organization-detail-tabs.js';
import { vatStatusLabelKey } from '../lib/vat-status-label.js';

/** The VAT validation panel's heading — where the moderation notice's link lands. */
const VAT_VALIDATION_HEADING_ID = 'organization-vat-validation';

/**
 * Issue #1515 (UX audit SALES-02) — the screen's tabs, kept in `?tab=` so a link can open one;
 * they are `../lib/organization-detail-tabs.ts`, re-exported here for the spelling this module's
 * code has always used. Other modules add whole tabs after them through the
 * `organization.detail.tabs` record-tab zone (`specs/197-universal-record-tabs/`).
 */
export { organizationTabOf, type OrganizationTab };

/** `GET /api/v1/admin/organizations/:id` (`adminOrganizationDetailSchema`, issue #599). */
type OrgDetail = AdminOrganizationDetail;

/** Either code reads an Organization's roles (`contracts/operator-api.md` §2). */
const READ_ROLES: [string, string] = ['organizations:read-roles', 'organizations:manage-roles'];

const KIND_ORDER: Record<OrganizationRoleRef['kind'], number> = { administrator: 0, member: 1, custom: 2 };

/** Administrator, Member, then custom roles by name — the order the role list answers in. */
function byKindThenName(a: OrganizationRoleRef, b: OrganizationRoleRef): number {
  return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name);
}

/**
 * Feature 180, WP-7 — the screen's own sections, staged for its one Save. A field is `undefined`
 * until the operator edits it; the stored organization (and the restrictions the panel read) is
 * the baseline every count and every `PATCH` body is computed against.
 */
interface HostEdits {
  /** The e-mails textarea as typed; parsed on Save, as it used to be parsed on blur. */
  emailsText?: string;
  fulfilment?: FulfilmentStrategyValue;
  /** The custom-field panel's `edit`-level bag, as it reports it. */
  customFieldValues?: Record<string, unknown>;
  restrictions?: RestrictionsSelection;
}

function parseEmails(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function storedFulfilment(org: OrgDetail): FulfilmentStrategyValue {
  return { strategy: org.fulfilmentStrategy ?? null, warehouseOrder: org.fulfilmentStrategyWarehouseOrder ?? [] };
}

/** A warehouse order only matters for `defined_order`, which is what the `PATCH` sends. */
function sameFulfilment(a: FulfilmentStrategyValue, b: FulfilmentStrategyValue): boolean {
  if (a.strategy !== b.strategy) return false;
  return a.strategy !== 'defined_order' || a.warehouseOrder.join('|') === b.warehouseOrder.join('|');
}

/** The custom fields the bag changes, against the stored values. */
function changedCustomFields(bag: Record<string, unknown> | undefined, stored: Record<string, unknown>): number {
  if (bag === undefined) return 0;
  return Object.entries(bag).filter(([key, value]) => JSON.stringify(value ?? null) !== JSON.stringify(stored[key] ?? null)).length;
}

/**
 * The `PATCH …/organizations/:id` body for the staged edits — only the fields that differ from
 * the stored organization, in the shapes the screen has always sent them.
 *
 * `specs/193-admin-form-extensions/` WP-E1 — the declared form `organization.edit` decides
 * which of its fields are submitted at all (a field hidden or made read-only by an override is
 * not, `field-slots.md` §3), and carries the slot fields' changed values as `extensions`, in this
 * one request (FR-016).
 */
function patchBodyOf(edits: HostEdits, org: OrgDetail, declared?: DeclaredFormSubmission): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const submitted = (key: string): boolean => declared === undefined || Object.prototype.hasOwnProperty.call(declared.core, key);
  if (edits.emailsText !== undefined && submitted('orderConfirmationEmails')) {
    const emails = parseEmails(edits.emailsText);
    if (emails.join('|') !== (org.orderConfirmationEmails ?? []).join('|')) body['orderConfirmationEmails'] = emails;
  }
  if (edits.fulfilment !== undefined && submitted('fulfilmentStrategy') && !sameFulfilment(edits.fulfilment, storedFulfilment(org))) {
    body['fulfilmentStrategy'] = edits.fulfilment.strategy;
    body['fulfilmentStrategyWarehouseOrder'] =
      edits.fulfilment.strategy === 'defined_order' ? edits.fulfilment.warehouseOrder : null;
  }
  if (changedCustomFields(edits.customFieldValues, org.customFieldValues ?? {}) > 0) {
    body['customFieldValues'] = edits.customFieldValues;
  }
  if (declared?.extensions !== undefined) body['extensions'] = declared.extensions;
  return body;
}

/** The slot fields the declared form would submit changed values of. */
function changedSlotCount(declared: DeclaredFormSubmission | undefined): number {
  return Object.values(declared?.extensions ?? {}).reduce((sum, slice) => sum + Object.keys(slice).length, 0);
}

/** The host part's unsaved changes: one per changed field, slot field, custom field and allow-list. */
function hostChangeCount(
  edits: HostEdits,
  org: OrgDetail,
  restrictions: RestrictionsSelection | null,
  declared?: DeclaredFormSubmission,
): number {
  const body = patchBodyOf(edits, org, declared);
  let count = ['orderConfirmationEmails', 'fulfilmentStrategy'].filter((key) => key in body).length;
  count += changedSlotCount(declared);
  count += changedCustomFields(edits.customFieldValues, org.customFieldValues ?? {});
  if (edits.restrictions !== undefined && restrictions !== null) count += changedRestrictionLists(edits.restrictions, restrictions);
  return count;
}

/**
 * Feature 180, WP-7 (`specs/180-one-save-zone-editors/contracts/other-editors-save-ui.md` §2;
 * US9, OQ-9 = A, OQ-11 = A; FR-060, FR-061) — one Save for the screen. Its own sections
 * (order-confirmation e-mails, fulfilment strategy, restrictions, custom fields) are staged and
 * written by it as the host part; `organization.detail.after`'s and `organization.detail.overview`'s
 * panels take part through the session. Members, hierarchy, moderation, VAT validation, sales
 * channels, roles and sales representatives stay immediate, each labelled so. The session is one
 * per organization.
 *
 * Issue #1468 (SALES-01, DEC-07) — one editor per concept. The organization status is changed only
 * by the moderation panel, its one writer, and shown read-only in the header; so is the VAT status,
 * and changed by the immediate "Change VAT status…" dialog (owner ruling OQ-1 = B). Neither is
 * staged, counted or sent by the Save.
 *
 * Issue #1515 (UX audit SALES-02) — one card of five tabs (`OrganizationTab`) instead of a stack
 * of cards: each panel is a section of its tab, the header holds Back and the one Save, and the
 * tax corrections sit on the Tax tab beside the values they change.
 */
export function OrganizationDetail(): ReactNode {
  const { id = '' } = useParams<{ id: string }>();
  return (
    <SaveSessionProvider resetKey={id} hostModule="organizations">
      <OrganizationDetailScreen id={id} />
    </SaveSessionProvider>
  );
}

function OrganizationDetailScreen({ id }: { id: string }): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('core');
  const own = useTranslation('organizations');
  const isVisible = useSurfaceVisibility();
  const canReadRoles = isVisible({ module: 'organizations', requiredPermission: READ_ROLES });
  // `specs/177-tax-id-scope/` (`contracts/admin-surfaces.md` §4.2).
  const canConvert = isVisible({ module: 'organizations', requiredPermission: 'organizations:convert-to-company' });
  const [converting, setConverting] = useState(false);
  // Issue #1040 — the tax-ID correction; its VAT validation is a `customers:manage` write.
  const canChangeTaxId = isVisible({ module: 'organizations', requiredPermission: 'organizations:change-tax-id' });
  const canValidateTaxId = isVisible({ module: 'organizations', requiredPermission: 'customers:manage' });
  const [changingTaxId, setChangingTaxId] = useState(false);
  // Issue #1468 — the VAT status correction is the `customers:manage` PATCH, offered like the
  // tax-ID change: only while `organizations` is present.
  const canChangeVatStatus = isVisible({ module: 'organizations', requiredPermission: 'customers:manage' });
  const [changingVatStatus, setChangingVatStatus] = useState(false);
  // `specs/192-organization-merge/` FR-080 — *Merge a duplicate into this organization*, and the
  // merges this organization takes part in, both under the merge's own code.
  const canMerge = isVisible({ module: 'organizations', requiredPermission: 'organizations:merge' });
  const [merging, setMerging] = useState(false);
  const navigate = useNavigate();
  // The Sales tab holds the host's sales-rep section, which gates itself on this code
  // (`OrganizationSalesRepsTab`), and the `organization.detail.sales` zone (issue #1452, UX
  // audit DS-20). The tab is offered while either has something to show (Z15), so it is never
  // an empty tab, and `?tab=sales` falls back to Overview when neither does.
  const canSeeSalesReps = isVisible({ module: 'organizations', requiredPermission: 'organizations:assign-sales-rep' });
  const salesContributions = useAdminZone('organization.detail.sales', { organizationId: id });
  const salesTabShown = canSeeSalesReps || salesContributions.length > 0;
  // `specs/197-universal-record-tabs/` WP-5 (RT10 – RT12): the tabs other modules add, after the
  // screen's own. The kit has already applied both presence axes, the permission and `match`, and
  // reserves the screen's own ids from the zone's declaration. WP-12 (layer 2a, FR-030): the props
  // carry the page's save session, so a panel may join the one Save; one that does not saves on its
  // own and the Save never counts it (FR-012). `panelKey` is the reload key below, so a version
  // conflict's discard remounts the open panel and it reads its values again (FR-034).
  const session = useSaveSession();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  // A new value remounts what holds a read of its own (the zones' panels, the custom-field
  // panel) and re-reads the restrictions — after a version conflict discarded every change.
  const [reloadKey, setReloadKey] = useState(0);
  const tabZoneProps = useMemo(() => ({ organizationId: id, saveSession: session.handle }), [id, session.handle]);
  const contributed = useRecordTabZone('organization.detail.tabs', tabZoneProps, {
    panelKey: reloadKey,
    fallback: (
      <p role="status" className="text-sm text-muted-foreground">
        {t('common.state.loading')}
      </p>
    ),
  });
  const contributedIds = useMemo(() => contributed.tabs.map((item) => item.id), [contributed.tabs]);
  const [searchParams, setSearchParams] = useSearchParams();
  // One of the screen's own tabs or a contributed one the reader can see now; anything else — a
  // hidden or unknown id — opens Overview and the address is left as it is (RT12, FR-014).
  const tab = organizationTabOf(searchParams.get('tab'), salesTabShown, contributedIds);
  const navigationState: unknown = useLocation().state;
  // Selecting a tab replaces the history entry and keeps every other parameter and the
  // navigation state; Overview is the bare address.
  const selectTab = useCallback(
    (next: string): void => {
      setSearchParams(
        (params) => {
          const updated = new URLSearchParams(params);
          if (next === DEFAULT_ORGANIZATION_TAB) updated.delete('tab');
          else updated.set('tab', next);
          return updated;
        },
        { replace: true, state: navigationState },
      );
    },
    [setSearchParams, navigationState],
  );
  /**
   * Opens a contributed tab and focuses its first marked field once its panel has mounted — the
   * panel and its fields load lazily, so the field is looked for a few times before the panel
   * itself takes focus (spec 197 P2, FR-052).
   */
  const showContributedTab = useCallback(
    (next: string): void => {
      selectTab(next);
      let tries = 0;
      const focusFirstMarked = (): void => {
        const panel = document.querySelector<HTMLElement>('[data-org-contributed-tab]');
        const marked = panel?.querySelector<HTMLElement>('[aria-invalid="true"]');
        if (marked) marked.focus();
        else if ((tries += 1) < 20) setTimeout(focusFirstMarked, 50);
        else panel?.focus();
      };
      setTimeout(focusFirstMarked, 0);
    },
    [selectTab],
  );
  // Feature 173 — the newest registration-time lookup's differing fields, as
  // the VAT validation panel loaded them, for the moderation notice.
  const [registryDivergenceCount, setRegistryDivergenceCount] = useState(0);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [error, setError] = useState<string | null>(null);
  /**
   * Issue #1499 (SALES-17, DEC-12 a) — a result is said beside the control that caused it, in
   * a region mounted empty from the first render: Save and the header's dialogs in the
   * header, a member write right above the Members section — not as a success banner above
   * the page.
   */
  const actionStatus = useInlineStatus();
  const membersStatus = useInlineStatus();
  // Issue #1515 — a tax correction's result, beside the Tax tab's buttons that opened it.
  const taxStatus = useInlineStatus();
  const clearActionStatus = actionStatus.clear;

  const { hasPermission } = useAuth();
  const [roleList, setRoleList] = useState<OrganizationRoleView[] | null>(null);

  // Issue #1516 (SALES-14) — whether a member dialog holds typed input.
  const [membersDirty, setMembersDirty] = useState(false);
  // Issue #1294 — the same for an address dialog, and how often the address book was written: a
  // Commerce panel that offers the addresses (quick order's defaults) reads them again.
  const [addressDirty, setAddressDirty] = useState(false);
  const [addressWrites, setAddressWrites] = useState(0);
  const addressesChanged = useCallback((): void => setAddressWrites((count) => count + 1), []);

  // Issue #1447 (DS-14, SALES-06) — a skeleton on the first load only. Every
  // re-read after an invite, a member change or a panel's save keeps the page,
  // its tab and the panels' own confirmations on screen, marked `aria-busy`;
  // this screen's old `quiet` option is now the only behaviour.
  // `specs/193-admin-form-extensions/` D-300.1 — the slot fields' values come with the record,
  // from exactly the modules whose slots the declared form renders (`?extensions=`); with none,
  // the read is the one it always was. Set below, once the declared form knows them.
  const extensionQuery = useRef('');
  const resource = useDetailResource<OrgDetail>(id, async () => {
    try {
      const query = extensionQuery.current === '' ? '' : `?extensions=${extensionQuery.current}`;
      const res = await apiClient.get<{ data: OrgDetail }>(`/api/v1/admin/organizations/${id}${query}`);
      return res.data;
    } catch (err) {
      if (err instanceof ApiError && err.envelope.error.code === 'NOT_FOUND') return null;
      throw err;
    }
  });
  const org = resource.data;
  // Issue #2629 — the breadcrumb names the organization ("…" until it has loaded).
  useBreadcrumbTrail([{ label: org?.name ?? '' }]);
  const reread = resource.refresh;
  const loadError =
    resource.error === null
      ? null
      : resource.error instanceof ApiError
        ? resource.error.envelope.error.message
        : t('organizations.detail.error.load');
  // A re-read clears the previous action's error, as the old full reload did.
  const refresh = useCallback(async (): Promise<void> => {
    setError(null);
    await reread();
  }, [reread]);

  // FR-062: assigning a role needs `customers:manage` alone, so the role list
  // is read only when the operator may read it; otherwise the selects offer the
  // roles the members hold. A personal Organization's role routes answer 404,
  // and so do a merged (archived) one's.
  const orgLoaded = org !== null;
  const isPersonal = org?.isPersonal === true;
  const isMerged = org?.mergedIntoOrganizationId != null;
  const refreshRoles = useCallback(async (): Promise<void> => {
    if (!canReadRoles || !orgLoaded || isPersonal || isMerged) {
      setRoleList(null);
      return;
    }
    try {
      const res = await organizationRolesClient.list(id);
      setRoleList(res.data);
    } catch {
      setRoleList(null);
    }
  }, [canReadRoles, orgLoaded, isPersonal, isMerged, id]);

  useEffect(() => {
    void refreshRoles();
  }, [refreshRoles]);

  const roleOptions = useMemo((): OrganizationRoleRef[] => {
    if (roleList) return roleList.map((r) => ({ id: r.id, name: r.name, kind: r.kind }));
    const held = new Map<string, OrganizationRoleRef>();
    for (const m of org?.members ?? []) held.set(m.organizationRole.id, m.organizationRole);
    return [...held.values()].sort(byKindThenName);
  }, [roleList, org]);

  // Active warehouses feed the org-level fulfilment-strategy picker's
  // defined-order list. Best-effort; failure leaves the list empty.
  useEffect(() => {
    apiClient
      .get<{ items: Warehouse[] }>('/api/v1/admin/warehouses?activeOnly=true&pageSize=200')
      .then((res) => setWarehouses(res.items))
      .catch(() => setWarehouses([]));
  }, []);

  // --- The one Save (feature 180, WP-7) -------------------------------------------------
  // The host part's writes need `customers:manage`; without it the screen's own sections are
  // read-only, so nothing is staged that the Save would never write (FR-035).
  const canManage = hasPermission('customers:manage');
  const [edits, setEdits] = useState<HostEdits>({});
  // The stored allow-lists, as the restrictions panel last read them.
  const [restrictionsStored, setRestrictionsStored] = useState<RestrictionsSelection | null>(null);
  const [restrictionsReloadKey, setRestrictionsReloadKey] = useState(0);
  // The last Save's restrictions `PUT` was refused (not a version conflict): the folded section
  // opens and says it holds refused work, until the lists are edited or saved. Kept per
  // organization id, so moving to another organization does not carry it over.
  const [restrictionsRefusedFor, setRestrictionsRefusedFor] = useState<string | null>(null);
  const [customFieldErrors, setCustomFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const busy = saving || session.saving;

  /**
   * `specs/193-admin-form-extensions/` WP-E1 — the screen's own editable fields are the declared
   * form `organization.edit`. The screen keeps its staged edits and its one `PATCH`; the form
   * lays the fields out with the effective overrides and the slot fields of present modules,
   * runs the client rules and splits off the slots' values. Each field keeps its markup (`field`
   * renderers). The e-mails are typed as text and parsed on Save, as before, so the form's value
   * is the parsed list while the textarea's change hands the screen the text.
   */
  const storedValues = useMemo(
    (): Record<string, unknown> => ({
      orderConfirmationEmails: org?.orderConfirmationEmails ?? [],
      fulfilmentStrategy: org?.fulfilmentStrategy ?? null,
    }),
    [org],
  );
  const fulfilmentNow = org === null ? null : (edits.fulfilment ?? storedFulfilment(org));
  const declared = useDeclaredForm({
    form: ORGANIZATION_FORMS.edit,
    fieldSet: ORGANIZATION_FIELD_SET,
    recordId: id,
    values: {
      orderConfirmationEmails: edits.emailsText === undefined ? storedValues['orderConfirmationEmails'] : parseEmails(edits.emailsText),
      fulfilmentStrategy: fulfilmentNow?.strategy ?? null,
    },
    initialValues: storedValues,
    onChange: (key, value) => {
      if (key === 'orderConfirmationEmails') changeEdits({ emailsText: value as string });
      else changeEdits({ fulfilment: value as FulfilmentStrategyValue });
    },
    extensions: org?.extensions ?? null,
    readOnly: !canManage,
    render: {
      orderConfirmationEmails: {
        // `FormField` wires the label, the override's help, the error and an
        // override's required marker (IX); a replacing control takes the
        // textarea's place (`input-controls.md` §3).
        field: (p) => (
          <FormField
            id={p.overrideControl != null ? p.control.id : 'orderConfEmails'}
            className="md:max-w-md"
            label={p.labelOverride ?? own('detail.orderConfirmationEmails')}
            help={p.helpOverride}
            error={p.error}
            required={p.required}
            describedBy="orderConfEmails-hint"
          >
            {(control) => (
              <>
                {p.overrideControl?.(control) ?? (
                  <Textarea
                    {...control}
                    className="min-h-20"
                    value={edits.emailsText ?? (org?.orderConfirmationEmails ?? []).join('\n')}
                    placeholder={p.placeholder ?? own('detail.orderConfirmationEmailsPlaceholder')}
                    disabled={busy || !canManage}
                    // An override's read-only, where the operator may otherwise write (D-300.18).
                    readOnly={canManage && p.readOnly}
                    onChange={(e): void => p.onChange(e.target.value)}
                  />
                )}
                <p id="orderConfEmails-hint" className="mt-1 text-xs text-muted-foreground">
                  {own('detail.orderConfirmationEmailsHint')}
                </p>
              </>
            )}
          </FormField>
        ),
      },
      fulfilmentStrategy: {
        field: (p) => (
          <FulfilmentStrategyPanel
            value={fulfilmentNow ?? { strategy: null, warehouseOrder: [] }}
            onChange={(next): void => p.onChange(next)}
            warehouses={warehouses.map((w) => ({ id: w.id, code: w.code, name: w.name }))}
            disabled={busy || !canManage || p.readOnly}
            {...(p.labelOverride === undefined ? {} : { title: p.labelOverride })}
            {...(p.helpOverride === undefined ? {} : { help: p.helpOverride })}
            error={p.error}
            unsaved={org !== null && edits.fulfilment !== undefined && !sameFulfilment(edits.fulfilment, storedFulfilment(org))}
          />
        ),
      },
    },
  });
  extensionQuery.current = declared.extensionModules.join(',');
  // A slot module that became present (or left) after the record was read: read it again with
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

  const hostCount = org !== null && canManage ? hostChangeCount(edits, org, restrictionsStored, declared.submission()) : 0;

  const changeEdits = useCallback((patch: Partial<HostEdits>): void => {
    setEdits((current) => ({ ...current, ...patch }));
    // The last save's summary belongs to it: an edit clears it (FR-016).
    sessionRef.current.clearOutcome();
    clearActionStatus();
  }, [clearActionStatus]);

  // The member dialogs hold unsaved data-entry of their own (each applies immediately on its
  // button); the page's Save covers the rest. Warn before leaving if any of them holds an edit.
  useUnsavedChangesPrompt(membersDirty || addressDirty || hostCount + session.dirtyCount > 0);

  // The latest stored organization, read by the host part when Save runs.
  const orgRef = useRef(org);
  orgRef.current = org;
  const conflictRef = useRef(false);

  /**
   * The host part's write, blocking: one `PATCH …/organizations/:id` with `expectedUpdatedAt`
   * for every changed field of the screen's own sections, then — when the allow-lists changed —
   * the restrictions `PUT`, gated by the version that `PATCH` answered (or the one read, when
   * nothing else changed). A `VERSION_CONFLICT` on either is flagged for the reload below; it
   * is rethrown, so the session writes no panel after it (FR-015).
   */
  const writeHost = useCallback(
    async (staged: HostEdits, stored: RestrictionsSelection | null, submission: DeclaredFormSubmission): Promise<void> => {
      const current = orgRef.current;
      if (current === null) return;
      setCustomFieldErrors({});
      declaredRef.current.clearErrors();
      const body = patchBodyOf(staged, current, submission);
      const restrictions =
        staged.restrictions !== undefined && stored !== null && changedRestrictionLists(staged.restrictions, stored) > 0
          ? staged.restrictions
          : null;
      let version = current.version ?? 0;
      let patched = false;
      let atRestrictions = false;
      try {
        if (Object.keys(body).length > 0) {
          const res = await apiClient.patch<{ data: AdminOrganization }>(`/api/v1/admin/organizations/${id}`, {
            ...body,
            ...(current.updatedAt !== undefined ? { expectedUpdatedAt: current.updatedAt } : {}),
          });
          patched = true;
          version = res.data.version ?? version;
        }
        if (restrictions !== null) {
          atRestrictions = true;
          await apiClient.put(`/api/v1/admin/organizations/${id}/restrictions`, {
            expectedVersion: version,
            paymentMethodIds: [...restrictions.paymentMethodIds],
            deliveryMethodIds: [...restrictions.deliveryMethodIds],
            warehouseIds: [...restrictions.warehouseIds],
          });
          setRestrictionsStored(restrictions);
          setRestrictionsRefusedFor(null);
        }
      } catch (err) {
        if (err instanceof ApiError && err.envelope.error.code === 'VERSION_CONFLICT') {
          conflictRef.current = true;
        } else {
          if (atRestrictions) setRestrictionsRefusedFor(id);
          setCustomFieldErrors(customFieldErrorsOf(err) ?? {});
          // A field rule or a slot's refusal, said at the field it names (FR-044). A slot on a
          // contributed tab says it there: its tab opens (spec 197 FR-052).
          declaredRef.current.applyError(err);
          const refusedTab = declaredRef.current.tabOfKey(refusedFieldPath(err) ?? '');
          if (refusedTab !== null) showContributedTab(refusedTab);
          if (patched) {
            // The organization's fields are saved; what is left staged is the allow-lists.
            setEdits((latest) => (latest.restrictions === undefined ? {} : { restrictions: latest.restrictions }));
            await refresh();
          }
        }
        throw err;
      }
      setEdits({});
      await refresh();
    },
    [id, refresh, showContributedTab],
  );

  /**
   * The one Save: the host part first (blocking), then every participant in zone order
   * (OQ-2 = A). A version conflict reloads the organization and discards every change on the
   * page — the host's and every panel's — and says so.
   */
  const savePage = async (): Promise<void> => {
    if (org === null) return;
    const staged = edits;
    const stored = restrictionsStored;
    const submission = declared.submission();
    const host: SavePart | null =
      hostCount > 0
        ? {
            id: 'host',
            label: own('detail.save.hostPartLabel'),
            blocking: true,
            count: hostCount,
            // The deployment's tightened rules, before the round trip (the server holds the same
            // ones): reported through the session, so its summary names them and "Show" opens the
            // tab that holds the field and focuses it.
            validate: async () => ({ fields: declared.check() }),
            save: async () => writeHost(staged, stored, submission),
          }
        : null;
    if (host === null && sessionRef.current.dirtyCount === 0) return;
    setSaving(true);
    setError(null);
    actionStatus.clear();
    conflictRef.current = false;
    try {
      const outcome = await sessionRef.current.run(host);
      if (conflictRef.current) {
        conflictRef.current = false;
        sessionRef.current.discardAll();
        setEdits({});
        setCustomFieldErrors({});
        setReloadKey((n) => n + 1);
        setRestrictionsReloadKey((n) => n + 1);
        await refresh();
        setError(own('detail.save.conflict'));
        return;
      }
      if (outcome.result === 'saved') actionStatus.show(t('organizations.detail.info.saved'));
    } finally {
      setSaving(false);
    }
  };

  /**
   * The summary's "Show": the part's first marked field, else its first control — on whichever
   * tab holds it, which is opened first (a hidden control cannot take focus). A participant of a
   * contributed tab names its tab itself (spec 197 P2): that tab is selected, which mounts its
   * panel, and then its first marked field takes focus.
   */
  const zoneRef = useRef<HTMLDivElement | null>(null);
  const overviewZoneRef = useRef<HTMLDivElement | null>(null);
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
    // A participant's controls are in the stack it rendered in: Overview's or Commerce's.
    const stack = session.zoneOf(partId) === 'organization.detail.overview' ? overviewZoneRef.current : zoneRef.current;
    const root: ParentNode | null = partId === 'host' ? document : stack;
    // Without a marked field, a participant's first control — preferring one in an open section
    // (a refused part's section opens by itself), so "Show" does not unfold an unrelated one.
    const controls = [...(stack?.querySelectorAll<HTMLElement>('select, input, textarea') ?? [])];
    const target =
      root?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
      (partId === 'host'
        ? document.getElementById('orderConfEmails')
        : (controls.find((control) => control.closest('[hidden]') === null) ?? controls[0]));
    const owner = target?.closest<HTMLElement>('[data-org-tab]')?.dataset['orgTab'];
    if (owner !== undefined) selectTab(organizationTabOf(owner, salesTabShown));
    // A control in a folded section of Commerce cannot take focus until the section opens.
    revealEditorSections(target);
    setTimeout(() => target?.focus(), 0);
  };

  /** The moderation notice's link: open the Tax tab, then bring the VAT validation into view. */
  const showVatValidation = (): void => {
    selectTab('tax');
    setTimeout(() => {
      const section = document.getElementById(VAT_VALIDATION_HEADING_ID);
      section?.scrollIntoView?.({ block: 'start' });
      section?.focus();
    }, 0);
  };

  /** Issue #1516 — a member write succeeded: say so, then re-read the Organization. */
  const membersChanged = useCallback(
    async (message: string): Promise<void> => {
      membersStatus.show(message);
      await refresh();
    },
    [refresh, membersStatus],
  );

  const archived = org?.mergedIntoOrganizationId != null;
  const merges = useOrganizationMerges(id, canMerge && org !== null && !archived, resource.data?.version ?? 0);

  // Where the moderation section sits on Overview is decided by the status the organization was
  // opened with, not the live one: an Approve must not move the section from under the operator's
  // cursor (and unmount it, losing its "Organization approved" status) — the next visit places it.
  const [moderationPlacement, setModerationPlacement] = useState<{ readonly id: string; readonly first: boolean } | null>(null);
  if (org && moderationPlacement?.id !== org.id) {
    setModerationPlacement({ id: org.id, first: org.status !== 'active' });
  }
  const moderationFirst = org && moderationPlacement?.id === org.id ? moderationPlacement.first : org?.status !== 'active';

  if (resource.initialLoading) return <DetailSkeleton label={t('organizations.loading')} />;
  if (!org)
    return loadError !== null ? (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          {loadError}
          <Button variant="outline" size="sm" onClick={(): void => void refresh()}>
            {t('common.action.retry')}
          </Button>
        </AlertDescription>
      </Alert>
    ) : (
      <Alert variant="warning">
        <AlertDescription>{t('organizations.detail.notFound')}</AlertDescription>
      </Alert>
    );

  // FR-051, FR-052 — an archived (merged) organization is read-only: its banner leads to the
  // organization it was merged into, and nothing on the screen writes.
  if (archived) {
    return (
      <>
        <PageHeader
          back={{ label: t('organizations.page.title'), to: '/organizations' }}
          title={org.name}
          titleActions={<Badge variant="outline">{own('merge.banner.archivedBadge')}</Badge>}
        />
        <MergedBanner survivorId={org.mergedIntoOrganizationId!} mergeId={org.mergeId ?? null} mergedAt={org.mergedAt ?? null} />
        <EditorSection chrome="card" title={t('organizations.detail.registeredAddress')}>
          <p className="text-sm">
            {org.registeredAddress.street}
            <br />
            {org.registeredAddress.postalCode} {org.registeredAddress.city}
            <br />
            {org.registeredAddress.country}
          </p>
        </EditorSection>
        {/* Issue #1031 — the archived organization keeps its own history, read only. */}
        <OrganizationHistory organizationId={org.id} isPersonal={org.isPersonal === true} chrome="card" />
      </>
    );
  }

  // Zeigarnik: a tab says it holds what the page Save has not written yet. The custom fields and
  // the `organization.detail.overview` panels are Overview's (issue #2550); every other host change
  // and every other stack-zone panel is Commerce's. A participant of a contributed tab is that
  // tab's, which the kit marks itself (spec 197 P2, FR-032).
  const customFieldCount = canManage ? changedCustomFields(edits.customFieldValues, org.customFieldValues ?? {}) : 0;
  const stackPanels = session.dirtyParticipants().filter((part) => session.tabOf(part.id) === null);
  const isOverviewPanel = (partId: string): boolean => session.zoneOf(partId) === 'organization.detail.overview';
  const overviewPanelCount = stackPanels.filter((part) => isOverviewPanel(part.id)).length;
  const overviewUnsaved = customFieldCount + overviewPanelCount > 0;
  const commercePanelCount = stackPanels
    .filter((part) => !isOverviewPanel(part.id))
    .reduce((sum, part) => sum + (part.count ?? 1), 0);
  const commerceUnsaved = hostCount - customFieldCount + commercePanelCount > 0;
  const unsavedLabel = own('detail.tabs.unsaved');
  const tabItems = [
    { value: 'overview' as const, label: own('detail.tabs.overview'), icon: <Building2 />, unsaved: overviewUnsaved ? unsavedLabel : undefined },
    { value: 'members' as const, label: own('detail.tabs.members'), icon: <Users /> },
    { value: 'commerce' as const, label: own('detail.tabs.commerce'), icon: <ShoppingCart />, unsaved: commerceUnsaved ? unsavedLabel : undefined },
    { value: 'tax' as const, label: own('detail.tabs.tax'), icon: <Receipt /> },
    ...(salesTabShown ? [{ value: 'sales' as const, label: own('detail.tabs.sales'), icon: <Briefcase /> }] : []),
    { value: 'history' as const, label: own('detail.tabs.history'), icon: <History /> },
    // The contributed run goes after the screen's last tab (RT11), each with its own label, count
    // and module, which the kit draws as `data-module` (FR-006b).
    ...contributed.tabs.map((item) => ({
      value: item.id,
      label: item.label,
      module: item.module,
      count: item.count ?? 0,
      ...(item.countLabel === undefined ? {} : { countLabel: item.countLabel }),
      // Layer 2a: the kit's words while a participant of this tab holds a change (FR-032).
      unsaved: item.unsaved,
    })),
  ];

  // Issue #1541 (SALES-15) — the status and only the transitions it allows.
  const moderation = (
    <ModerationActionsPanel
      organizationId={org.id}
      status={org.status}
      version={org.version ?? 0}
      blockedReason={org.blockedReason ?? null}
      rejectedReason={org.rejectedReason ?? null}
      approvedAt={org.approvedAt ?? null}
      registryDivergenceCount={registryDivergenceCount}
      vatValidationAnchorId={VAT_VALIDATION_HEADING_ID}
      {...(org.isPersonal ? {} : { onShowVatValidation: showVatValidation })}
      canModerate={canManage}
      onChanged={refresh}
    />
  );

  return (
    <>
      <PageHeader
        back={{ label: t('organizations.page.title'), to: '/organizations' }}
        title={org.name}
        description={
          <span>
            {/* A personal Organization has no tax ID (`specs/177-tax-id-scope/`). */}
            {org.isPersonal ? (
              <span>{t('organizations.personalAccount')}</span>
            ) : org.taxId ? (
              <>
                {t('organizations.detail.taxIdLabel')} <code className="font-mono text-xs">{org.taxId}</code>
              </>
            ) : null}
            {/* Issue #1468 — read-only here, a labelled text badge rather than colour alone; it is
                changed by "Change VAT status…" on the Tax tab. A personal Organization has one too. */}
            {org.isPersonal || org.taxId ? ' · ' : null}
            {/* Read-only, like the VAT status beside it: the moderation section stays its one writer
                (#1468), and sits at the foot of Overview once the organization is past moderation. */}
            <span>
              {t('organizations.detail.statusLabel')}: <OrganizationStatusBadge status={org.status} />
            </span>
            {' · '}
            <span>
              {t('organizations.detail.vatStatus')}:{' '}
              <Badge variant="outline">{own(vatStatusLabelKey(org.vatStatus, org.isPersonal))}</Badge>
            </span>
            {org.updatedAt ? (
              <>
                {' '}
                · {t('organizations.detail.updatedLabel')}{' '}
                <time dateTime={org.updatedAt}>{formatDateTime(org.updatedAt, language)}</time>
              </>
            ) : null}
          </span>
        }
        actions={
          // Issue #1515 (SALES-02) — the page Save is the one primary (Von Restorff), last in
          // reading order; the tax corrections moved to the Tax tab, beside what they change.
          <DetailHeaderActions
            status={actionStatus.props}
            primary={
              <SaveSessionActions hostCount={hostCount} canSave={canManage} saving={busy} onSave={(): void => void savePage()} />
            }
          >
            {/* `specs/192-organization-merge/` FR-080 — rare and irreversible, so in "More", away
                from the Save (Von Restorff, Fitts). A personal organization is never merged. */}
            {canMerge && !org.isPersonal ? (
              <RowActionMenuItem onSelect={(): void => setMerging(true)}>{own('merge.action.open')}</RowActionMenuItem>
            ) : null}
          </DetailHeaderActions>
        }
      />

      {showSummary(session.lastOutcome) || session.notices.length > 0 ? (
        <div className="mb-4">
          <SaveSessionSummary
            outcome={showSummary(session.lastOutcome) ? session.lastOutcome : null}
            notices={session.notices}
            onShow={showPart}
          />
        </div>
      ) : null}

      <OrganizationMergeNotices merges={merges} organizationId={org.id} />

      {(error ?? loadError) ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error ?? loadError}</AlertDescription>
        </Alert>
      ) : null}

      <DeclaredFormProvider form={ORGANIZATION_FORMS.edit} declared={declared}>
        <DeclaredFormNotices />

        {/* Issue #1515 (UX audit SALES-02) — one card of tabs instead of sixteen stacked cards
            and five more from the zone (Hick, Miller/Chunking, Common Region). Every tab stays
            mounted while another is open: the Save's participants keep their drafts, the VAT
            history feeds the moderation notice, and the tabs only change what is visible. */}
        <RecordTabs
          className="mb-4"
          items={tabItems}
          value={tab}
          onValueChange={selectTab}
          idBase="organization-detail"
          aria-label={own('detail.tabs.label')}
          panelProps={resource.busyProps}
        >
          <div hidden={tab !== 'overview'} data-org-tab="overview" className="space-y-(--section-gap)">
            {/* An active organization opens on what the people selling to it need, and moderation
                (still the status's one writer, #1468) closes the tab. One awaiting verification
                opens on its moderation, the decision to make; a blocked or rejected one too, so its
                reason and Unblock are not buried. */}
            {moderationFirst ? moderation : null}

            {/* Issue #2550 — what other modules say about the organization, right under its
                moderation unless it is active, and first on the tab when it is. Sections of this tab's card, not cards. The status is the page's, so
                a panel shown only while the organization is `pending_verification` goes once the
                moderation decision has been re-read. The wrapper draws no rule and is hidden while
                the zone renders nothing, so without a contribution the tab is what it was. A panel
                here takes part in the page's one Save; re-keyed with the Commerce stack when a
                version conflict discarded every change. */}
            <div ref={overviewZoneRef} className="space-y-(--section-gap) empty:hidden">
              <AdminZone
                key={reloadKey}
                name="organization.detail.overview"
                props={{ organizationId: org.id, saveSession: session.handle, status: org.status }}
              />
            </div>

            <EditorSection title={t('organizations.detail.registeredAddress')}>
              <p className="text-sm">
                {org.registeredAddress.street}
                <br />
                {org.registeredAddress.postalCode} {org.registeredAddress.city}
                <br />
                {org.registeredAddress.country}
              </p>
            </EditorSection>

            {/* Issue #1294 — the address book the storefront and checkout use. Its writes are immediate. */}
            <OrganizationAddressesSection
              key={org.id}
              organizationId={org.id}
              defaultCountry={org.registeredAddress?.country ?? null}
              canManage={canManage}
              onChanged={addressesChanged}
              onDirtyChange={setAddressDirty}
            />

            {/* Feature 056 US1 — organization hierarchy (parent picker + subtree view). */}
            <HierarchyPanel organizationId={org.id} parentId={org.parentId ?? null} onChanged={refresh} />

            {/* Feature 055 — operator-defined custom fields for this organization. Embedded rather
                than saving on its own (feature 180, WP-7): its bag travels in the host part's one
                `PATCH`, under the organization's `expectedUpdatedAt`, so the record's version check
                guards it with the rest (research R15). */}
            <MergedFromSection merges={merges} organizationId={org.id} />

            <CustomFieldValuesPanel
              key={reloadKey}
              entityType="organization"
              values={edits.customFieldValues === undefined ? (org.customFieldValues ?? {}) : { ...(org.customFieldValues ?? {}), ...edits.customFieldValues }}
              storedValues={org.customFieldValues ?? {}}
              onChange={(bag): void => changeEdits({ customFieldValues: bag })}
              fieldErrors={customFieldErrors}
              readOnly={!canManage}
            />

            {moderationFirst ? null : moderation}
          </div>

          <div hidden={tab !== 'members'} data-org-tab="members" className="space-y-(--section-gap)">
            {/* Issue #1516 (SALES-14) — one Members section: the list, one Add member, and the
                edit and remove dialogs. Its writes stay immediate. */}
            <InlineStatus {...membersStatus.props} className={membersStatus.props.children ? 'mb-2' : ''} />
            <OrganizationMembersSection
              organizationId={org.id}
              organizationName={org.name}
              isPersonal={org.isPersonal === true}
              members={org.members}
              roleOptions={roleOptions}
              canManage={canManage}
              canReadCustomFields={hasPermission('custom_fields:read')}
              onChanged={membersChanged}
              onStale={refresh}
              onDirtyChange={setMembersDirty}
            />

            {/* Feature 170 — the Organization's roles (US 7). Mounted for a company
                Organization and an operator holding a role code; it hides itself
                otherwise and requests nothing. */}
            <OrganizationRolesTab
              organizationId={org.id}
              isPersonal={org.isPersonal === true}
              onRolesChanged={(): void => {
                void refreshRoles();
                void refresh();
              }}
            />
          </div>

          <div hidden={tab !== 'commerce'} data-org-tab="commerce" className="space-y-(--section-gap)">
            {/* UX review — Commerce is a long run of independent settings (channels, ordering rules,
                price lists, and what other modules add), so its sections fold: each shows its heading
                and opens on it. A folded section stays mounted, says when it holds unsaved work and
                opens on a refused field; contributed sections fold with the host's own. */}
            {/* Another organization starts its sections afresh: the page shows its skeleton while
                it loads (useDetailResource), so this subtree mounts anew. */}
            <EditorSectionCollapseProvider>
              {/* Feature 154 — the stores this Organization's members may use, first because it
                  decides whether they can sign in at all. */}
              <SalesChannelsPanel organizationId={org.id} />

              {/* `specs/193-admin-form-extensions/` WP-E1 — the declared form's two sections. A section
                  an override empties renders nothing, its frame included. */}
              <DeclaredFormSection
                section="notifications"
                frame={(content) => (
                  <EditorSection title={t('organizations.detail.notificationsCard')}>
                    <EditorSectionWork
                    invalid={declared.errors['orderConfirmationEmails'] !== undefined}
                    dirty={org !== null && edits.emailsText !== undefined && 'orderConfirmationEmails' in patchBodyOf({ emailsText: edits.emailsText }, org)} />
                    {content}
                  </EditorSection>
                )}
              />

              {/* Feature 026 US4 — per-Organization payment / delivery / warehouse allow-lists. Like the price
                  lists below, read with `customers:manage`, so a role without it is not offered them. */}
              {canManage ? (
              <RestrictionsPanel
                organizationId={org.id}
                value={edits.restrictions ?? restrictionsStored}
                onChange={(next): void => {
                  setRestrictionsRefusedFor(null);
                  changeEdits({ restrictions: next });
                }}
                onLoaded={setRestrictionsStored}
                reloadKey={restrictionsReloadKey}
                refused={restrictionsRefusedFor === org.id}
                disabled={busy || !canManage}
              />
              ) : null}

              {/* Org-level warehouse-picking (fulfilment) strategy override. */}
              <DeclaredFormSection section="fulfilment" />

              {/* Feature 026 US5 — read-only "what price lists apply to this org". */}
              {canManage ? <ApplicablePriceListsPanel organizationId={org.id} /> : null}

              {/* Feature 091 / P7b — the place where a module that has something to say about an
                  organization says it. **One mount, and that is a rule rather than a layout
                  choice**: this member carries no prop that could tell two mounts apart, so a
                  second one would render every contribution twice. Contributions arrive ordered by
                  their declared weight (`price_lists` 200, `quick_order` 300, `credit_limits` 450, `related_payers` and
                  `quote_requests` 500).

                  Issue #1515 — inside the Commerce tab's card, so its sections are sections, not
                  cards (no `chrome="card"`). A panel about who sells to the organization names
                  `organization.detail.sales` instead (DS-20, #1452). The wrapper draws the one rule
                  above the first of them and nothing at all when the zone renders nothing.

                  Feature 180, WP-7 — the panels here take part in this screen's one Save. Re-keyed
                  when a version conflict discarded every change, so each panel reads its stored
                  value again. */}
              <div ref={zoneRef} className="space-y-(--section-gap) border-t pt-(--section-gap) empty:hidden">
                <AdminZone
                  key={reloadKey}
                  name="organization.detail.after"
                  props={{ organizationId: org.id, saveSession: session.handle, addressesRevision: addressWrites }}
                />
              </div>
            </EditorSectionCollapseProvider>
          </div>

          <div hidden={tab !== 'tax'} data-org-tab="tax" className="space-y-(--section-gap)">
            <EditorSection
              title={own('detail.tax.title')}
              action={<ImmediateBadge />}
            >
              {/* A personal Organization has no tax ID, so no tax-ID label either
                  (`specs/177-tax-id-scope/` O14); a company row without one shows none. */}
              {org.isPersonal ? <p className="text-sm text-muted-foreground">{own('detail.tax.noTaxId')}</p> : null}
              <dl className="grid gap-3 sm:grid-cols-2">
                {!org.isPersonal && org.taxId ? (
                  <div className="space-y-1">
                    <dt className="text-xs text-muted-foreground">{t('organizations.detail.taxIdLabel')}</dt>
                    <dd className="text-sm">
                      <code className="font-mono">{org.taxId}</code>
                    </dd>
                  </div>
                ) : null}
                <div className="space-y-1">
                  <dt className="text-xs text-muted-foreground">{t('organizations.detail.vatStatus')}</dt>
                  <dd className="text-sm">
                    <Badge variant="outline">{own(vatStatusLabelKey(org.vatStatus, org.isPersonal))}</Badge>
                  </dd>
                </div>
              </dl>
              {/* The corrections sit beside the values they change (Proximity), as outline
                  buttons under the page's one primary; each opens its own dialog and applies at
                  once. Their result is said here, in a region mounted before it has text. */}
              <div className="flex flex-wrap items-center gap-2">
                {org.isPersonal && canConvert ? (
                  <Button type="button" variant="outline" onClick={(): void => setConverting(true)}>
                    {own('convertToCompany.button')}
                  </Button>
                ) : null}
                {!org.isPersonal && canChangeTaxId ? (
                  <Button type="button" variant="outline" onClick={(): void => setChangingTaxId(true)}>
                    {own('changeTaxId.button')}
                  </Button>
                ) : null}
                {canChangeVatStatus ? (
                  <Button type="button" variant="outline" onClick={(): void => setChangingVatStatus(true)}>
                    {own('changeVatStatus.button')}
                  </Button>
                ) : null}
                <InlineStatus {...taxStatus.props} className="max-w-sm" />
              </div>
            </EditorSection>

            {/* Feature 026 US7 — VAT-ID / NIP validation history + retrigger. A personal
                Organization has no tax ID to validate (`specs/177-tax-id-scope/` O14). */}
            {org.isPersonal ? null : (
              <VatValidationPanel
                organizationId={org.id}
                canManage={canManage}
                summary={{
                  outcome: org.vatValidation?.outcome ?? null,
                  provider: org.vatValidation?.provider ?? null,
                  validatedAt: org.vatValidation?.validatedAt ?? null,
                  retry: org.vatValidation?.retry ?? null,
                }}
                headingId={VAT_VALIDATION_HEADING_ID}
                onHistoryLoaded={(items) =>
                  setRegistryDivergenceCount(newestRegistrationRow(items)?.divergence?.length ?? 0)
                }
                onChanged={refresh}
              />
            )}
          </div>

          {salesTabShown ? (
            <div hidden={tab !== 'sales'} data-org-tab="sales" className="space-y-(--section-gap)">
              <OrganizationSalesRepsTab organizationId={org.id} />
              {/* Issue #1452 (UX audit DS-20) — what other modules say about selling to this
                  organization (`crm` 600, `projects` 650). Sections, not cards; outside the
                  Commerce one Save, so the zone carries no save session. An empty zone renders
                  nothing at all. */}
              <AdminZone name="organization.detail.sales" props={{ organizationId: org.id }} chrome="section" />
            </div>
          ) : null}

          {/* Issue #1031 — what was done to the organization. Mounted only while it is open: nothing
              is read for a tab nobody looks at, and opening it reads the newest entries. */}
          <div hidden={tab !== 'history'} data-org-tab="history">
            {tab === 'history' ? (
              <OrganizationHistory organizationId={org.id} isPersonal={org.isPersonal === true} reloadKey={org.updatedAt} />
            ) : null}
          </div>

          {/* A contributed tab (spec 197 RT10 item 5): its panel, in the zone's error boundary,
              mounted only while it is open; `renderPanel` answers nothing for one of the screen's
              own tabs. It saves its own data, or joins the page's one Save through the session in
              its props (layer 2a), its draft kept by the session while the panel is unmounted. */}
          {contributed.tabs.some((item) => item.id === tab) ? (
            <div data-org-contributed-tab={tab}>{contributed.renderPanel(tab)}</div>
          ) : null}
        </RecordTabs>
      </DeclaredFormProvider>

      {converting ? (
        <ModalDialog
          title={own('convertToCompany.dialogTitle')}
          onClose={(): void => setConverting(false)}
          widthClassName="max-w-2xl"
        >
          <ConvertToCompanyForm
            organizationId={org.id}
            defaultCountry={org.registeredAddress?.country ?? null}
            onCancel={(): void => setConverting(false)}
            onConverted={(result: ConvertToCompanyResult): void => {
              setConverting(false);
              taxStatus.show(conversionMessage(own, result));
              void refresh();
            }}
          />
        </ModalDialog>
      ) : null}

      {changingTaxId ? (
        <ModalDialog title={own('changeTaxId.dialogTitle')} onClose={(): void => setChangingTaxId(false)} widthClassName="max-w-lg">
          <ChangeTaxIdForm
            organizationId={org.id}
            currentTaxId={org.taxId ?? null}
            registeredCountry={org.registeredAddress?.country ?? null}
            canValidate={canValidateTaxId}
            onCancel={(): void => setChangingTaxId(false)}
            onChanged={(result: ChangeTaxIdResult): void => {
              setChangingTaxId(false);
              taxStatus.show(taxIdChangeMessage(own, result));
              void refresh();
            }}
          />
        </ModalDialog>
      ) : null}

      {merging ? (
        <ModalDialog
          title={own('merge.flow.title')}
          onClose={(): void => setMerging(false)}
          widthClassName="max-w-3xl"
          dismissOnScrim={false}
        >
          <OrganizationMergeFlow
            survivorId={org.id}
            survivorName={org.name}
            onCancel={(): void => setMerging(false)}
            onStarted={(merge): void => {
              setMerging(false);
              void navigate(`/organizations/merges/${merge.id}`);
            }}
          />
        </ModalDialog>
      ) : null}

      {changingVatStatus ? (
        <ModalDialog
          title={own('changeVatStatus.dialogTitle')}
          onClose={(): void => setChangingVatStatus(false)}
          widthClassName="max-w-lg"
        >
          <ChangeVatStatusForm
            organizationId={org.id}
            currentVatStatus={org.vatStatus}
            isPersonal={org.isPersonal}
            expectedUpdatedAt={org.updatedAt}
            onCancel={(): void => setChangingVatStatus(false)}
            onStale={(): void => void refresh()}
            onChanged={(changed): void => {
              setChangingVatStatus(false);
              taxStatus.show(own(changed ? 'changeVatStatus.success.changed' : 'changeVatStatus.success.unchanged'), changed ? 'success' : 'info');
              if (changed) void refresh();
            }}
          />
        </ModalDialog>
      ) : null}
    </>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default OrganizationDetail;

/**
 * A summary worth showing: anything but a full save. A version conflict is not one — it
 * discards the outcome with every change and the screen says so in its own words.
 */
function showSummary(outcome: SaveOutcome | null): boolean {
  return outcome !== null && outcome.result !== 'saved';
}

/** The page's success line after a conversion: the VAT validation's outcome when one ran. */
function conversionMessage(own: (key: string) => string, result: ConvertToCompanyResult): string {
  const outcome = result.vatValidation?.outcome;
  if (!outcome) return own('convertToCompany.success.plain');
  const known = ['validated', 'invalid', 'deferred', 'failed'];
  return own(`convertToCompany.success.${known.includes(outcome) ? outcome : 'failed'}`);
}

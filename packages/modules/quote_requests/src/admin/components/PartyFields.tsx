import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { Combobox, Select, type ComboboxOption } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { adminQuoteRequestBranchSearchResponseSchema, type AdminQuoteRequestBranchSearchResponse } from '@endora-commerce/contracts';
import {
  addressLine,
  contactChoosable,
  contactOptionsFor,
  type PartiesChangeScope,
  type PartyCandidates,
  type PartyContactOption,
  type PartyPayerOption,
} from '../parties.js';
import { contactEligibilityLabels, contactRoleLabels, payerKindLabels } from '../lib/labels.js';

/**
 * `specs/199-quote-request-parties/` — the three controls the create screen and the *Change
 * parties* dialog share: the branch search (FR-003), the contact (FR-004) and the payer (FR-001).
 * Native `<select>`s for the contact and the payer: short lists the keyboard already knows, with
 * `<optgroup>` for the branch / head-office split (Jakob); the branch is a search, because a
 * customer's tree may be large (Hick).
 */

export type BranchSearchItem = AdminQuoteRequestBranchSearchResponse['items'][number];

/** The branch a screen has chosen: its id and how the picker names it. */
export interface ChosenBranch {
  organizationId: string;
  name: string;
  taxId: string | null;
  /** The head office's name; `null` when the branch is the head office (or it is not known yet). */
  rootName: string | null;
}

export function chosenBranchOf(item: BranchSearchItem): ChosenBranch {
  return {
    organizationId: item.organizationId,
    name: item.name,
    taxId: item.taxId,
    rootName: item.isRoot ? null : item.root.name,
  };
}

const SEARCH_DEBOUNCE_MS = 250;
const SEARCH_MIN = 2;

/**
 * "branch — head office" (FR-003): a match is named with its head office, so two branches of the
 * same name in different trees are told apart; the tax ID is the description, where it is read in
 * passing (Miller: chunked, not run together with the name).
 */
export function branchOptionLabel(
  t: Translate,
  item: BranchSearchItem,
  /** The whole answer: a root with none of its tree listed is a standalone company (checkpoint B nit). */
  items: readonly BranchSearchItem[] = [item],
): ComboboxOption<string> {
  const label = item.isRoot ? item.name : t('parties.branch.option', { name: item.name, root: item.root.name });
  const hasTree = items.some((other) => other.organizationId !== item.organizationId && 'organizationId' in other.root && other.root.organizationId === item.organizationId);
  const role = item.isRoot ? (hasTree ? t('parties.branch.headOffice') : t('parties.branch.standalone')) : null;
  const description = joinParts(t, [role, item.taxId ? t('parties.taxIdValue', { taxId: item.taxId }) : null]);
  return { value: item.organizationId, label, ...(description !== null ? { description } : {}) };
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

/**
 * Two short facts on one line, through the catalogue's `parties.pair` ("{first} · {second}"), so
 * the separator is translated with the words (checkpoint B nit); one fact alone; none is `null`.
 */
export function joinParts(t: Translate, parts: readonly (string | null)[]): string | null {
  const present = parts.filter((part): part is string => part !== null);
  if (present.length === 0) return null;
  return present.reduce((first, second) => t('parties.pair', { first, second }));
}

export function BranchPicker(props: {
  id: string;
  value: ChosenBranch | null;
  onChange: (next: ChosenBranch | null) => void;
  ariaDescribedBy?: string | undefined;
  invalid?: boolean;
  disabled?: boolean;
}): ReactNode {
  const t = useTranslation('quote_requests');
  const [items, setItems] = useState<BranchSearchItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [failed, setFailed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);

  useEffect(
    () => (): void => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const runSearch = useCallback(async (q: string, seq: number): Promise<void> => {
    setSearching(true);
    setFailed(false);
    try {
      const params = new URLSearchParams({ q, limit: '20' });
      const res = await apiClient.get<{ data: unknown }>(`/api/v1/admin/quote-requests/branch-search?${params.toString()}`);
      if (seq !== seqRef.current) return;
      const parsed = adminQuoteRequestBranchSearchResponseSchema.safeParse(res?.data);
      if (!parsed.success) {
        console.error('[quote_requests] branch search answered a shape the contract does not describe', { issues: parsed.error.issues });
        setItems([]);
        setFailed(true);
        return;
      }
      setItems(parsed.data.items);
    } catch (error) {
      if (seq !== seqRef.current) return;
      console.error('[quote_requests] branch search failed', { error });
      setItems([]);
      setFailed(true);
    } finally {
      if (seq === seqRef.current) setSearching(false);
    }
  }, []);

  const handleSearchChange = useCallback(
    (next: string): void => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      const seq = ++seqRef.current;
      const trimmed = next.trim();
      setQuery(trimmed);
      if (trimmed.length < SEARCH_MIN) {
        setItems([]);
        setSearching(false);
        setFailed(false);
        return;
      }
      timerRef.current = setTimeout(() => void runSearch(trimmed, seq), SEARCH_DEBOUNCE_MS);
    },
    [runSearch],
  );

  const options = items.map((item) => branchOptionLabel(t, item, items));
  const emptyMessage = failed
    ? t('parties.branch.searchError')
    : query.length < SEARCH_MIN
      ? t('parties.branch.searchShort')
      : t('parties.branch.searchEmpty');

  return (
    <Combobox<string>
      id={props.id}
      options={options}
      value={props.value?.organizationId ?? null}
      selectedLabel={
        props.value
          ? props.value.rootName !== null
            ? t('parties.branch.option', { name: props.value.name, root: props.value.rootName })
            : props.value.name
          : ''
      }
      onChange={(id): void => {
        const item = items.find((candidate) => candidate.organizationId === id);
        props.onChange(item ? chosenBranchOf(item) : null);
      }}
      onSearchChange={handleSearchChange}
      manualFilter
      loading={searching}
      placeholder={t('parties.branch.placeholder')}
      emptyMessage={emptyMessage}
      ariaDescribedBy={props.ariaDescribedBy}
      invalid={props.invalid ?? false}
      ariaRequired
      disabled={props.disabled ?? false}
    />
  );
}

/**
 * A contact's option text: name, e-mail, a head-office account marked as one, and why it cannot be
 * chosen, in words (never colour alone). The mark is in the option itself because a closed select
 * shows only the chosen option's text, not its group (owner manual test 2026-12-04, item 1).
 */
function contactOptionText(t: Translate, contact: PartyContactOption): string {
  const base =
    contact.name !== null && contact.name.trim() !== '' ? (joinParts(t, [contact.name, contact.email]) ?? contact.email) : contact.email;
  const note = joinParts(t, [
    contact.role === 'head_office' ? contactRoleLabels.label(t, contact.role) : null,
    contact.eligibility === 'eligible' ? null : contactEligibilityLabels.label(t, contact.eligibility),
  ]);
  return note === null ? base : t('parties.option.withNote', { option: base, note });
}

export function ContactSelect(props: {
  id: string;
  candidates: PartyCandidates;
  value: string;
  onChange: (customerAccountId: string) => void;
  /** `create` and `any` list every contact; `branchOnly` the branch's eligible accounts (P7 = A). */
  mode: PartiesChangeScope['contact'] | 'create';
  /** The quote is already seen by the customer: only `eligible` accounts may be chosen. */
  shared: boolean;
  /** Kept selectable whatever its standing: the quote's current contact (it may stay). */
  currentContactId?: string | undefined;
  ariaDescribedBy?: string | undefined;
  invalid?: boolean;
  disabled?: boolean;
  /** The operator left the field (a screen marks it invalid only once touched). */
  onBlur?: () => void;
}): ReactNode {
  const t = useTranslation('quote_requests');
  const options = contactOptionsFor(props.candidates.contacts, props.mode);
  const branchContacts = options.filter((c) => c.role === 'branch');
  const headOfficeContacts = options.filter((c) => c.role === 'head_office');
  const enabled = (c: PartyContactOption): boolean =>
    c.customerAccountId === props.currentContactId || contactChoosable(c.eligibility, props.shared);
  const option = (c: PartyContactOption): ReactNode => (
    <option key={c.customerAccountId} value={c.customerAccountId} disabled={!enabled(c)}>
      {contactOptionText(t, c)}
    </option>
  );
  const root = props.candidates.root;
  return (
    <Select
      id={props.id}
      value={props.value}
      onChange={(e): void => props.onChange(e.target.value)}
      onBlur={props.onBlur}
      aria-describedby={props.ariaDescribedBy}
      aria-invalid={props.invalid || undefined}
      aria-required
      disabled={props.disabled}
    >
      <option value="" disabled>
        {options.length === 0 ? t('parties.contact.none') : t('parties.contact.placeholder')}
      </option>
      {branchContacts.length > 0 ? (
        // A head office or a standalone company is the buyer itself, not a branch (code review nit).
        <optgroup
          label={t(props.candidates.branch.isRoot ? 'parties.contact.group.buyer' : 'parties.contact.group.branch', {
            name: props.candidates.branch.name,
          })}
        >
          {branchContacts.map(option)}
        </optgroup>
      ) : null}
      {headOfficeContacts.length > 0 && root !== null ? (
        <optgroup label={t('parties.contact.group.headOffice', { name: root.name })}>
          {headOfficeContacts.map(option)}
        </optgroup>
      ) : null}
    </Select>
  );
}

export function PayerSelect(props: {
  id: string;
  candidates: PartyCandidates;
  value: string;
  onChange: (organizationId: string) => void;
  ariaDescribedBy?: string | undefined;
  invalid?: boolean;
  disabled?: boolean;
}): ReactNode {
  const t = useTranslation('quote_requests');
  return (
    <Select
      id={props.id}
      value={props.value}
      onChange={(e): void => props.onChange(e.target.value)}
      aria-describedby={props.ariaDescribedBy}
      aria-invalid={props.invalid || undefined}
      aria-required
      disabled={props.disabled}
    >
      <option value="" disabled>
        {t('parties.payer.placeholder')}
      </option>
      {props.candidates.candidates.map((c) => (
        <option key={c.organizationId} value={c.organizationId}>
          {t('parties.option.withNote', { option: c.name, note: payerKindLabels.label(t, c.kind) })}
        </option>
      ))}
    </Select>
  );
}

/** The chosen payer's tax ID and address, under its select (Proximity): what the PDF will print. */
export function PayerSummary(props: { payer: PartyPayerOption | null; id?: string }): ReactNode {
  const t = useTranslation('quote_requests');
  if (props.payer === null) return null;
  const address = addressLine(props.payer.address);
  return (
    <p id={props.id} className="text-xs text-muted-foreground">
      {joinParts(t, [props.payer.taxId ? t('parties.taxIdValue', { taxId: props.payer.taxId }) : null, address ?? t('parties.noAddress')])}
    </p>
  );
}


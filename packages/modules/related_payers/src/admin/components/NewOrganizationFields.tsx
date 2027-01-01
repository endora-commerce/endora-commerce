import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ERROR_CODES,
  taxIdProblem,
  type AdminCreateRequestOrganizationRequest,
  type OrganizationSalesChannelOptionsResponse,
} from '@endora-commerce/contracts';
import { ApiError, apiClient } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Button, Input, Label, Select } from '@endora-commerce/admin-kit/ui';
import { relatedPayersClient } from '../api.js';

/**
 * The fields of a new Organization the operator creates from `related_payers` (FR-021, FR-023):
 * the tax ID with the company-registry lookup that pre-fills the rest, the registered address and
 * the sales channel — the card's *Create a new payer* and the queue's *Create organization* both.
 */
export interface NewOrganizationValues {
  readonly name: string;
  readonly taxId: string;
  readonly street: string;
  readonly city: string;
  readonly postalCode: string;
  readonly country: string;
  readonly salesChannelId: string;
}

export interface NewOrganizationState {
  readonly fields: NewOrganizationValues;
  readonly channels: OrganizationSalesChannelOptionsResponse['data'];
  /** The sales channels could not be read. The required channel then stays empty, so nothing is sent. */
  readonly channelsFailed: boolean;
  readonly channelsLoading: boolean;
  /** Reads the sales channels again; answers whether they arrived. */
  readonly loadChannels: () => Promise<boolean>;
  readonly lookupNote: string | null;
  readonly set: (key: keyof NewOrganizationValues) => (event: { target: { value: string } }) => void;
  readonly lookup: () => Promise<void>;
  /** Issue #3292 — the tax ID's refusal, shown once a submit was tried; `null` when there is none. */
  readonly taxIdError: string | null;
  /** Checks the tax ID before a submit: `false`, with the refusal shown at the field, when it fails. */
  readonly checkTaxId: () => boolean;
  /**
   * Review of #3335 — whether `error` is the server's `ORGANIZATION_TAX_ID_INVALID`; when it is, the
   * refusal is shown at the field until the tax ID is changed.
   */
  readonly taxIdRefused: (error: unknown) => boolean;
}

/**
 * Issue #3292 — whether the typed tax id is a Polish one whose last digit does not match: the
 * backend's own rule (`taxIdProblem`), read by the registered address's country. An empty field is
 * the required check's to answer.
 */
function taxIdFails(fields: NewOrganizationValues): boolean {
  return fields.taxId.trim() !== '' && taxIdProblem({ taxId: fields.taxId, country: fields.country }) !== null;
}

export function useNewOrganizationFields(initial: Partial<NewOrganizationValues> = {}): NewOrganizationState {
  const t = useTranslation('related_payers');
  const [channels, setChannels] = useState<OrganizationSalesChannelOptionsResponse['data']>([]);
  const [channelsFailed, setChannelsFailed] = useState(false);
  const [channelsLoading, setChannelsLoading] = useState(true);
  const [fields, setFields] = useState<NewOrganizationValues>({
    name: '',
    taxId: '',
    street: '',
    city: '',
    postalCode: '',
    country: 'PL',
    salesChannelId: '',
    ...initial,
  });
  const [lookupNote, setLookupNote] = useState<string | null>(null);
  const [taxIdChecked, setTaxIdChecked] = useState(false);
  const [refusedTaxId, setRefusedTaxId] = useState<string | null>(null);

  /** Only the latest read may draw, and none once the form is gone. */
  const channelsSeq = useRef(0);
  const loadChannels = useCallback(async (): Promise<boolean> => {
    const seq = ++channelsSeq.current;
    setChannelsLoading(true);
    try {
      const res = await apiClient.get<OrganizationSalesChannelOptionsResponse>('/api/v1/admin/organizations/sales-channel-options');
      if (seq !== channelsSeq.current) return false;
      setChannels(res.data);
      setFields((f) => (f.salesChannelId || !res.data[0] ? f : { ...f, salesChannelId: res.data[0].id }));
      setChannelsFailed(false);
      setChannelsLoading(false);
      return true;
    } catch {
      if (seq !== channelsSeq.current) return false;
      setChannelsFailed(true);
      setChannelsLoading(false);
      return false;
    }
  }, []);

  useEffect(() => {
    void loadChannels();
    return () => {
      channelsSeq.current += 1;
    };
  }, [loadChannels]);

  /** The lookup whose answer may still be used; a change of what it asked about retires it. */
  const lookupSeq = useRef(0);
  const set = (key: keyof NewOrganizationValues) => (event: { target: { value: string } }) => {
    if (key === 'taxId' || key === 'country') {
      lookupSeq.current += 1;
      setLookupNote(null);
    }
    setFields((f) => ({ ...f, [key]: event.target.value }));
  };

  const lookup = async () => {
    const seq = ++lookupSeq.current;
    const asked = fields;
    setLookupNote(null);
    try {
      const res = await relatedPayersClient.registryLookup(asked.taxId, asked.country);
      if (seq !== lookupSeq.current) return;
      const company = res.data.company;
      if (res.data.status !== 'found' || !company) {
        setLookupNote(t('panel.create.lookup.notFound'));
        return;
      }
      setFields((f) => {
        // A field the operator typed in while the answer was on its way keeps what they typed.
        const fill = (key: 'name' | 'street' | 'city' | 'postalCode', found: string | null | undefined): string =>
          f[key] === asked[key] ? (found ?? f[key]) : f[key];
        return {
          ...f,
          name: fill('name', company.legalName),
          street: fill('street', company.registeredAddress.street),
          city: fill('city', company.registeredAddress.city),
          postalCode: fill('postalCode', company.registeredAddress.postalCode),
          country: company.registeredAddress.country,
          taxId: res.data.normalizedTaxId ?? f.taxId,
        };
      });
      setLookupNote(t('panel.create.lookup.found'));
    } catch {
      if (seq === lookupSeq.current) setLookupNote(t('panel.create.lookup.unavailable'));
    }
  };

  const checkTaxId = (): boolean => {
    setTaxIdChecked(true);
    return !taxIdFails(fields);
  };
  const taxIdRefused = (error: unknown): boolean => {
    if (!(error instanceof ApiError) || error.envelope.error.code !== ERROR_CODES.ORGANIZATION_TAX_ID_INVALID) return false;
    setRefusedTaxId(fields.taxId);
    return true;
  };
  const taxIdError =
    (taxIdChecked && taxIdFails(fields)) || (refusedTaxId !== null && refusedTaxId === fields.taxId)
      ? t('panel.field.taxIdChecksum')
      : null;

  return { fields, channels, channelsFailed, channelsLoading, loadChannels, lookupNote, set, lookup, taxIdError, checkTaxId, taxIdRefused };
}

/** The Organization the create routes take, from the fields. */
export function newOrganizationBody(fields: NewOrganizationValues): AdminCreateRequestOrganizationRequest['organization'] {
  return {
    name: fields.name,
    taxId: fields.taxId,
    registeredAddress: { street: fields.street, city: fields.city, postalCode: fields.postalCode, country: fields.country },
    salesChannelIds: [fields.salesChannelId],
  };
}

/** The tax ID with its lookup, the name, the registered address and the sales channel. */
export function NewOrganizationFields({ id, state }: { id: string; state: NewOrganizationState }): ReactNode {
  const t = useTranslation('related_payers');
  const { fields, channels, channelsFailed, channelsLoading, loadChannels, lookupNote, set, lookup, taxIdError } = state;
  const channelRef = useRef<HTMLSelectElement>(null);
  const text = (key: keyof NewOrganizationValues, label: string, error: string | null = null) => (
    <div className="grid gap-1">
      <Label htmlFor={`${id}-${key}`}>{t(label)}</Label>
      <Input
        id={`${id}-${key}`}
        value={fields[key]}
        onChange={set(key)}
        required
        {...(error ? { 'aria-invalid': 'true', 'aria-describedby': `${id}-${key}-error` } : {})}
      />
      {error ? (
        <p id={`${id}-${key}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
  return (
    <>
      <div className="flex flex-wrap items-end gap-2">
        {text('taxId', 'panel.field.taxId', taxIdError)}
        <Button type="button" size="sm" variant="outline" onClick={() => void lookup()} disabled={!fields.taxId.trim()}>
          {t('panel.create.lookup')}
        </Button>
      </div>
      {lookupNote ? <p className="text-xs text-muted-foreground">{lookupNote}</p> : null}
      {text('name', 'panel.field.name')}
      {text('street', 'panel.field.street')}
      {text('city', 'panel.field.city')}
      {text('postalCode', 'panel.field.postalCode')}
      {text('country', 'panel.field.country')}
      <div className="grid gap-1">
        <Label htmlFor={`${id}-channel`}>{t('panel.field.salesChannel')}</Label>
        {/* Kept beside the error: it is required, so a form without a channel is never sent. */}
        <Select
          ref={channelRef}
          id={`${id}-channel`}
          value={fields.salesChannelId}
          onChange={set('salesChannelId')}
          required
          {...(channelsFailed ? { 'aria-describedby': `${id}-channel-error` } : {})}
        >
          {channels.map((channel) => (
            <option key={channel.id} value={channel.id}>
              {channel.code}
            </option>
          ))}
        </Select>
        {channelsFailed ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span id={`${id}-channel-error`}>{t('panel.salesChannel.error')}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                // Busy, not disabled: a disabled button would drop the keyboard focus.
                aria-busy={channelsLoading || undefined}
                // The button goes with the error, so the focus moves on to the list that arrived.
                onClick={() => void loadChannels().then((arrived) => arrived && channelRef.current?.focus())}
              >
                {t('panel.actions.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
    </>
  );
}

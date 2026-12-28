import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Loader2, MapPin, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import type { AdminOrganizationAddress, AdminUpdateAddressRequest } from '@endora-commerce/contracts';
import { ApiError, apiClient, mapDeclaredFormError } from '@endora-commerce/admin-kit/lib';
import { CountrySelect, ImmediateBadge, ModalDialog, useConfirmDialog } from '@endora-commerce/admin-kit/components';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  EditorSection,
  EmptyState,
  FormField,
  InlineStatus,
  Input,
  Select,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

type AddressKind = AdminOrganizationAddress['kind'];
const KINDS: readonly AddressKind[] = ['delivery', 'billing'];

/** The text fields of the dialog; the ones a refusal can be said at, with the country. */
const FIELD_KEYS = ['recipientName', 'street', 'city', 'postalCode', 'country', 'phone'] as const;
type FieldKey = (typeof FIELD_KEYS)[number];
type FieldErrors = Partial<Record<FieldKey, string>>;

export interface AddressDraft {
  kind: AddressKind;
  recipientName: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
  phone: string;
  isDefault: boolean;
}

function draftOf(address: AdminOrganizationAddress | null, country: string): AddressDraft {
  return {
    kind: address?.kind ?? 'delivery',
    recipientName: address?.recipientName ?? '',
    street: address?.street ?? '',
    city: address?.city ?? '',
    postalCode: address?.postalCode ?? '',
    country: address?.country ?? country,
    phone: address?.phone ?? '',
    isDefault: address?.isDefault ?? false,
  };
}

/**
 * The fields an edit changes, and only those: a value the operator did not touch is not sent, so
 * a save cannot take back a default another address was given meanwhile.
 */
export function addressChanges(address: AdminOrganizationAddress, draft: AddressDraft): AdminUpdateAddressRequest {
  const changes: AdminUpdateAddressRequest = {};
  for (const key of ['recipientName', 'street', 'city', 'postalCode', 'country'] as const) {
    if (draft[key].trim() !== address[key]) changes[key] = draft[key].trim();
  }
  const phone = draft.phone.trim() === '' ? null : draft.phone.trim();
  if (phone !== (address.phone === '' ? null : address.phone)) changes.phone = phone;
  if (draft.isDefault !== address.isDefault) changes.isDefault = draft.isDefault;
  return changes;
}

const messageOf = (err: unknown, fallback: string): string => (err instanceof ApiError ? err.envelope.error.message : fallback);

/** A refusal's sentences at the fields it names; the dictionary's refusal of a country names `country`. */
function fieldErrorsOf(err: unknown): FieldErrors {
  if (!(err instanceof ApiError)) return {};
  const { code, message, details } = err.envelope.error;
  if (code.startsWith('DICTIONARY_') && Array.isArray(details) && details.some((d: { path?: unknown }) => d.path === 'country')) {
    return { country: message };
  }
  return (mapDeclaredFormError(err, FIELD_KEYS)?.fields ?? {}) as FieldErrors;
}

const oneLine = (a: AdminOrganizationAddress): string => `${a.recipientName}, ${a.street}, ${a.postalCode} ${a.city}`;

export interface OrganizationAddressesSectionProps {
  organizationId: string;
  /** Prefills a new address's country. */
  defaultCountry: string | null;
  /** `customers:manage`: without it the section is read-only. */
  canManage: boolean;
  /** After a write, so what else on the page lists these addresses reads them again. */
  onChanged?: () => void;
  /** Whether a dialog holds typed input, for the page's unsaved-changes guard. */
  onDirtyChange: (dirty: boolean) => void;
}

/**
 * Issue #1294 — the Organization's address book: the one its buyers see on the storefront and
 * choose from at checkout, for a personal Organization too. Every write is immediate and goes
 * through the Commands the buyer's own writes run.
 */
export function OrganizationAddressesSection(props: OrganizationAddressesSectionProps): ReactNode {
  const { organizationId, defaultCountry, canManage, onChanged, onDirtyChange } = props;
  const own = useTranslation('organizations');
  const t = useTranslation('core');
  const base = `/api/v1/admin/organizations/${organizationId}/addresses`;
  const [addresses, setAddresses] = useState<AdminOrganizationAddress[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [promotingId, setPromotingId] = useState<string | null>(null);
  const status = useInlineStatus();
  const { confirm, confirmDialog } = useConfirmDialog();
  const addRef = useRef<HTMLButtonElement>(null);
  const editButtons = useRef(new Map<string, HTMLButtonElement>());

  const load = useCallback(async (): Promise<void> => {
    try {
      const res = await apiClient.get<{ data: AdminOrganizationAddress[] }>(base);
      setAddresses(res.data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [base]);
  useEffect(() => {
    void load();
  }, [load]);

  const changed = async (message: string): Promise<void> => {
    setError(null);
    await load();
    onChanged?.();
    status.show(message);
  };

  const makeDefault = async (address: AdminOrganizationAddress): Promise<void> => {
    setPromotingId(address.id);
    setError(null);
    status.clear();
    try {
      await apiClient.patch(`${base}/${address.id}`, { isDefault: true } satisfies AdminUpdateAddressRequest);
      await changed(own(`addresses.madeDefault.${address.kind}`));
      // The button that asked is gone with the flag it set.
      editButtons.current.get(address.id)?.focus();
    } catch (err) {
      setError(messageOf(err, own('addresses.error.save')));
    } finally {
      setPromotingId(null);
    }
  };

  const remove = async (address: AdminOrganizationAddress): Promise<void> => {
    status.clear();
    const siblings = (addresses ?? []).filter((a) => a.kind === address.kind);
    const index = siblings.findIndex((a) => a.id === address.id);
    const neighbour = siblings[index + 1] ?? siblings[index - 1];
    const removed = await confirm({
      title: own('addresses.remove.title'),
      message: (
        <>
          <span className="block font-medium">{oneLine(address)}</span>
          {address.isDefault ? <span className="mt-2 block">{own(`addresses.remove.default.${address.kind}`)}</span> : null}
          <span className="mt-2 block">{own('addresses.remove.effects')}</span>
        </>
      ),
      confirmLabel: own('addresses.remove.confirm'),
      destructive: true,
      action: () => apiClient.delete(`${base}/${address.id}`),
      describeError: (err) => messageOf(err, own('addresses.error.remove')),
      returnFocusTo: () => (neighbour ? editButtons.current.get(neighbour.id) : undefined) ?? addRef.current,
    });
    if (removed) await changed(own('addresses.removed'));
  };

  const editing = editingId === null ? null : (addresses?.find((a) => a.id === editingId) ?? null);

  return (
    <EditorSection
      title={
        <>
          {own('addresses.title')}
          {canManage ? <ImmediateBadge className="align-middle" /> : null}
        </>
      }
      description={own('addresses.description')}
      action={
        canManage && addresses !== null ? (
          <Button
            ref={addRef}
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 sm:min-h-8"
            onClick={(): void => {
              status.clear();
              setAdding(true);
            }}
          >
            <Plus aria-hidden="true" />
            {own('addresses.add')}
          </Button>
        ) : null
      }
    >
      <InlineStatus {...status.props} />
      {/* Mounted before it has text, so a refusal that arrives is announced. */}
      <p role="alert" className="text-sm text-destructive empty:hidden">
        {error}
      </p>
      {failed ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            {own('addresses.error.load')}
            <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-8" onClick={(): void => void load()}>
              {own('addresses.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {addresses === null ? (
        failed ? null : (
          <p role="status" className="text-sm text-muted-foreground">
            {t('common.state.loading')}
          </p>
        )
      ) : addresses.length === 0 ? (
        <EmptyState icon={<MapPin size={20} />} title={own('addresses.empty.title')} description={own('addresses.empty.description')} />
      ) : (
        <div className="space-y-4">
          {KINDS.map((kind) => {
            const rows = addresses.filter((a) => a.kind === kind);
            return (
              <section key={kind} aria-labelledby={`organization-addresses-${kind}`} className="space-y-2">
                <h3 id={`organization-addresses-${kind}`} className="text-sm font-medium">
                  {own(`addresses.kind.${kind}.plural`)}
                </h3>
                {rows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{own(`addresses.none.${kind}`)}</p>
                ) : (
                  <ul className="divide-y divide-border">
                    {rows.map((a) => (
                      <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                        <div className="min-w-0 space-y-0.5 break-words text-sm">
                          <p className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">{a.recipientName}</span>
                            {a.isDefault ? <Badge variant="outline">{own('addresses.default')}</Badge> : null}
                          </p>
                          <p>{a.street}</p>
                          <p>
                            {a.postalCode} {a.city}, {a.country}
                          </p>
                          {a.phone ? <p className="text-muted-foreground">{a.phone}</p> : null}
                        </div>
                        {canManage ? (
                          <div className="flex flex-wrap items-center gap-3">
                            {a.isDefault ? null : (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="min-h-11 sm:min-h-8"
                                aria-label={own('addresses.row.makeDefault', { address: oneLine(a) })}
                                aria-busy={promotingId === a.id}
                                disabled={promotingId !== null}
                                onClick={(): void => void makeDefault(a)}
                              >
                                {promotingId === a.id ? (
                                  <Loader2 aria-hidden="true" className="motion-safe:animate-spin" />
                                ) : (
                                  <Star aria-hidden="true" />
                                )}
                                {own('addresses.makeDefault')}
                              </Button>
                            )}
                            <Button
                              ref={(node): void => {
                                if (node) editButtons.current.set(a.id, node);
                                else editButtons.current.delete(a.id);
                              }}
                              type="button"
                              variant="outline"
                              size="sm"
                              className="min-h-11 sm:min-h-8"
                              aria-label={own('addresses.row.edit', { address: oneLine(a) })}
                              onClick={(): void => {
                                status.clear();
                                setEditingId(a.id);
                              }}
                            >
                              <Pencil aria-hidden="true" />
                              {t('organizations.detail.edit')}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="min-h-11 text-destructive hover:text-destructive sm:min-h-8"
                              aria-label={own('addresses.row.remove', { address: oneLine(a) })}
                              onClick={(): void => void remove(a)}
                            >
                              <Trash2 aria-hidden="true" />
                              {t('organizations.detail.remove')}
                            </Button>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
      {adding || editing ? (
        <AddressDialog
          base={base}
          address={editing}
          defaultCountry={defaultCountry ?? ''}
          onDirtyChange={onDirtyChange}
          onStale={load}
          onClose={(): void => {
            setAdding(false);
            setEditingId(null);
          }}
          onSaved={async (message): Promise<void> => {
            setAdding(false);
            setEditingId(null);
            await changed(message);
          }}
        />
      ) : null}
      {confirmDialog}
    </EditorSection>
  );
}

interface AddressDialogProps {
  base: string;
  /** The latest read of the address being edited, or `null` for a new one. */
  address: AdminOrganizationAddress | null;
  defaultCountry: string;
  onDirtyChange: (dirty: boolean) => void;
  /** Reads the addresses again after a version conflict. */
  onStale: () => Promise<void>;
  onClose: () => void;
  onSaved: (message: string) => Promise<void>;
}

function AddressDialog(props: AddressDialogProps): ReactNode {
  const { base, address, defaultCountry, onDirtyChange, onStale, onClose, onSaved } = props;
  const own = useTranslation('organizations');
  const t = useTranslation('core');
  const formId = useId();
  const errorId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [initial, setInitial] = useState<AddressDraft>(() => draftOf(address, defaultCountry));
  const [draft, setDraft] = useState<AddressDraft>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set by a version conflict: the next read of the address re-seeds the form.
  const [reseed, setReseed] = useState(false);

  useEffect(() => {
    if (!reseed) return;
    const current = draftOf(address, defaultCountry);
    setInitial(current);
    setDraft(current);
    setReseed(false);
  }, [reseed, address, defaultCountry]);

  const dirty = (Object.keys(draft) as (keyof AddressDraft)[]).some((key) => draft[key] !== initial[key]);
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const change = (patch: Partial<AddressDraft>): void => {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !(key in patch))));
  };
  const refuse = (found: FieldErrors): void => {
    setErrors(found);
    // After the render that marks the fields.
    setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const missing: FieldErrors = {};
    for (const key of ['recipientName', 'street', 'postalCode', 'city', 'country'] as const) {
      if (draft[key].trim() === '') missing[key] = own(`addresses.required.${key}`);
    }
    setError(null);
    if (Object.keys(missing).length > 0) return refuse(missing);
    setErrors({});
    setBusy(true);
    try {
      if (address) {
        const changes = addressChanges(address, draft);
        if (Object.keys(changes).length > 0) {
          await apiClient.patch(`${base}/${address.id}`, { ...changes, expectedUpdatedAt: address.updatedAt } satisfies AdminUpdateAddressRequest);
        }
      } else {
        const { phone, ...fields } = draft;
        await apiClient.post(base, {
          ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value])),
          ...(phone.trim() === '' ? {} : { phone: phone.trim() }),
        });
      }
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && err.envelope.error.code === 'VERSION_CONFLICT') {
        setError(own('addresses.conflict'));
        await onStale();
        setReseed(true);
        return;
      }
      const fields = fieldErrorsOf(err);
      if (Object.keys(fields).length > 0) return refuse(fields);
      setError(messageOf(err, own('addresses.error.save')));
      return;
    }
    setBusy(false);
    await onSaved(own(address ? 'addresses.saved' : 'addresses.added'));
  };

  const text = (key: Exclude<FieldKey, 'country'>, maxLength: number, required = true): ReactNode => (
    <FormField label={own(`addresses.field.${key}`)} error={errors[key]} required={required}>
      <Input
        value={draft[key]}
        maxLength={maxLength}
        autoComplete="off"
        disabled={busy}
        {...(key === 'phone' ? { type: 'tel' } : {})}
        onChange={(e): void => change({ [key]: e.target.value })}
      />
    </FormField>
  );

  return (
    <ModalDialog
      title={own(address ? 'addresses.dialog.edit' : 'addresses.dialog.add')}
      onClose={onClose}
      busy={busy}
      dismissOnScrim={!dirty}
      {...(error ? { 'aria-describedby': errorId } : {})}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t('organizations.detail.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={busy || (address !== null && !dirty)} aria-busy={busy}>
            {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
            {address ? t('organizations.detail.save') : own('addresses.add')}
          </Button>
        </>
      }
    >
      <form ref={formRef} id={formId} noValidate onSubmit={(e): void => void submit(e)} className="space-y-4 text-sm">
        {address ? <p className="text-muted-foreground">{own('addresses.dialog.ordersKeep')}</p> : null}
        {/* An address keeps its kind: an edit names it, a new one chooses it. */}
        {address ? (
          <p className="font-medium">{own(`addresses.kind.${address.kind}`)}</p>
        ) : (
          <FormField label={own('addresses.field.kind')}>
            <Select value={draft.kind} disabled={busy} onChange={(e): void => change({ kind: e.target.value as AddressKind })}>
              {KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {own(`addresses.kind.${kind}`)}
                </option>
              ))}
            </Select>
          </FormField>
        )}
        {text('recipientName', 160)}
        {text('street', 255)}
        <div className="grid gap-4 md:grid-cols-2">
          {text('postalCode', 20)}
          {text('city', 120)}
        </div>
        <FormField label={own('addresses.field.country')} error={errors.country} required>
          {(control) => (
            <CountrySelect
              id={control.id}
              {...(control['aria-describedby'] ? { ariaDescribedBy: control['aria-describedby'] } : {})}
              invalid={control['aria-invalid'] === true}
              value={draft.country || null}
              disabled={busy}
              onChange={(code): void => change({ country: code ?? '' })}
            />
          )}
        </FormField>
        {text('phone', 32, false)}
        {/* The default is moved by choosing another one; it is not switched off here. */}
        {address?.isDefault ? (
          <p className="text-muted-foreground">{own(`addresses.isDefault.${address.kind}`)}</p>
        ) : (
          <label className="flex min-h-11 items-center gap-2 sm:min-h-8">
            <Checkbox checked={draft.isDefault} disabled={busy} onChange={(e): void => change({ isDefault: e.target.checked })} />
            {own(`addresses.setDefault.${draft.kind}`)}
          </label>
        )}
        <p id={errorId} role="alert" className="text-destructive">
          {error}
        </p>
      </form>
    </ModalDialog>
  );
}

import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Loader2, Pencil, Plus, Trash2, Users } from 'lucide-react';
import type { AdminOrganizationMember, EffectiveFieldRule, FieldCondition, OrganizationRoleRef } from '@endora-commerce/contracts';
import {
  ApiError,
  apiClient,
  clientFieldViolations,
  formatDateTime,
  mapDeclaredFormError,
  requiredWhenConditionsOf,
  useAuth,
  useEffectiveFieldRules,
  type ClientFieldRule,
} from '@endora-commerce/admin-kit/lib';
import {
  CustomFieldValuesPanel,
  ImmediateBadge,
  ModalDialog,
  customFieldErrorsOf,
} from '@endora-commerce/admin-kit/components';
import { Badge, Button, EditorSection, EmptyState, FormField, Input, Select } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { JoinRequestsLink } from './JoinRequestsLink.js';
import { RemoveMemberDialog } from './RemoveMemberDialog.js';

/**
 * Issue #1516 (UX audit 2026-11-17, SALES-14) — the Organization screen's members, as one
 * section. It replaces three cards (*Invite member*, *Direct add member*, *Members*) and the
 * bordered edit box drawn inside the last of them:
 *
 * - the members are plain rows divided by a rule (the kit's *Sections* row pattern), each with
 *   its role as a badge — no select that commits on change (DS-18, WCAG 3.2.2);
 * - one **Add member** opens a dialog whose first choice is *Send an invitation* or *Create the
 *   account now*; only the second asks for the names, a temporary password and the `customer`
 *   custom fields (feature 175), so the common path shows two fields (Hick);
 * - **Edit** opens a dialog holding the profile and the role, written on its one Save;
 * - **Remove** is asked first (`RemoveMemberDialog`), and a refusal stays in that dialog.
 *
 * Every write is one of feature 170's member endpoints, unchanged, and stays immediate — the
 * section is badged so, as it was (feature 180). Errors are said inside the dialog that caused
 * them, next to the control, rather than at the top of the page (Proximity); the page is told
 * only of a success, through `onChanged`.
 */
export interface OrganizationMembersSectionProps {
  organizationId: string;
  organizationName: string;
  isPersonal: boolean;
  members: readonly AdminOrganizationMember[];
  /** The roles a member may be given: the Organization's, or — without the role list — the held ones. */
  roleOptions: readonly OrganizationRoleRef[];
  /** `customers:manage` — every member write. Without it the list is read-only. */
  canManage: boolean;
  /** `custom_fields:read` — the create way asks for the `customer` custom fields. */
  canReadCustomFields: boolean;
  /** After a write succeeded: says `message` on the page and re-reads the Organization. */
  onChanged: (message: string) => Promise<void>;
  /** Re-reads the Organization without a message — after a refused or partial write. */
  onStale: () => Promise<void>;
  /** Whether an open dialog holds typed input, for the page's leave prompt. */
  onDirtyChange: (dirty: boolean) => void;
}

/** The two ways of adding a member. */
export type AddMemberWay = 'invite' | 'create';

export interface AddMemberDraft {
  way: AddMemberWay;
  email: string;
  firstName: string;
  lastName: string;
  password: string;
}

/** The field an add-member draft is refused at, mapped to its message key in this module's bundle. */
export type AddMemberErrors = Partial<Record<'email' | 'firstName' | 'lastName' | 'password', string>>;

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The server's floor for a temporary password (`adminDirectMemberToRoleRequestSchema`). */
export const MIN_TEMPORARY_PASSWORD = 12;

/**
 * What the add form refuses before sending, as message keys. Checked on submit only, never on
 * the first keystroke (Postel); the e-mail is judged trimmed, as it is sent. The names and the
 * password are asked for only on the create way, so only it checks them.
 */
export function addMemberErrors(draft: AddMemberDraft): AddMemberErrors {
  const errors: AddMemberErrors = {};
  const email = draft.email.trim();
  if (email === '') errors.email = 'members.error.emailRequired';
  else if (!EMAIL_SHAPE.test(email)) errors.email = 'members.error.emailInvalid';
  if (draft.way === 'create') {
    if (draft.firstName.trim() === '') errors.firstName = 'members.error.firstNameRequired';
    if (draft.lastName.trim() === '') errors.lastName = 'members.error.lastNameRequired';
    if (draft.password.length < MIN_TEMPORARY_PASSWORD) errors.password = 'members.error.passwordShort';
  }
  return errors;
}

export interface MemberEditDraft {
  email: string;
  firstName: string;
  lastName: string;
  roleId: string;
}

export function memberEditDraftOf(member: AdminOrganizationMember): MemberEditDraft {
  return { email: member.email, firstName: member.firstName, lastName: member.lastName, roleId: member.organizationRole.id };
}

/**
 * The writes an edit needs: the profile `PATCH` (all three fields, as the screen has always
 * sent them) when any of them changed, and the role `PATCH` when the role did. `null` for
 * a write that is not needed.
 */
export function memberEditWrites(
  member: AdminOrganizationMember,
  draft: MemberEditDraft,
): { profile: { firstName: string; lastName: string; email: string } | null; roleId: string | null } {
  const profile = { firstName: draft.firstName.trim(), lastName: draft.lastName.trim(), email: draft.email.trim() };
  const profileChanged =
    profile.firstName !== member.firstName || profile.lastName !== member.lastName || profile.email !== member.email;
  return {
    profile: profileChanged ? profile : null,
    roleId: draft.roleId !== member.organizationRole.id ? draft.roleId : null,
  };
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.envelope.error.message : fallback;
}

/** The `customer_account` profile fields the dialogs edit, plus the create way's password. */
type MemberFieldKey = 'email' | 'firstName' | 'lastName' | 'password';

/**
 * A server refusal's sentence per field, already in words — not a message key. Since issue
 * #2115 it also carries the client check's field-rule sentences, which say the same refusal
 * before the round trip.
 */
export type MemberServerErrors = Partial<Record<MemberFieldKey, string>>;

/**
 * Issue #2105 — a refusal that names a field is said at that field
 * (`specs/193-admin-form-extensions/` `contracts/field-rules.md` §6): `403 FIELD_WRITE_FORBIDDEN`
 * and `422 FIELD_RULE_VIOLATION` name a profile key, a request validation failure names a body
 * path. The kit's own mapping decides which detail lands where; a detail naming no field of the
 * dialog stays with the envelope's sentence, which the dialog keeps showing.
 */
export function memberServerErrorsOf(err: unknown, keys: readonly MemberFieldKey[]): MemberServerErrors {
  return (mapDeclaredFormError(err, keys)?.fields ?? {}) as MemberServerErrors;
}

/** `errors` without `key`, the same object when it holds none. */
function withoutError(errors: MemberServerErrors, key: MemberFieldKey): MemberServerErrors {
  if (errors[key] === undefined) return errors;
  const { [key]: _dropped, ...rest } = errors;
  return rest;
}

/** The `customer_account` keys the dialogs edit: the only ones their client check holds. */
const PROFILE_KEYS = ['email', 'firstName', 'lastName'] as const;
type ProfileKey = (typeof PROFILE_KEYS)[number];

function conditionLeaves(condition: FieldCondition): string[] {
  if ('all' in condition) return condition.all.flatMap(conditionLeaves);
  if ('any' in condition) return condition.any.flatMap(conditionLeaves);
  if ('not' in condition) return conditionLeaves(condition.not);
  return [condition.field];
}

/**
 * Issue #2115 (D-300.90) — the served `customer_account` rules on the keys the dialogs hold.
 * Each served `requiredWhen` contribution is judged on its own (issue #2129, D-300.94): one that
 * reads any other key is dropped, since the dialog cannot see that value and the condition is the
 * server's to judge; the others stay.
 */
export function memberFieldRules(rules: readonly EffectiveFieldRule[] | undefined): ClientFieldRule[] {
  const keys: readonly string[] = PROFILE_KEYS;
  return (rules ?? [])
    .filter((rule) => keys.includes(rule.key))
    .map((rule) => {
      const { requiredWhen: _combined, requiredWhenConditions: _served, ...rest } = rule;
      const held = requiredWhenConditionsOf(rule).filter((condition) => conditionLeaves(condition).every((leaf) => keys.includes(leaf)));
      return held.length === 0 ? rest : { ...rest, requiredWhenConditions: held };
    });
}

/**
 * Issue #2115 (`specs/193-admin-form-extensions/` D-300.90, `contracts/field-rules.md` §6) — the
 * server-enforced rules on the profile keys, for dialogs that are not a declared form. A key is
 * read-only when its effective `writePermission` is one the session lacks, as a declared form
 * decides it. `violations` is the declared form's client check over the dialogs' keys, in the
 * same `fieldRules.<code>` sentences the server's details use. With no rule served — the owner
 * off, or no rule on the set — nothing is read-only and nothing is checked: the server still
 * enforces every rule.
 */
function useMemberFieldRules(): {
  readOnly: (key: ProfileKey) => boolean;
  violations: (
    mode: 'create' | 'edit',
    values: Readonly<Record<ProfileKey, string>>,
    initialValues?: Readonly<Record<ProfileKey, string>>,
  ) => MemberServerErrors;
  /** What a create's read-only required field says: the server's refusal, before it is asked. */
  forbidden: string;
} {
  const { rules: served } = useEffectiveFieldRules('customer_account');
  const { hasPermission } = useAuth();
  const { t } = useTranslationContext();
  const rules = useMemo(() => memberFieldRules(served), [served]);
  const readOnly = (key: ProfileKey): boolean => {
    const permission = rules.find((rule) => rule.key === key)?.writePermission;
    return permission !== undefined && !hasPermission(permission);
  };
  const violations = (
    mode: 'create' | 'edit',
    values: Readonly<Record<ProfileKey, string>>,
    initialValues?: Readonly<Record<ProfileKey, string>>,
  ): MemberServerErrors => {
    const sentences: MemberServerErrors = {};
    if (rules.length === 0) return sentences;
    const found = clientFieldViolations({
      mode,
      fieldSet: { fields: [] },
      fields: rules,
      keys: PROFILE_KEYS,
      values,
      ...(initialValues === undefined ? {} : { initialValues }),
    });
    for (const violation of found) {
      const key = violation.path as ProfileKey;
      if (sentences[key] !== undefined) continue;
      const params =
        violation.params?.limit !== undefined
          ? { limit: violation.params.limit }
          : violation.params?.format !== undefined
            ? { format: violation.params.format }
            : undefined;
      sentences[key] =
        violation.messageKey !== undefined && violation.messageModule !== undefined
          ? t(violation.messageModule, violation.messageKey, params)
          : t('_lifecycle', `fieldRules.${violation.code}`, params);
    }
    return sentences;
  };
  return { readOnly, violations, forbidden: t('_lifecycle', 'errors.FIELD_WRITE_FORBIDDEN') };
}

const profileOf = (source: { email: string; firstName: string; lastName: string }): Record<ProfileKey, string> => ({
  email: source.email.trim(),
  firstName: source.firstName.trim(),
  lastName: source.lastName.trim(),
});

export function OrganizationMembersSection(props: OrganizationMembersSectionProps): ReactNode {
  const { language } = useTranslationContext();
  const { organizationId, organizationName, isPersonal, members, canManage, onChanged } = props;
  const t = useTranslation('core');
  const own = useTranslation('organizations');
  const [removing, setRemoving] = useState<AdminOrganizationMember | null>(null);
  // Read as the dialog closes: `null`, the button that opened it.
  const finalFocus = useRef<HTMLElement | null>(null);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const lastAdminHintId = useId();

  // A personal Organization is single-member: the API refuses both ways of adding one.
  const canAdd = canManage && !isPersonal;
  // Last-administrator protection keys off the role's kind, never its name.
  const adminCount = members.filter((m) => m.organizationRole.kind === 'administrator').length;
  const isLastAdmin = (m: AdminOrganizationMember): boolean => m.organizationRole.kind === 'administrator' && adminCount <= 1;
  // The latest read of the member being edited; gone when it was removed meanwhile.
  const editing = editingId === null ? null : (members.find((m) => m.id === editingId) ?? null);

  // Where focus goes once a member is removed and its row — holding the Remove that asked —
  // is gone: the next row's Edit, else the previous row's, else the section's Add member,
  // which moves into the empty state once the list re-reads empty (WCAG 2.4.3).
  const editButtons = useRef(new Map<string, HTMLButtonElement>());
  const addRef = useRef<HTMLButtonElement>(null);
  const focusAddOnceEmpty = useRef(false);
  useEffect(() => {
    if (members.length > 0 || !focusAddOnceEmpty.current) return;
    focusAddOnceEmpty.current = false;
    addRef.current?.focus();
  }, [members.length]);
  const neighbourOf = (m: AdminOrganizationMember): HTMLElement | null => {
    const index = members.findIndex((candidate) => candidate.id === m.id);
    const neighbour = members[index + 1] ?? members[index - 1];
    if (neighbour) return editButtons.current.get(neighbour.id) ?? null;
    focusAddOnceEmpty.current = true;
    return addRef.current;
  };

  const onRemoved = async (): Promise<void> => {
    if (removing) finalFocus.current = neighbourOf(removing);
    setRemoving(null);
    await onChanged(t('organizations.detail.info.memberRemoved'));
  };

  const addButton = canAdd ? (
    <Button
      ref={addRef}
      type="button"
      variant="outline"
      size="sm"
      className="min-h-11 sm:min-h-8"
      onClick={(): void => setAdding(true)}
    >
      <Plus aria-hidden="true" />
      {own('members.add')}
    </Button>
  ) : null;

  return (
    // Issue #1515 — a section of the Members & roles tab's card, not a card of its own.
    <EditorSection
      title={
        <>
          {t('organizations.detail.membersCard')}
          <ImmediateBadge className="align-middle" />
        </>
      }
      description={isPersonal ? own('members.personal') : undefined}
      // The empty state carries the one Add of an empty list; the header carries it otherwise.
      // `specs/191-membership-join-requests/` — beside it, the pending join requests' link.
      action={
        <div className="flex flex-wrap items-center gap-3">
          <JoinRequestsLink organizationId={organizationId} />
          {members.length > 0 ? addButton : null}
        </div>
      }
    >
      {members.length === 0 ? (
        <EmptyState
          icon={<Users size={20} />}
          title={own('members.empty.title')}
          description={canAdd ? own('members.empty.description') : undefined}
          action={addButton ?? undefined}
        />
      ) : (
        <ul className="divide-y divide-border">
          {members.map((m) => {
            const lastAdmin = isLastAdmin(m);
            // On a personal Organization the section's description already says why: it has
            // one member, so there is no other one to make an administrator.
            const lastAdminHint = canManage && lastAdmin && !isPersonal ? `${lastAdminHintId}-${m.id}` : undefined;
            return (
              <li key={m.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">
                      {m.firstName} {m.lastName}
                    </span>
                    <Badge variant="outline">{m.organizationRole.name}</Badge>
                  </p>
                  <p className="break-all text-sm">{m.email}</p>
                  <p className="text-xs text-muted-foreground">
                    {m.emailVerifiedAt
                      ? own('members.meta.verified', { date: formatDateTime(m.emailVerifiedAt, language) })
                      : own('members.meta.unverified')}
                    {' · '}
                    {m.lastLoginAt
                      ? own('members.meta.lastLogin', { date: formatDateTime(m.lastLoginAt, language) })
                      : own('members.meta.neverLoggedIn')}
                    {m.twoFactorEnabled ? <>{' · '}{own('members.meta.twoFactor')}</> : null}
                  </p>
                  {lastAdminHint ? (
                    <p id={lastAdminHint} className="text-xs text-muted-foreground">
                      {own('members.lastAdministrator')}
                    </p>
                  ) : null}
                </div>
                {canManage ? (
                  // Edit first, Remove last and apart from it: the frequent action is not the
                  // destructive one's neighbour by accident (Fitts), and Remove is asked anyway.
                  <div className="flex shrink-0 items-center gap-3">
                    <Button
                      ref={(node): void => {
                        if (node) editButtons.current.set(m.id, node);
                        else editButtons.current.delete(m.id);
                      }}
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-11 sm:min-h-8"
                      aria-label={own('members.row.edit', { email: m.email })}
                      onClick={(): void => setEditingId(m.id)}
                    >
                      <Pencil aria-hidden="true" />
                      {t('organizations.detail.edit')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="min-h-11 text-destructive hover:text-destructive sm:min-h-8"
                      aria-label={own('members.row.remove', { email: m.email })}
                      aria-describedby={lastAdminHint}
                      disabled={lastAdmin}
                      onClick={(): void => {
                        focusAddOnceEmpty.current = false;
                        finalFocus.current = null;
                        setRemoving(m);
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                      {t('organizations.detail.remove')}
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {adding ? (
        <AddMemberDialog
          {...props}
          onClose={(): void => setAdding(false)}
          onAdded={async (message): Promise<void> => {
            setAdding(false);
            await onChanged(message);
          }}
        />
      ) : null}
      {editing ? (
        <EditMemberDialog
          {...props}
          member={editing}
          lastAdmin={isLastAdmin(editing)}
          onClose={(): void => setEditingId(null)}
          onSaved={async (message): Promise<void> => {
            setEditingId(null);
            await onChanged(message);
          }}
        />
      ) : null}
      {removing ? (
        <RemoveMemberDialog
          organizationId={organizationId}
          organizationName={organizationName}
          member={removing}
          onCancel={(): void => setRemoving(null)}
          onRemoved={(): void => void onRemoved()}
          finalFocusRef={finalFocus}
        />
      ) : null}
    </EditorSection>
  );
}

/** Reports `dirty` to the page while the dialog is open, and `false` once it closes. */
function useReportDirty(dirty: boolean, onDirtyChange: (dirty: boolean) => void): void {
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
}

/** Feature 175 — a new member's custom fields start empty. */
const EMPTY_MEMBER_VALUES: Record<string, unknown> = {};

interface AddMemberDialogProps extends OrganizationMembersSectionProps {
  onClose: () => void;
  onAdded: (message: string) => Promise<void>;
}

function AddMemberDialog(props: AddMemberDialogProps): ReactNode {
  const { organizationId, roleOptions, canReadCustomFields, onClose, onAdded, onDirtyChange } = props;
  const t = useTranslation('core');
  const own = useTranslation('organizations');
  const formId = useId();
  const errorId = useId();
  const [draft, setDraft] = useState<AddMemberDraft>({ way: 'invite', email: '', firstName: '', lastName: '', password: '' });
  // `null` = the form's default (Member) has not been changed.
  const [roleId, setRoleId] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [valueErrors, setValueErrors] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<AddMemberErrors>({});
  const [serverErrors, setServerErrors] = useState<MemberServerErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The form defaults to Member. Without the role list its id may be unknown; the default is
  // then `''`, sent as no `roleId`, which the server resolves to the Organization's Member role.
  const formRoleOptions = useMemo((): { value: string; label: string }[] => {
    const options = roleOptions.map((r) => ({ value: r.id, label: r.name }));
    if (roleOptions.some((r) => r.kind === 'member')) return options;
    return [{ value: '', label: own('organizationRoles.member.name') }, ...options];
  }, [roleOptions, own]);
  const roleValue = roleId ?? roleOptions.find((r) => r.kind === 'member')?.id ?? '';

  const dirty = draft.email !== '' || draft.firstName !== '' || draft.lastName !== '' || draft.password !== '';
  useReportDirty(dirty, onDirtyChange);

  const change = (patch: Partial<AddMemberDraft>): void => {
    setDraft((current) => ({ ...current, ...patch }));
    setServerErrors((current) =>
      (Object.keys(patch) as (keyof AddMemberDraft)[]).reduce(
        (next, key) => (key === 'way' ? next : withoutError(next, key)),
        current,
      ),
    );
  };
  const creating = draft.way === 'create';
  // Issue #2115 — only the create way writes the account; an invitation writes none, so the
  // `customer_account` rules bind the create way alone.
  const memberRules = useMemberFieldRules();
  const readOnly = (key: ProfileKey): boolean => creating && memberRules.readOnly(key);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const found = addMemberErrors(draft);
    // Field-rule sentences, already in words, said where the server's would be.
    let ruled: MemberServerErrors = {};
    if (creating) {
      ruled = memberRules.violations('create', profileOf(draft));
      // A create counts every field it writes as changed (field-rules.md §5 step 5), so a
      // required field the operator may not write refuses the whole create: say it there.
      for (const key of PROFILE_KEYS) {
        if (!memberRules.readOnly(key)) continue;
        delete found[key];
        ruled[key] = memberRules.forbidden;
      }
    }
    setErrors(found);
    setServerErrors(ruled);
    setError(null);
    if (Object.keys(found).length > 0 || Object.keys(ruled).length > 0) return;
    setBusy(true);
    setValueErrors({});
    setServerErrors({});
    const role = roleValue ? { roleId: roleValue } : {};
    try {
      if (creating) {
        await apiClient.post(`/api/v1/admin/organizations/${organizationId}/members`, {
          email: draft.email.trim(),
          firstName: draft.firstName.trim(),
          lastName: draft.lastName.trim(),
          password: draft.password,
          ...role,
          ...(Object.keys(values).length > 0 ? { customFieldValues: values } : {}),
        });
      } else {
        await apiClient.post(`/api/v1/admin/organizations/${organizationId}/members/invite`, {
          email: draft.email.trim(),
          ...role,
        });
      }
    } catch (err) {
      setBusy(false);
      setValueErrors(customFieldErrorsOf(err) ?? {});
      setServerErrors(memberServerErrorsOf(err, creating ? ['email', 'firstName', 'lastName', 'password'] : ['email']));
      setError(messageOf(err, t(creating ? 'organizations.detail.error.create' : 'organizations.detail.error.invite')));
      return;
    }
    setBusy(false);
    await onAdded(t(creating ? 'organizations.detail.info.memberCreated' : 'organizations.detail.info.invited'));
  };

  const fieldError = (key: keyof AddMemberErrors): string | undefined => (errors[key] ? own(errors[key]) : serverErrors[key]);

  return (
    <ModalDialog
      title={own('members.add')}
      onClose={onClose}
      busy={busy}
      dismissOnScrim={!dirty}
      widthClassName={creating ? 'max-w-2xl' : 'max-w-lg'}
      {...(error ? { 'aria-describedby': errorId } : {})}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t('organizations.detail.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={busy} aria-busy={busy}>
            {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
            {t(creating ? 'organizations.detail.createMember' : 'organizations.detail.sendInvite')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={(e): void => void submit(e)} className="space-y-4 text-sm">
        <fieldset>
          <legend className="mb-2 font-medium">{own('members.add.way')}</legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {(['invite', 'create'] as const).map((way) => (
              <label
                key={way}
                className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-transparent px-3 py-2 hover:bg-accent has-[:checked]:border-input has-[:checked]:bg-accent"
              >
                <input
                  type="radio"
                  name={`${formId}-way`}
                  value={way}
                  // Named by the option's title alone; its consequence is the description.
                  aria-labelledby={`${formId}-${way}-title`}
                  aria-describedby={`${formId}-${way}-hint`}
                  checked={draft.way === way}
                  disabled={busy}
                  onChange={(): void => {
                    change({ way });
                    setErrors({});
                    // A field's refusal belongs to the way that drew it (issue #2116 review): the
                    // names and the password are the create way's, and the rule sentences on the
                    // e-mail bind the create way alone (#2115). Each way is judged afresh.
                    setServerErrors({});
                  }}
                  className="mt-0.5 size-4 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                />
                <span>
                  <span id={`${formId}-${way}-title`} className="block font-medium">
                    {own(way === 'invite' ? 'members.add.invite' : 'members.add.create')}
                  </span>
                  <span id={`${formId}-${way}-hint`} className="block text-xs text-muted-foreground">
                    {own(way === 'invite' ? 'members.add.inviteHint' : 'members.add.createHint')}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="grid gap-4 md:grid-cols-2">
          <FormField label={t('organizations.detail.email')} error={fieldError('email')} required>
            <Input
              type="email"
              value={draft.email}
              placeholder={t('organizations.detail.emailPlaceholder')}
              autoComplete="off"
              disabled={busy}
              readOnly={readOnly('email')}
              onChange={readOnly('email') ? undefined : (e): void => change({ email: e.target.value })}
            />
          </FormField>
          <FormField label={t('organizations.detail.role')}>
            <Select value={roleValue} disabled={busy} onChange={(e): void => setRoleId(e.target.value)}>
              {formRoleOptions.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </Select>
          </FormField>
          {creating ? (
            <>
              <FormField label={t('organizations.detail.firstName')} error={fieldError('firstName')} required>
                <Input
                  value={draft.firstName}
                  disabled={busy}
                  readOnly={readOnly('firstName')}
                  onChange={readOnly('firstName') ? undefined : (e): void => change({ firstName: e.target.value })}
                />
              </FormField>
              <FormField label={t('organizations.detail.lastName')} error={fieldError('lastName')} required>
                <Input
                  value={draft.lastName}
                  disabled={busy}
                  readOnly={readOnly('lastName')}
                  onChange={readOnly('lastName') ? undefined : (e): void => change({ lastName: e.target.value })}
                />
              </FormField>
              <div className="md:col-span-2">
                <FormField label={t('organizations.detail.tempPassword')} error={fieldError('password')} required>
                  <Input
                    type="password"
                    value={draft.password}
                    autoComplete="new-password"
                    disabled={busy}
                    onChange={(e): void => change({ password: e.target.value })}
                  />
                </FormField>
              </div>
            </>
          ) : null}
        </div>

        {/* Feature 175 — the `customer` custom fields of the account being created. */}
        {creating && canReadCustomFields ? (
          <CustomFieldValuesPanel
            titleAs="h3"
            entityType="customer"
            values={EMPTY_MEMBER_VALUES}
            onChange={setValues}
            fieldErrors={valueErrors}
          />
        ) : null}

        {/* Mounted before it has text, so a refusal that arrives is announced. */}
        <p id={errorId} role="alert" className="text-destructive">
          {error}
        </p>
      </form>
    </ModalDialog>
  );
}

interface EditMemberDialogProps extends OrganizationMembersSectionProps {
  /** The latest read of the member. */
  member: AdminOrganizationMember;
  /** The Organization's only administrator keeps the role. */
  lastAdmin: boolean;
  onClose: () => void;
  onSaved: (message: string) => Promise<void>;
}

function EditMemberDialog(props: EditMemberDialogProps): ReactNode {
  const { organizationId, member, lastAdmin, roleOptions, onClose, onSaved, onStale, onDirtyChange } = props;
  const t = useTranslation('core');
  const own = useTranslation('organizations');
  const formId = useId();
  const errorId = useId();
  const [draft, setDraft] = useState<MemberEditDraft>(() => memberEditDraftOf(member));
  const [serverErrors, setServerErrors] = useState<MemberServerErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set by a version conflict: the next read of the member re-seeds the form.
  const [reseed, setReseed] = useState(false);

  useEffect(() => {
    if (!reseed) return;
    setDraft(memberEditDraftOf(member));
    setReseed(false);
  }, [reseed, member]);

  const writes = memberEditWrites(member, draft);
  const dirty = writes.profile !== null || writes.roleId !== null;
  useReportDirty(dirty, onDirtyChange);

  // The member's own role is always among the options, whatever list the page has.
  const options = roleOptions.some((r) => r.id === member.organizationRole.id) ? roleOptions : [member.organizationRole, ...roleOptions];
  const change = (patch: Partial<MemberEditDraft>): void => {
    setDraft((current) => ({ ...current, ...patch }));
    setServerErrors((current) =>
      (Object.keys(patch) as (keyof MemberEditDraft)[]).reduce(
        (next, key) => (key === 'roleId' ? next : withoutError(next, key)),
        current,
      ),
    );
  };

  // Issue #2115 — a profile key the operator may not write is shown, not offered.
  const memberRules = useMemberFieldRules();

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!dirty) return;
    // Held as the server holds an edit: a key the operator changed, or whose condition reads one.
    const ruled = memberRules.violations('edit', profileOf(draft), {
      email: member.email,
      firstName: member.firstName,
      lastName: member.lastName,
    });
    if (Object.keys(ruled).length > 0) {
      setServerErrors(ruled);
      setError(null);
      return;
    }
    setBusy(true);
    setError(null);
    setServerErrors({});
    let version: string | undefined = member.updatedAt;
    let profileSaved = false;
    try {
      if (writes.profile !== null) {
        const res = await apiClient.patch<{ data: AdminOrganizationMember }>(
          `/api/v1/admin/organizations/${organizationId}/members/${member.id}`,
          { ...writes.profile, expectedUpdatedAt: member.updatedAt },
        );
        profileSaved = true;
        // The role write is gated by the version the profile write answered.
        version = res.data?.updatedAt ?? version;
      }
      if (writes.roleId !== null) {
        await apiClient.patch(`/api/v1/admin/organizations/${organizationId}/members/${member.id}/role`, {
          roleId: writes.roleId,
          ...(version ? { expectedUpdatedAt: version } : {}),
        });
      }
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && err.envelope.error.code === 'VERSION_CONFLICT') {
        setError(own('members.edit.conflict'));
        await onStale();
        setReseed(true);
        return;
      }
      const profileRefused = writes.profile !== null && !profileSaved;
      const fallback = profileRefused ? 'organizations.detail.error.save' : 'organizations.detail.error.roleUpdate';
      if (profileRefused) setServerErrors(memberServerErrorsOf(err, ['email', 'firstName', 'lastName']));
      setError(messageOf(err, t(fallback)));
      // A profile that was saved before the role write failed is shown as saved.
      if (profileSaved) await onStale();
      return;
    }
    setBusy(false);
    await onSaved(t(writes.roleId !== null ? 'organizations.detail.info.memberUpdated' : 'organizations.detail.info.profileSaved'));
  };

  return (
    <ModalDialog
      title={t('organizations.detail.editMember')}
      onClose={onClose}
      busy={busy}
      dismissOnScrim={!dirty}
      {...(error ? { 'aria-describedby': errorId } : {})}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t('organizations.detail.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={busy || !dirty} aria-busy={busy}>
            {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
            {t('organizations.detail.save')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={(e): void => void submit(e)} className="space-y-4 text-sm">
        <FormField label={t('organizations.detail.email')} hint={t('organizations.detail.changeEmailHint')} error={serverErrors.email}>
          <Input
            type="email"
            value={draft.email}
            autoComplete="off"
            disabled={busy}
            readOnly={memberRules.readOnly('email')}
            onChange={memberRules.readOnly('email') ? undefined : (e): void => change({ email: e.target.value })}
          />
        </FormField>
        <div className="grid gap-4 md:grid-cols-2">
          <FormField label={t('organizations.detail.firstName')} error={serverErrors.firstName}>
            <Input
              value={draft.firstName}
              disabled={busy}
              readOnly={memberRules.readOnly('firstName')}
              onChange={memberRules.readOnly('firstName') ? undefined : (e): void => change({ firstName: e.target.value })}
            />
          </FormField>
          <FormField label={t('organizations.detail.lastName')} error={serverErrors.lastName}>
            <Input
              value={draft.lastName}
              disabled={busy}
              readOnly={memberRules.readOnly('lastName')}
              onChange={memberRules.readOnly('lastName') ? undefined : (e): void => change({ lastName: e.target.value })}
            />
          </FormField>
        </div>
        <FormField label={t('organizations.detail.role')} hint={lastAdmin ? own('members.lastAdministrator') : undefined}>
          <Select
            value={draft.roleId}
            // The last administrator's demotion is refused by the API; it is not offered.
            disabled={busy || lastAdmin}
            onChange={(e): void => change({ roleId: e.target.value })}
          >
            {options.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </FormField>
        {/* Mounted before it has text, so a refusal that arrives is announced. */}
        <p id={errorId} role="alert" className="text-destructive">
          {error}
        </p>
      </form>
    </ModalDialog>
  );
}

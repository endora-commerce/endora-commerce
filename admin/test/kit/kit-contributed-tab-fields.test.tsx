import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMemo, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defineAdminForm,
  defineFieldSet,
  type AdminFieldContribution,
  type EffectiveFormsResponse,
  type FieldSlotProps,
} from '@endora-commerce/contracts';
import { recordTabComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import {
  ApiError,
  EffectiveFormsProvider,
  SaveSessionProvider,
  refusedFieldPath,
  useSaveSession,
} from '@endora-commerce/admin-kit/lib';
import {
  ContributedTabFields,
  DeclaredFormProvider,
  DeclaredFormSection,
  useDeclaredForm,
  type DeclaredFormController,
  type UseDeclaredFormBaseOptions,
} from '@endora-commerce/admin-kit/components';
import { useRecordTabZone } from '@endora-commerce/admin-kit/zones';
import { Input } from '@endora-commerce/admin-kit/ui';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';

/**
 * `specs/197-universal-record-tabs/` WP-14, T100 — slot fields anchored to a
 * contributed record tab (US8, FR-050 – FR-052;
 * `contracts/record-tab-participation.md` P4).
 *
 * `ContributedTabFields`, rendered inside a contributed panel, reads the host's
 * `DeclaredFormProvider` and the panel's contribution context, and renders the
 * contributing module's slots anchored to that tab in layout order. Every rule
 * of 193 holds unchanged: the served `slotPermissions` decide read-only, the
 * served `extensions` key decides whether a slot renders, the values ride in
 * the host's one request, and an inline host edits each one inline.
 * `useDeclaredForm(…).tabOfKey` names the tab a refused key lives on.
 *
 * The cases drive `organization.detail.tabs`, whose host declaration lists
 * `organization.edit` in `slotForms`, through the real providers.
 */

const ORGANIZATION = '00000000-0000-4000-8000-00000000c001';
const TAB = 'acme_credit.insurance';

const FIELD_SET = defineFieldSet({
  id: 'organization',
  ownerModuleId: 'organizations',
  fields: [{ key: 'name', type: 'string', required: true, accepts: ['label'] }],
});

const EDIT = defineAdminForm({ id: 'organization.edit', fieldSet: 'organization', mode: 'edit', sections: [{ key: 'identity', keys: ['name'] }] });
/** A form the zone's host does not list in `slotForms`. */
const VIEW = defineAdminForm({ id: 'organization.view', fieldSet: 'organization', mode: 'edit', sections: [{ key: 'identity', keys: ['name'] }] });

function SlotInput(props: FieldSlotProps<string>): ReactNode {
  return (
    <Input
      {...props.control}
      value={props.value ?? ''}
      readOnly={props.readOnly}
      onChange={(event): void => props.onChange(event.target.value)}
    />
  );
}

const slot = (key: string, anchor: AdminFieldContribution['anchor'], extra: Partial<AdminFieldContribution> = {}): AdminFieldContribution => ({
  fieldSet: 'organization',
  forms: [EDIT.id, VIEW.id],
  key,
  type: 'string',
  anchor,
  weight: 0,
  labelKey: `slot.${key}`,
  component: () => Promise.resolve({ default: SlotInput }),
  ...extra,
});

/** The contributed panel: its own content, and the module's slot fields where it puts them. */
function CreditPanel(): ReactNode {
  return (
    <section aria-label="credit">
      <p>credit panel</p>
      <ContributedTabFields />
    </section>
  );
}

function registry(): readonly { moduleId: string; contributions: AdminContributions }[] {
  return [
    {
      moduleId: 'acme_credit',
      contributions: {
        zones: [
          recordTabComponent('organization.detail.tabs', () => Promise.resolve({ default: CreditPanel }), {
            tab: { id: TAB, labelKey: 'tab.insurance' },
            weight: 0,
          }),
        ],
        fields: [
          slot('limit', { tab: TAB, position: 'end' }),
          slot('insurer', { tab: TAB, position: 'start' }, { weight: 10 }),
          slot('policy', { tab: TAB, position: 'start' }),
          // A slot of the module in a section of the host's form: not the tab's.
          slot('rating', { section: 'identity', position: 'end' }),
        ],
      },
    },
    // Another module naming the same tab: never rendered by acme_credit's panel.
    { moduleId: 'beta', contributions: { fields: [slot('intruder', { tab: TAB, position: 'start' })] } },
  ];
}

const BUNDLE = {
  acme_credit: {
    'tab.insurance': 'Credit insurance',
    'slot.limit': 'Insured limit',
    'slot.insurer': 'Insurer',
    'slot.policy': 'Policy number',
    'slot.rating': 'Rating',
  },
  beta: { 'slot.intruder': 'Intruder' },
  core: JSON.parse(readFileSync(resolve(process.cwd(), '../packages/modules/_i18n/i18n/en.json'), 'utf8')) as Record<string, string>,
};

const STORED = { acme_credit: { policy: 'P-0', insurer: 'KUKE', limit: null, rating: 'A' }, beta: { intruder: 'x' } };

function effective(slotPermissions: NonNullable<EffectiveFormsResponse['forms'][number]['slotPermissions']> = []): EffectiveFormsResponse {
  const fields = [{ key: 'name', section: 'identity', order: 0, readOnly: false, hidden: false, control: null, overriddenBy: [], operatorKinds: [] }];
  return {
    forms: [EDIT, VIEW].map((form) => ({ id: form.id, fieldSet: 'organization', fields, behaviourModules: [], slotPermissions })),
  };
}

let controller: DeclaredFormController | null = null;
const declared = (): DeclaredFormController => {
  if (controller === null) throw new Error('the host did not render');
  return controller;
};

interface HostProps {
  readonly active: string;
  readonly form?: typeof EDIT | typeof VIEW;
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>> | null>> | null;
  readonly slotSave?: UseDeclaredFormBaseOptions<typeof EDIT>['slotSave'];
  readonly provider?: boolean;
}

function Host({ active, form = EDIT, extensions = STORED, slotSave, provider = true }: HostProps): ReactNode {
  const session = useSaveSession();
  const [values, setValues] = useState<Record<string, unknown>>({ name: 'Acme' });
  const form$ = useDeclaredForm({
    form,
    fieldSet: FIELD_SET,
    recordId: ORGANIZATION,
    values,
    initialValues: { name: 'Acme' },
    onChange: (key, value) => setValues((current) => ({ ...current, [key]: value })),
    extensions,
    render: { name: { label: 'Name', input: (p) => <Input {...p.control} value={String(p.value ?? '')} onChange={(e): void => p.onChange(e.target.value)} /> } },
    ...(slotSave === undefined ? {} : { slotSave }),
  });
  controller = form$;
  const props = useMemo(() => ({ organizationId: ORGANIZATION, saveSession: session.handle }), [session.handle]);
  const zone = useRecordTabZone('organization.detail.tabs', props);
  const body = (
    <>
      {provider ? (
        <section aria-label="identity">
          <DeclaredFormSection section="identity" />
        </section>
      ) : null}
      <div data-testid="panel">{zone.renderPanel(active)}</div>
    </>
  );
  return provider ? (
    <DeclaredFormProvider form={form} declared={form$}>
      {body}
    </DeclaredFormProvider>
  ) : (
    body
  );
}

function mount(
  host: HostProps,
  options: { permissions?: readonly string[]; forms?: EffectiveFormsResponse; present?: readonly string[] } = {},
): { rerender: (next: HostProps) => void } {
  const tree = (props: HostProps): ReactNode =>
    withSession(
      <EffectiveFormsProvider initial={options.forms ?? effective()}>
        <SaveSessionProvider resetKey={ORGANIZATION} hostModule="organizations">
          <Host {...props} />
        </SaveSessionProvider>
      </EffectiveFormsProvider>,
      {
        session: adminSession({ permissions: [...(options.permissions ?? ['*'])] }),
        presence: modulePresence({ present: [...(options.present ?? ['organizations', 'acme_credit', 'beta'])] }),
        contributions: registry(),
      },
    );
  const result = renderWithI18n(<>{tree(host)}</>, BUNDLE);
  return { rerender: (next): void => result.rerender(<>{tree(next)}</>) };
}

const credit = (): HTMLElement => screen.getByRole('region', { name: 'credit' });
const labelsIn = (region: HTMLElement): string[] =>
  within(region)
    .getAllByText((_, element) => element?.tagName === 'LABEL')
    .map((label) => (label.textContent ?? '').replace(/\s*\*$/u, '').trim());

beforeEach(() => {
  controller = null;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ContributedTabFields — the module’s slot fields on its own tab (FR-050, FR-051)', () => {
  it('renders the module’s tab-anchored slots in layout order, and nothing of another module’s or of a section', async () => {
    mount({ active: TAB });
    await screen.findByText('credit panel');
    await waitFor(() => expect(labelsIn(credit())).toEqual(['Policy number', 'Insurer', 'Insured limit']));
    expect(within(credit()).getByLabelText('Policy number')).toHaveValue('P-0');
    expect(screen.queryByLabelText('Intruder')).toBeNull();
    // The module's section slot stays in the host's section.
    expect(within(screen.getByRole('region', { name: 'identity' })).getByLabelText('Rating')).toBeInTheDocument();
    expect(within(credit()).queryByLabelText('Rating')).toBeNull();
  });

  it('renders a slot read-only when the operator lacks its served write permission (slotPermissions)', async () => {
    mount(
      { active: TAB },
      { permissions: ['customers:manage'], forms: effective([{ key: 'acme_credit.policy', writePermission: 'acme_credit:write' }]) },
    );
    expect(await within(await screen.findByRole('region', { name: 'credit' })).findByLabelText('Policy number')).toHaveAttribute('readonly');
    expect(within(credit()).getByLabelText('Insurer')).not.toHaveAttribute('readonly');
  });

  it('renders none of them when the host read withheld the module’s key, and the panel still renders', async () => {
    mount({ active: TAB, extensions: { beta: { intruder: 'x' } } });
    await screen.findByText('credit panel');
    // Give the lazy slot components every chance to appear.
    await act(async () => {
      await new Promise((settle) => setTimeout(settle, 0));
    });
    expect(within(credit()).queryByLabelText('Policy number')).toBeNull();
    expect(within(credit()).queryByLabelText('Insurer')).toBeNull();
  });

  it('renders each one inline on an inline host, saving that one value through the host', async () => {
    const save = vi.fn(async () => undefined);
    mount({ active: TAB, slotSave: { mode: 'inline', save } });
    await screen.findByText('credit panel');
    expect(within(credit()).queryByRole('textbox', { name: 'Insurer' })).toBeNull();
    expect(within(credit()).getByText('KUKE')).toBeInTheDocument();
    await userEvent.click(await within(credit()).findByRole('button', { name: BUNDLE.core['common.inlineEdit.edit']!.replace('{field}', 'Insurer') }));
    fireEvent.change(await within(credit()).findByRole('textbox', { name: 'Insurer' }), { target: { value: 'Atradius' } });
    await userEvent.click(within(credit()).getByRole('button', { name: BUNDLE.core['common.action.save']! }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('acme_credit', 'insurer', 'Atradius'));
  });

  it('folds a changed value into the host’s one submission, also after its tab is closed', async () => {
    const view = mount({ active: TAB });
    fireEvent.change(await within(await screen.findByRole('region', { name: 'credit' })).findByLabelText('Policy number'), {
      target: { value: 'P-1' },
    });
    await waitFor(() => expect(declared().submission().extensions).toEqual({ acme_credit: { policy: 'P-1' } }));
    view.rerender({ active: 'overview' });
    expect(screen.queryByText('credit panel')).toBeNull();
    expect(declared().submission().extensions).toEqual({ acme_credit: { policy: 'P-1' } });
  });

  it('shows a refusal’s message at the field on the tab', async () => {
    mount({ active: TAB });
    const policy = await within(await screen.findByRole('region', { name: 'credit' })).findByLabelText('Policy number');
    act(() => {
      declared().applyError(
        new ApiError(422, {
          error: {
            code: 'FIELD_RULE_VIOLATION',
            message: 'A field rule refused the change.',
            details: [{ path: 'extensions.acme_credit.policy', code: 'pattern', message: 'A policy number is two letters and six digits.' }],
          },
        } as never),
      );
    });
    expect(await within(credit()).findByText('A policy number is two letters and six digits.')).toBeInTheDocument();
    expect(policy).toHaveAttribute('aria-invalid', 'true');
  });

  it('renders nothing, and warns once, outside a DeclaredFormProvider or under a form the host does not list in slotForms', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const outside = mount({ active: TAB, provider: false });
    await screen.findByText('credit panel');
    expect(within(credit()).queryByLabelText('Policy number')).toBeNull();
    expect(warn.mock.calls.some(([message]) => String(message).includes('ContributedTabFields'))).toBe(true);
    warn.mockClear();
    outside.rerender({ active: TAB, form: VIEW });
    await screen.findByText('credit panel');
    await act(async () => {
      await new Promise((settle) => setTimeout(settle, 0));
    });
    expect(within(credit()).queryByLabelText('Policy number')).toBeNull();
    expect(warn.mock.calls.some(([message]) => String(message).includes('slotForms'))).toBe(true);
  });
});

describe('useDeclaredForm(…).tabOfKey — the tab a key lives on (FR-052)', () => {
  it('names the contributed tab of a tab-anchored slot, by its wire key or a refusal’s path', async () => {
    mount({ active: 'overview' });
    await waitFor(() => expect(declared().tabOfKey('acme_credit.policy')).toBe(TAB));
    expect(declared().tabOfKey('extensions.acme_credit.limit')).toBe(TAB);
    expect(declared().tabOfKey('extensions.acme_credit.limit.0')).toBe(TAB);
  });

  it('is null for a core key, a section slot, and a key the form does not have', async () => {
    mount({ active: 'overview' });
    await screen.findByRole('region', { name: 'identity' });
    expect(declared().tabOfKey('name')).toBeNull();
    expect(declared().tabOfKey('acme_credit.rating')).toBeNull();
    expect(declared().tabOfKey('extensions.acme_credit.rating')).toBeNull();
    expect(declared().tabOfKey('acme_credit.unknown')).toBeNull();
  });
});

describe('refusedFieldPath — the first refused path, which a host hands tabOfKey (FR-052)', () => {
  const refusal = (code: string, details: unknown): ApiError =>
    new ApiError(422, { error: { code, message: 'Refused.', details, requestId: 'r' } } as never);

  it('is the first detail’s path of a field-rule, slot-input or field-write refusal', () => {
    const details = [{ path: 'extensions.acme_credit.policy', message: 'No.' }, { path: 'name', message: 'No.' }];
    expect(refusedFieldPath(refusal('FIELD_RULE_VIOLATION', details))).toBe('extensions.acme_credit.policy');
    expect(refusedFieldPath(refusal('FIELD_SLOT_INPUT_INVALID', details))).toBe('extensions.acme_credit.policy');
    expect(refusedFieldPath(refusal('FIELD_WRITE_FORBIDDEN', [{ path: 'name', reason: 'missing-permission' }]))).toBe('name');
  });

  it('is null for any other refusal, a refusal without details, and anything that is not an API refusal', () => {
    expect(refusedFieldPath(refusal('VERSION_CONFLICT', [{ path: 'name' }]))).toBeNull();
    expect(refusedFieldPath(refusal('FIELD_RULE_VIOLATION', undefined))).toBeNull();
    expect(refusedFieldPath(refusal('FIELD_RULE_VIOLATION', [{ message: 'no path' }]))).toBeNull();
    expect(refusedFieldPath(new Error('network'))).toBeNull();
  });
});

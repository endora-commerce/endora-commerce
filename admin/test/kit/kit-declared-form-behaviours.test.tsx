import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  defineAdminForm,
  defineFieldSet,
  type AdminFieldBehaviour,
  type EffectiveFormsResponse,
} from '@endora-commerce/contracts';
import { AuthProvider, EffectiveFormsProvider, ModulePresenceProvider } from '@endora-commerce/admin-kit/lib';
import { DeclaredFormProvider, DeclaredFormSection, useDeclaredForm } from '@endora-commerce/admin-kit/components';
import { AdminContributionsProvider } from '@endora-commerce/admin-kit/zones';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { Input } from '@endora-commerce/admin-kit/ui';
import { adminSession, modulePresence } from '../helpers/render-with-session';

/**
 * Issue #2098 — the admin kit applies a `fieldBehaviours` entry only when the
 * R-13 trust table and the target's invitation (`field-rules.md` §4) both
 * admit it: the field set's owner, a module on its own slot field, or a module
 * the server names in the form's `behaviourModules`; and, but on an own slot,
 * a target whose `accepts` holds `behaviour`. A refused behaviour's chunk is
 * never fetched, and in development the kit warns once per module and target.
 */

const SET = defineFieldSet({
  id: 'probe',
  ownerModuleId: 'probe_owner',
  fields: [
    { key: 'open', type: 'string', required: false, accepts: ['label', 'behaviour'] },
    { key: 'closed', type: 'string', required: false, accepts: ['label'] },
  ],
});
const FORM = defineAdminForm({ id: 'probe.create', fieldSet: 'probe', mode: 'create', sections: [{ key: 'main', keys: ['open', 'closed'] }] });

function effective(behaviourModules?: readonly string[]): EffectiveFormsResponse {
  const field = (key: string, order: number) => ({
    key,
    section: 'main',
    order,
    readOnly: false,
    hidden: false,
    control: null,
    overriddenBy: [],
    operatorKinds: [],
  });
  return {
    forms: [
      {
        id: FORM.id,
        fieldSet: 'probe',
        fields: [field('open', 0), field('closed', 1)],
        ...(behaviourModules === undefined ? {} : { behaviourModules: [...behaviourModules] }),
      },
    ],
  };
}

function Probe(): ReactNode {
  const [values, setValues] = useState<Record<string, unknown>>({ open: '', closed: '' });
  const text = (label: string) => ({
    label,
    input: (p: { control: object; value: unknown; onChange: (value: unknown) => void }) => (
      <Input {...p.control} value={String(p.value ?? '')} onChange={(event): void => p.onChange(event.target.value)} />
    ),
  });
  const declared = useDeclaredForm({
    form: FORM,
    fieldSet: SET,
    values,
    onChange: (key, value) => setValues((current) => ({ ...current, [key]: value })),
    render: { open: text('Open'), closed: text('Closed') },
  });
  return (
    <DeclaredFormProvider form={FORM} declared={declared}>
      <DeclaredFormSection section="main" />
    </DeclaredFormProvider>
  );
}

/** A behaviour whose chunk records that it was fetched. */
function probe(target: string): AdminFieldBehaviour & { readonly behaviour: ReturnType<typeof vi.fn> } {
  return { target, behaviour: vi.fn(() => Promise.resolve({ default: { mask: (raw: string) => raw.toUpperCase() } })) };
}

/** `forms: undefined` leaves the provider to fetch them. */
function mount(entries: readonly { moduleId: string; behaviours: readonly AdminFieldBehaviour[] }[], forms: EffectiveFormsResponse | undefined) {
  return render(
    <TranslationProvider language="en" initialBundle={{}}>
      <AuthProvider initial={adminSession({ permissions: [] })}>
        <ModulePresenceProvider initial={modulePresence({ present: ['probe_owner', ...entries.map((entry) => entry.moduleId)] })}>
          <AdminContributionsProvider entries={entries.map((entry) => ({ moduleId: entry.moduleId, contributions: { fieldBehaviours: [...entry.behaviours] } }))}>
            <EffectiveFormsProvider {...(forms === undefined ? {} : { initial: forms })}>
              <Probe />
            </EffectiveFormsProvider>
          </AdminContributionsProvider>
        </ModulePresenceProvider>
      </AuthProvider>
    </TranslationProvider>,
  );
}

function warnings(): () => string[] {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  onTestFinished(() => warn.mockRestore());
  return () => warn.mock.calls.map(([message]) => String(message)).filter((message) => message.includes('behaviour'));
}

describe('fieldBehaviours — trust and the invitation (R-13, field-rules.md §4, #2098)', () => {
  describe('applies', () => {
    it("the field set owner's behaviour on a field that accepts it, with no effective forms", async () => {
      const applied = probe('probe.open');
      mount([{ moduleId: 'probe_owner', behaviours: [applied] }], { forms: [] });
      await waitFor(() => expect(applied.behaviour).toHaveBeenCalled());
    });

    it("a module's behaviour on its own slot field, admitted by nobody", async () => {
      const own = probe('probe.acme_core.code');
      mount([{ moduleId: 'acme_core', behaviours: [own] }], effective());
      await waitFor(() => expect(own.behaviour).toHaveBeenCalled());
    });

    it('a module the form admits, on a field that accepts it — and the mask runs', async () => {
      const admitted = probe('probe.open');
      mount([{ moduleId: 'acme_overlay', behaviours: [admitted] }], effective(['acme_overlay']));
      await waitFor(() => expect(admitted.behaviour).toHaveBeenCalled());
      const input = screen.getByLabelText('Open');
      // The chunk loads lazily; until it lands, input passes through unmasked.
      await waitFor(() => {
        fireEvent.change(input, { target: { value: 'nip' } });
        expect(input).toHaveValue('NIP');
      });
    });
  });

  describe('ignores, without fetching its chunk, and warns once in development', () => {
    it('a module the form does not admit (a core module, or an ungranted package)', async () => {
      const seen = warnings();
      const foreign = probe('probe.open');
      const owner = probe('probe.open');
      mount(
        [
          { moduleId: 'acme_core', behaviours: [foreign] },
          { moduleId: 'probe_owner', behaviours: [owner] },
        ],
        effective(['someone_else']),
      );
      await waitFor(() => expect(owner.behaviour).toHaveBeenCalled());
      expect(foreign.behaviour).not.toHaveBeenCalled();
      expect(seen().filter((message) => message.includes("'acme_core:probe.open'"))).toHaveLength(1);
      expect(seen().join('\n')).toContain('R-13');
    });

    it("every foreign module's behaviour when there are no effective forms: fail closed", async () => {
      const seen = warnings();
      const foreign = probe('probe.open');
      const owner = probe('probe.open');
      mount(
        [
          { moduleId: 'acme_overlay', behaviours: [foreign] },
          { moduleId: 'probe_owner', behaviours: [owner] },
        ],
        { forms: [] },
      );
      await waitFor(() => expect(owner.behaviour).toHaveBeenCalled());
      expect(foreign.behaviour).not.toHaveBeenCalled();
      expect(seen().some((message) => message.includes("'acme_overlay:probe.open'"))).toBe(true);
    });

    it("a target whose accepts lacks 'behaviour' — the owner's and an admitted module's alike", async () => {
      const seen = warnings();
      const owners = probe('probe.closed');
      const admitted = probe('probe.closed');
      const control = probe('probe.open');
      mount(
        [
          { moduleId: 'probe_owner', behaviours: [owners] },
          { moduleId: 'acme_overlay', behaviours: [admitted, control] },
        ],
        effective(['acme_overlay']),
      );
      await waitFor(() => expect(control.behaviour).toHaveBeenCalled());
      expect(owners.behaviour).not.toHaveBeenCalled();
      expect(admitted.behaviour).not.toHaveBeenCalled();
      const unaccepted = seen().filter((message) => message.includes("does not accept 'behaviour'"));
      expect(unaccepted.some((message) => message.includes("'probe_owner:probe.closed'"))).toBe(true);
      expect(unaccepted.some((message) => message.includes("'acme_overlay:probe.closed'"))).toBe(true);
    });

    it('warns once per module and target across renders', async () => {
      const seen = warnings();
      const foreign = probe('probe.open');
      const owner = probe('probe.open');
      mount(
        [
          { moduleId: 'acme_core', behaviours: [foreign] },
          { moduleId: 'probe_owner', behaviours: [owner] },
        ],
        effective(),
      );
      await waitFor(() => expect(owner.behaviour).toHaveBeenCalled());
      // Each keystroke re-renders the form.
      fireEvent.change(screen.getByLabelText('Open'), { target: { value: 'a' } });
      fireEvent.change(screen.getByLabelText('Open'), { target: { value: 'ab' } });
      expect(seen().filter((message) => message.includes("'acme_core:probe.open'"))).toHaveLength(1);
    });

    it('does not warn about an admitted module while the effective forms are still loading', async () => {
      const seen = warnings();
      let answer: (response: Response) => void = () => undefined;
      const original = globalThis.fetch;
      globalThis.fetch = (() => new Promise<Response>((resolve) => (answer = resolve))) as typeof fetch;
      onTestFinished(() => {
        globalThis.fetch = original;
      });
      const admitted = probe('probe.open');
      mount([{ moduleId: 'acme_overlay', behaviours: [admitted] }], undefined);
      await screen.findByLabelText('Open');
      expect(admitted.behaviour).not.toHaveBeenCalled();
      answer(new Response(JSON.stringify(effective(['acme_overlay'])), { status: 200, headers: { 'content-type': 'application/json' } }));
      await waitFor(() => expect(admitted.behaviour).toHaveBeenCalled());
      expect(seen()).toEqual([]);
    });
  });
});

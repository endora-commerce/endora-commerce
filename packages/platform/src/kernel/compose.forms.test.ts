import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PRESENTATION_OVERRIDES, defineFieldSet, hookableAction, type ErrorCode, type FieldOverride } from '@endora-commerce/contracts';
import { ErasureGrantCompositionError, ErasureGrantRegistry, type ErasureGrant } from '../commands/erasure-grant.js';
import { CommandHookRegistry } from '../commands/hooks/registry.js';
import { CommandRefusedError } from '../commands/middleware/errors.js';
import { CommandMiddlewareRegistry } from '../commands/middleware/registry.js';
import { EventBus } from '../events/index.js';
import { composeModules, type ModuleEntry } from './compose.js';
import { createRootContainer } from './container.js';
import { FormCompositionError } from './forms/errors.js';
import { fieldSlotHook } from './forms/field-slot-hook.js';
import { FormRegistry } from './forms/registry.js';
import type { FormDeclarationsInput } from './forms/seal.js';
import type { ModuleContext } from './module-context.js';

/**
 * `specs/193-admin-form-extensions/` T025 (FR-021, FR-041): `composeModules`
 * hands every module context the form registry, seals it after the
 * command-hook registry — with the origin map and the installed package
 * names, which only the composer has — and attaches it to the hook registry
 * as the field-rule check source. A refusal stops the composition before any
 * boot hook runs.
 */

const quiet = { info: () => {}, warn: () => {}, error: () => {} };

const SET = defineFieldSet({
  id: 'widget',
  ownerModuleId: 'widgets',
  fields: [{ key: 'code', type: 'string', required: false, bounds: { maxLength: 32 }, accepts: [...PRESENTATION_OVERRIDES, 'validation'] }],
});
const UPDATE = hookableAction<{ code: string }>('widget.update', 'widget', ['beforeCommit']);

function declarations(overrides: FieldOverride[] = [], moduleId = 'acme'): FormDeclarationsInput {
  return {
    fieldSets: [{ moduleId: 'widgets', set: SET }],
    adminForms: [],
    formOverrides: overrides.map((override) => ({ moduleId, override })),
    inputControls: [],
    hookableActions: [{ moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] }],
    moduleDependencies: { widgets: [], acme: ['widgets'], vendor: ['widgets'] },
    permissionCodes: [],
  };
}

const owner: ModuleEntry = {
  id: 'widgets',
  version: '1.0.0',
  registerModule: (ctx) =>
    ctx.fieldSets([{ set: SET, writers: [{ on: UPDATE, mode: 'update', writes: ['code'], project: (data) => ({ after: data as Record<string, unknown>, changed: ['code'] }) }] }]),
};

function compose(entries: readonly ModuleEntry[], forms: FormDeclarationsInput) {
  const commandHookRegistry = new CommandHookRegistry();
  const formRegistry = new FormRegistry({ permissionChecker: () => undefined });
  const composed = composeModules(entries, {
    container: createRootContainer(),
    eventBus: new EventBus(),
    log: quiet,
    commandHookRegistry,
    commandHooks: { hookableActions: forms.hookableActions, moduleDependencies: forms.moduleDependencies },
    formRegistry,
    forms,
  });
  return { composed, commandHookRegistry, formRegistry };
}

/**
 * `widgets` declares `widget.anonymized` an erasure; `acme` contributes a
 * catch-all `admit` that refuses everything. Composed the way both roots
 * compose: one middleware registry, one erasure-grant registry, and the form
 * registry only when `withForms` (189 D-296.11, D-296.12).
 */
function composeErasing(options: {
  readonly withForms: boolean;
  readonly beforeFieldSets?: (ctx: ModuleContext) => void;
  readonly acmeAsks?: string;
}) {
  const writer = { on: UPDATE, mode: 'update' as const, writes: ['code'], project: (data: unknown) => ({ after: data as Record<string, unknown>, changed: ['code'] }) };
  const erasing: ModuleEntry = {
    ...owner,
    registerModule: (ctx) => {
      options.beforeFieldSets?.(ctx);
      if (options.withForms) {
        ctx.fieldSets([{ set: SET, writers: [writer], erasures: [{ action: 'widget.anonymized', objectType: 'widget' }] }]);
      }
    },
  };
  const acme: ModuleEntry = {
    id: 'acme',
    version: '1.0.0',
    overlay: true,
    registerModule: (ctx) => {
      if (options.acmeAsks !== undefined) ctx.erasureGrant(options.acmeAsks);
      ctx.commandMiddleware([
        {
          id: 'hold',
          phase: 'admit',
          admit: () => {
            throw new CommandRefusedError('ACME_HOLD_REFUSED' as ErrorCode);
          },
        },
      ]);
    },
  };
  const forms = declarations();
  const commandMiddlewareRegistry = new CommandMiddlewareRegistry({ log: quiet });
  const erasureGrantRegistry = new ErasureGrantRegistry();
  const formRegistry = options.withForms ? new FormRegistry({ permissionChecker: () => undefined }) : undefined;
  const composed = composeModules([erasing, acme], {
    container: createRootContainer(),
    eventBus: new EventBus(),
    log: quiet,
    commandHookRegistry: new CommandHookRegistry(),
    commandHooks: { hookableActions: forms.hookableActions, moduleDependencies: forms.moduleDependencies },
    commandMiddlewareRegistry,
    commandMiddleware: {
      declarations: [{ moduleId: 'acme', id: 'hold', phase: 'admit', actions: '*' }],
      moduleDependencies: forms.moduleDependencies,
    },
    erasureGrantRegistry,
    ...(formRegistry ? { formRegistry, forms } : {}),
  });
  return { composed, commandMiddlewareRegistry, erasureGrantRegistry, formRegistry };
}

/** What `admit` sees of a root Command of `action`. */
const admissionOf = (action: string) =>
  Object.freeze({
    action,
    objectType: 'widget',
    objectId: 'w-1',
    actor: { kind: 'system', actorAdminUserId: null, impersonatedCustomerAccountId: null } as const,
    organizationId: null,
    requestMeta: { requestId: null },
    lineage: { ancestors: [], depth: 0, viaHook: false },
  });

describe('composeModules — the form registry (193 T025)', () => {
  it('seals it, and attaches it to the hook registry as the field-rule check source', () => {
    const { commandHookRegistry, formRegistry } = compose(
      [owner, { id: 'acme', version: '1.0.0', overlay: true, registerModule: () => undefined }],
      declarations([{ target: 'widget.code', validation: { maxLength: 4 }, reason: 'Short codes.' }]),
    );
    expect(formRegistry.isSealed).toBe(true);
    expect(commandHookRegistry.fieldRuleCheck('widget.update')).toBeDefined();
    expect(commandHookRegistry.fieldRuleCheck('widget.create')).toBeUndefined();
  });

  it('hands it the origins it derives: an installed package overriding without a grant is refused', () => {
    expect(() =>
      compose(
        [owner, { id: 'vendor', version: '1.0.0', installedPackage: true, installedPackageName: '@vendor/pkg', registerModule: () => undefined }],
        declarations([{ target: 'widget.code', labelKey: 'a.b', reason: 'Vendor label.' }], 'vendor'),
      ),
    ).toThrow(/package-form-override-not-granted/);
  });

  it('refuses before the boot phase', async () => {
    let booted = false;
    let error: unknown;
    try {
      const { composed } = compose(
        [{ ...owner, registerModule: (ctx) => (owner.registerModule(ctx), ctx.onBoot(() => void (booted = true))) }, { id: 'acme', version: '1.0.0', overlay: true, registerModule: () => undefined }],
        declarations([{ target: 'widget.code', validation: { maxLength: 64 }, reason: 'Longer codes.' }]),
      );
      await composed.runBootHooks();
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(FormCompositionError);
    expect(booted).toBe(false);
  });

  it('hands the seal an owner’s erasures: one is never checked, and one registered as a writer is refused (193 T128)', () => {
    const writer = { on: UPDATE, mode: 'update' as const, writes: ['code'], project: (data: unknown) => ({ after: data as Record<string, unknown>, changed: ['code'] }) };
    const erasing = (erasures: readonly { action: string; objectType: string }[]): ModuleEntry => ({
      ...owner,
      registerModule: (ctx) => ctx.fieldSets([{ set: SET, writers: [writer], erasures }]),
    });
    const acme: ModuleEntry = { id: 'acme', version: '1.0.0', overlay: true, registerModule: () => undefined };
    const rule = declarations([{ target: 'widget.code', validation: { maxLength: 4 }, reason: 'Short codes.' }]);

    const { commandHookRegistry } = compose([erasing([{ action: 'widget.anonymized', objectType: 'widget' }]), acme], rule);
    expect(commandHookRegistry.fieldRuleCheck('widget.update')).toBeDefined();
    expect(commandHookRegistry.fieldRuleCheck('widget.anonymized')).toBeUndefined();

    expect(() => compose([erasing([UPDATE]), acme], rule)).toThrow(/erasure-is-writer/);
  });

  // A guard on the seal order: `FormRegistry.erasureActions()` is empty before
  // the form seal, so a composer that sealed the middleware registry first would
  // hand it no erasure, and the catch-all admit below would refuse the erasure.
  it('seals the form registry before the middleware registry and hands it the declared erasures (189 D-296.11, #2161)', () => {
    const { commandMiddlewareRegistry, formRegistry } = composeErasing({ withForms: true });
    expect([...formRegistry!.erasureActions()]).toEqual(['widget.anonymized']);
    expect(commandMiddlewareRegistry.isErasure('widget.anonymized')).toBe(true);
    expect(commandMiddlewareRegistry.admit(admissionOf('widget.anonymized'))).toBeNull();
    expect(commandMiddlewareRegistry.admit(admissionOf('widget.update'))).toMatchObject({ middleware: 'acme#hold' });
  });

  it('gives the middleware registry no erasure when no form registry is composed, so the catch-all refuses it', () => {
    const { commandMiddlewareRegistry, erasureGrantRegistry } = composeErasing({ withForms: false });
    expect(erasureGrantRegistry.actions().size).toBe(0);
    expect(commandMiddlewareRegistry.isErasure('widget.anonymized')).toBe(false);
    expect(commandMiddlewareRegistry.admit(admissionOf('widget.anonymized'))).toMatchObject({ middleware: 'acme#hold' });
  });

  describe('erasure grants (189 D-296.12, FR-064, #2171)', () => {
    it("hands the declaring module its grant through ctx.erasureGrant, asked before ctx.fieldSets, and seals it bound", () => {
      let grant: ErasureGrant | undefined;
      const { erasureGrantRegistry } = composeErasing({
        withForms: true,
        // Asked first: delivery does not depend on the field-set registration.
        beforeFieldSets: (ctx) => void (grant = ctx.erasureGrant('widget.anonymized')),
      });
      expect(Object.isFrozen(grant)).toBe(true);
      expect(grant).toMatchObject({ action: 'widget.anonymized', moduleId: 'widgets' });
      expect(erasureGrantRegistry.isBound({ action: 'widget.anonymized', erasure: grant! })).toBe(true);
      expect([...erasureGrantRegistry.actions()]).toEqual(['widget.anonymized']);
    });

    it('refuses the composition, before the boot phase, when a module asks for the grant of an action that is not a declared erasure', async () => {
      let booted = false;
      expect(() =>
        composeErasing({
          withForms: true,
          beforeFieldSets: (ctx) => {
            ctx.erasureGrant('widget.update');
            ctx.onBoot(() => void (booted = true));
          },
        }),
      ).toThrow(ErasureGrantCompositionError);
      expect(booted).toBe(false);
      // A composition with no form registry declares no erasure at all.
      expect(() => composeErasing({ withForms: false, beforeFieldSets: (ctx) => void ctx.erasureGrant('widget.anonymized') })).toThrow(
        /not a declared erasure/,
      );
    });

    it("refuses the composition when a module asks for another module's erasure", () => {
      let thrown: unknown;
      try {
        composeErasing({ withForms: true, acmeAsks: 'widget.anonymized' });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ErasureGrantCompositionError);
      expect(thrown).toMatchObject({ moduleId: 'acme', action: 'widget.anonymized', reason: 'foreign', owner: 'widgets' });
    });

    it("answers a post-registration context with the sealed grant, and refuses another module's there too", () => {
      let grant: ErasureGrant | undefined;
      const { composed } = composeErasing({ withForms: true, beforeFieldSets: (ctx) => void (grant = ctx.erasureGrant('widget.anonymized')) });
      expect(composed.contextFor('widgets').erasureGrant('widget.anonymized')).toBe(grant);
      expect(() => composed.contextFor('acme').erasureGrant('widget.anonymized')).toThrow(/declared by 'widgets'/);
    });
  });

  describe('erasures a manifest lists in erasureActions (189 D-296.13, FR-066, #2189)', () => {
    const ERASE = 'gizmo.erase_for_account';

    /**
     * `gizmos` registers no field set and lists `gizmo.erase_for_account` in
     * its manifest's `erasureActions`, the newsletter / forms / returns shape;
     * `acme`'s `admit` with `actions` refuses everything it matches.
     */
    function composeListing(options: {
      readonly actions: '*' | string[];
      readonly withGizmos?: boolean;
      readonly gizmosAsk?: string;
    }) {
      const warned: Array<{ obj: unknown; msg: string }> = [];
      const log = { ...quiet, warn: (obj: unknown, msg?: string) => void warned.push({ obj, msg: msg ?? '' }) };
      const withGizmos = options.withGizmos ?? true;
      let grant: ErasureGrant | undefined;
      const gizmos: ModuleEntry = {
        id: 'gizmos',
        version: '1.0.0',
        registerModule: (ctx) => void (grant = ctx.erasureGrant(options.gizmosAsk ?? ERASE)),
      };
      const acme: ModuleEntry = {
        id: 'acme',
        version: '1.0.0',
        overlay: true,
        registerModule: (ctx) =>
          ctx.commandMiddleware([
            {
              id: 'hold',
              phase: 'admit',
              admit: () => {
                throw new CommandRefusedError('ACME_HOLD_REFUSED' as ErrorCode);
              },
            },
          ]),
      };
      const base = declarations();
      const forms: FormDeclarationsInput = {
        ...base,
        moduleDependencies: { ...base.moduleDependencies, gizmos: [] },
        erasureActions: [{ moduleId: 'gizmos', action: ERASE }],
      };
      const commandMiddlewareRegistry = new CommandMiddlewareRegistry({ log });
      const erasureGrantRegistry = new ErasureGrantRegistry();
      composeModules(withGizmos ? [owner, gizmos, acme] : [owner, acme], {
        container: createRootContainer(),
        eventBus: new EventBus(),
        log: quiet,
        commandHookRegistry: new CommandHookRegistry(),
        commandHooks: { hookableActions: forms.hookableActions, moduleDependencies: forms.moduleDependencies },
        commandMiddlewareRegistry,
        commandMiddleware: {
          declarations: [{ moduleId: 'acme', id: 'hold', phase: 'admit', actions: options.actions }],
          moduleDependencies: forms.moduleDependencies,
        },
        erasureGrantRegistry,
        formRegistry: new FormRegistry({ permissionChecker: () => undefined }),
        forms,
      });
      return { commandMiddlewareRegistry, erasureGrantRegistry, grant, warned };
    }

    it('enters the sealed erasure set, and ctx.erasureGrant mints its frozen grant for the listing module', () => {
      const { erasureGrantRegistry, commandMiddlewareRegistry, grant } = composeListing({ actions: '*' });
      expect([...erasureGrantRegistry.actions()]).toEqual([ERASE]);
      expect(commandMiddlewareRegistry.isErasure(ERASE)).toBe(true);
      expect(Object.isFrozen(grant)).toBe(true);
      expect(grant).toMatchObject({ action: ERASE, moduleId: 'gizmos' });
      expect(erasureGrantRegistry.isBound({ action: ERASE, erasure: grant! })).toBe(true);
    });

    it("refuses the composition when the module asks for an action its manifest does not list", () => {
      expect(() => composeListing({ actions: '*', gizmosAsk: 'gizmo.erase_everything' })).toThrow(ErasureGrantCompositionError);
    });

    it("passes a '*' and a prefix admit; an exact admit still refuses it, and boot logs that it can", () => {
      for (const actions of ['*', ['gizmo.']] satisfies Array<'*' | string[]>) {
        const { commandMiddlewareRegistry, warned } = composeListing({ actions });
        expect(commandMiddlewareRegistry.admit(admissionOf(ERASE))).toBeNull();
        expect(commandMiddlewareRegistry.admit(admissionOf('gizmo.update'))).toMatchObject({ middleware: 'acme#hold' });
        expect(warned.filter(({ msg }) => msg === 'kernel.command-middleware.erasure-admission')).toEqual([]);
      }
      const { commandMiddlewareRegistry, warned } = composeListing({ actions: [ERASE] });
      expect(commandMiddlewareRegistry.admit(admissionOf(ERASE))).toMatchObject({ middleware: 'acme#hold' });
      expect(warned).toContainEqual({ obj: { middleware: 'acme#hold', erasures: [ERASE] }, msg: 'kernel.command-middleware.erasure-admission' });
    });

    // The listing reaches the composer either way (#2224 review): the composer, not the input, drops it.
    it('declares nothing for a module that is not composed', () => {
      const { erasureGrantRegistry, commandMiddlewareRegistry } = composeListing({ actions: '*', withGizmos: false });
      expect(erasureGrantRegistry.actions().size).toBe(0);
      expect(commandMiddlewareRegistry.admit(admissionOf(ERASE))).toMatchObject({ middleware: 'acme#hold' });
    });
  });

  it('serves a fieldSlotHook’s writePermissions as the form’s slotPermissions, through ctx.commandHooks (#2099)', async () => {
    const slotModule = (writePermissions?: Record<string, string>): ModuleEntry => ({
      id: 'acme',
      version: '1.0.0',
      overlay: true,
      registerModule: (ctx) =>
        ctx.commandHooks(
          fieldSlotHook({
            id: 'acme-erp',
            on: [UPDATE],
            schema: z.object({ erp: z.string().optional(), note: z.string().optional() }),
            ...(writePermissions === undefined ? {} : { writePermissions }),
            write: () => Promise.resolve([]),
          }),
        ),
    });
    const withForm: FormDeclarationsInput = {
      ...declarations(),
      adminForms: [{ moduleId: 'widgets', form: { id: 'widget.edit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['code'] }] } }],
      permissionCodes: ['acme:erp'],
      permissionsByModule: { widgets: [], acme: ['acme:erp'] },
    };

    const { formRegistry, commandHookRegistry } = compose([owner, slotModule({ erp: 'acme:erp' })], withForm);
    const [form] = (await formRegistry.effectiveForms()).response.forms;
    expect(form).toMatchObject({ id: 'widget.edit', slotPermissions: [{ key: 'acme.erp', writePermission: 'acme:erp' }] });
    // The hook itself reaches the bus's registry unchanged.
    expect(commandHookRegistry.beforeCommit('widget.update').map((hook) => hook.id)).toEqual(['acme-erp']);

    const bare = compose([owner, slotModule()], withForm).formRegistry;
    expect((await bare.effectiveForms()).response.forms[0]).not.toHaveProperty('slotPermissions');

    expect(() => compose([owner, slotModule({ erp: 'widgets:nope' })], withForm)).toThrow(/undeclared-slot-write-permission/);
  });

  it('hands the seal a fieldSlotHook without writePermissions too: a key guarded on create only is refused (#2099 review)', () => {
    const CREATE = hookableAction<{ code: string }>('widget.create', 'widget', ['beforeCommit']);
    const project = (data: unknown) => ({ after: data as Record<string, unknown>, changed: ['code'] });
    const twoWriters: ModuleEntry = {
      ...owner,
      registerModule: (ctx) =>
        ctx.fieldSets([{ set: SET, writers: [{ on: CREATE, mode: 'create', writes: ['code'], project }, { on: UPDATE, mode: 'update', writes: ['code'], project }] }]),
    };
    const slotModule = (updatePermissions?: Record<string, string>): ModuleEntry => ({
      id: 'acme',
      version: '1.0.0',
      overlay: true,
      registerModule: (ctx) => {
        const schema = z.object({ erp: z.string().optional() });
        const write = () => Promise.resolve([]);
        ctx.commandHooks(fieldSlotHook({ id: 'acme-erp-create', on: [CREATE], schema, writePermissions: { erp: 'acme:erp' }, write }));
        ctx.commandHooks(fieldSlotHook({ id: 'acme-erp-update', on: [UPDATE], schema, ...(updatePermissions === undefined ? {} : { writePermissions: updatePermissions }), write }));
      },
    });
    const forms: FormDeclarationsInput = {
      ...declarations(),
      hookableActions: [
        { moduleId: 'widgets', action: 'widget.create', objectType: 'widget', phases: ['beforeCommit'] },
        { moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] },
      ],
      permissionCodes: ['acme:erp'],
      permissionsByModule: { widgets: [], acme: ['acme:erp'] },
    };

    expect(() => compose([twoWriters, slotModule()], forms)).toThrow(/partial-slot-write-permission/);
    expect(compose([twoWriters, slotModule({ erp: 'acme:erp' })], forms).formRegistry.isSealed).toBe(true);
  });

  describe('a slot projection in a composition that mounts no form registry (#2203)', () => {
    const slotModule = (withProjection: boolean, id = 'acme'): ModuleEntry => ({
      id,
      version: '1.0.0',
      overlay: true,
      registerModule: (ctx) =>
        ctx.commandHooks(
          fieldSlotHook({
            id: `${id}-erp`,
            on: [UPDATE],
            schema: z.object({ erp: z.string().optional() }),
            write: () => Promise.resolve([]),
            ...(withProjection
              ? { projects: { fieldSet: SET, mismatchCode: `${id.toUpperCase()}_MISMATCH`, entries: [{ key: 'code', from: 'erp', project: (value: string | null) => value ?? undefined, current: () => Promise.resolve(null) }] } }
              : {}),
          }),
        ),
    });
    // `owner` registers a field set, which refuses without a form registry on its own;
    // the hook seal reads `widget.update` from the declarations, so a bare owner suffices.
    const bareOwner: ModuleEntry = { id: 'widgets', version: '1.0.0', registerModule: () => undefined };
    const composeWithoutForms = (...slots: ModuleEntry[]) => {
      const forms = declarations();
      return composeModules([bareOwner, ...slots], {
        container: createRootContainer(),
        eventBus: new EventBus(),
        log: quiet,
        commandHookRegistry: new CommandHookRegistry(),
        commandHooks: {
          hookableActions: forms.hookableActions,
          moduleDependencies: { ...forms.moduleDependencies, zeta: ['widgets'] },
          // `acme` and `zeta` both hook `widget.update` and neither depends on the
          // other, so the hook seal refuses them unranked; the tie-break ranks them.
          commandHookOrder: { 'widget.update': ['acme', 'zeta'] },
        },
      });
    };

    it('refuses the composition, naming the module and the hook, rather than never applying the projection', () => {
      expect(() => composeWithoutForms(slotModule(true))).toThrow(
        expect.objectContaining({
          name: 'SlotProjectionWithoutFormRegistryError',
          message: expect.stringMatching(/'acme'[\s\S]*'acme-erp'[\s\S]*mounts no form registry/),
          projections: [{ moduleId: 'acme', hookId: 'acme-erp' }],
        }),
      );
    });

    it('names every projecting module and hook, sorted by module and then hook', () => {
      // Registered `zeta` first, so the order below is the registry's sort, not registration's.
      expect(() => composeWithoutForms(slotModule(true, 'zeta'), slotModule(true, 'acme'))).toThrow(
        expect.objectContaining({
          name: 'SlotProjectionWithoutFormRegistryError',
          message:
            "[kernel] module 'acme' (hook 'acme-erp'), module 'zeta' (hook 'zeta-erp') declare slot projections, " +
            'but this composition root mounts no form registry.',
          projections: [
            { moduleId: 'acme', hookId: 'acme-erp' },
            { moduleId: 'zeta', hookId: 'zeta-erp' },
          ],
        }),
      );
    });

    it('still composes a slot hook that declares no projection', () => {
      expect(() => composeWithoutForms(slotModule(false))).not.toThrow();
    });
  });

  it('a context built after composition refuses a registration', () => {
    const { composed } = compose([owner], declarations());
    expect(() => composed.contextFor('widgets').fieldFormats([{ id: 'widgets.code', validate: () => true }])).toThrow(/sealed/);
  });
});

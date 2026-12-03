import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PRESENTATION_OVERRIDES, defineFieldSet, hookableAction, type ErrorCode, type FieldOverride } from '@endora-commerce/contracts';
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
  const formRegistry = new FormRegistry();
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
    const writer = { on: UPDATE, mode: 'update' as const, writes: ['code'], project: (data: unknown) => ({ after: data as Record<string, unknown>, changed: ['code'] }) };
    const erasing: ModuleEntry = {
      ...owner,
      registerModule: (ctx) => ctx.fieldSets([{ set: SET, writers: [writer], erasures: [{ action: 'widget.anonymized', objectType: 'widget' }] }]),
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
    const forms = declarations();
    const commandMiddlewareRegistry = new CommandMiddlewareRegistry({ log: quiet });
    const formRegistry = new FormRegistry();
    composeModules([erasing, acme], {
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
      formRegistry,
      forms,
    });
    expect([...formRegistry.erasureActions()]).toEqual(['widget.anonymized']);
    expect(commandMiddlewareRegistry.isErasure('widget.anonymized')).toBe(true);
    const meta = (action: string) =>
      Object.freeze({
        action,
        objectType: 'widget',
        objectId: 'w-1',
        actor: { kind: 'system', actorAdminUserId: null, impersonatedCustomerAccountId: null } as const,
        organizationId: null,
        requestMeta: { requestId: null },
        lineage: { ancestors: [], depth: 0, viaHook: false },
      });
    expect(commandMiddlewareRegistry.admit(meta('widget.anonymized'))).toBeNull();
    expect(commandMiddlewareRegistry.admit(meta('widget.update'))).toMatchObject({ middleware: 'acme#hold' });
  });

  it('gives the middleware registry no erasure when no form registry is composed', () => {
    expect(new FormRegistry().erasureActions().size).toBe(0);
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

  it('a context built after composition refuses a registration', () => {
    const { composed } = compose([owner], declarations());
    expect(() => composed.contextFor('widgets').fieldFormats([{ id: 'widgets.code', validate: () => true }])).toThrow(/sealed/);
  });
});

import { describe, expect, it } from 'vitest';
import { defineFieldSet, hookableAction, type FieldOverride, type ModuleOrigin } from '@endora-commerce/contracts';
import type { CommandActor } from '../../commands/command.js';
import type { AdminPermissionChecker } from '../ports/require-admin.js';
import { forbiddenFieldsOf } from './field-rule-check.js';
import { FormRegistry } from './registry.js';
import { sealForms } from './seal.js';
import type { FieldSetWriter } from './types.js';

/**
 * `specs/193-admin-form-extensions/` T107 (issue #2094): the read a field
 * set's owner asks before a write it has not made yet — which of these keys
 * would the actor be refused `403 FIELD_WRITE_FORBIDDEN` for, under the
 * `writePermission` in force now. The same answer the field-rule check gives
 * a write that changed the key (`contracts/field-rules.md` §5 step 5).
 */

const SET = defineFieldSet({
  id: 'widget',
  ownerModuleId: 'widgets',
  fields: [
    { key: 'name', type: 'string', required: true, accepts: ['label', 'validation'] },
    { key: 'code', type: 'string', required: false, accepts: ['validation', 'writePermission'] },
    { key: 'secret', type: 'string', required: false, writePermission: 'widgets:secret', accepts: [] },
  ],
});

const UPDATE = hookableAction<Record<string, unknown>>('widget.update', 'widget', ['beforeCommit']);
const WRITERS: FieldSetWriter[] = [
  { on: UPDATE, mode: 'update', writes: ['name', 'code', 'secret'], project: () => ({ after: {}, changed: [] }) },
];
const ORIGINS: Record<string, ModuleOrigin> = { widgets: 'core', acme: 'deployment' };
const GUARD = [{ moduleId: 'acme', override: { target: 'widget.code', writePermission: 'acme:code', reason: 'Because.' } as FieldOverride }];

function sealInput(overrides: typeof GUARD = GUARD) {
  return {
    fieldSets: [{ moduleId: 'widgets', set: SET }],
    adminForms: [],
    formOverrides: overrides,
    inputControls: [],
    hookableActions: [{ moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit' as const] }],
    moduleDependencies: { widgets: [], acme: ['widgets'] },
    permissionCodes: ['widgets:secret', 'acme:code'],
    origins: ORIGINS,
    installedPackageNames: {},
  };
}

const admin: CommandActor = { actorAdminUserId: 'admin-1', impersonatedCustomerAccountId: null, actorCustomerAccountId: null, kind: 'admin' };
const system: CommandActor = { actorAdminUserId: null, impersonatedCustomerAccountId: null, actorCustomerAccountId: null, kind: 'system' };
const apiKey: CommandActor = { actorAdminUserId: null, impersonatedCustomerAccountId: null, actorCustomerAccountId: null, kind: 'api_key' };

function checker(granted: readonly string[]): AdminPermissionChecker {
  return { hasPermission: async (_id, code) => granted.includes(code), isActiveAdministrator: async () => true };
}

function setOf(overrides: typeof GUARD = GUARD) {
  const model = sealForms({ ...sealInput(overrides), writers: [{ moduleId: 'widgets', set: SET, writers: WRITERS }], formats: [] });
  return model.fieldSets.get('widget')!;
}

describe('forbiddenFieldsOf — a field set’s writePermission, read ahead of a write (193 T107)', () => {
  it('names each guarded key the administrator lacks, with its permission and why', async () => {
    const answer = await forbiddenFieldsOf(setOf(), ['name', 'code', 'secret'], admin, {
      isPresent: () => true,
      permissionChecker: () => checker([]),
    });
    expect(answer).toEqual([
      { key: 'code', permission: 'acme:code', reason: 'missing-permission' },
      { key: 'secret', permission: 'widgets:secret', reason: 'missing-permission' },
    ]);
  });

  it('names nothing the administrator holds, and asks nothing of a key with no guard', async () => {
    const asked: string[] = [];
    const answer = await forbiddenFieldsOf(setOf(), ['name', 'code', 'secret'], admin, {
      isPresent: () => true,
      permissionChecker: () => ({ hasPermission: async (_id, code) => (asked.push(code), true), isActiveAdministrator: async () => true }),
    });
    expect(answer).toEqual([]);
    expect(asked.sort()).toEqual(['acme:code', 'widgets:secret']);
  });

  it('reads a contribution only while its module is present; the owner’s own guard always', async () => {
    const answer = await forbiddenFieldsOf(setOf(), ['code', 'secret'], admin, {
      isPresent: (id) => id !== 'acme',
      permissionChecker: () => checker([]),
    });
    expect(answer).toEqual([{ key: 'secret', permission: 'widgets:secret', reason: 'missing-permission' }]);
  });

  it('answers as the check does for the other actors: system exempt, a bound API key refused, no checker fails closed', async () => {
    const deps = { isPresent: () => true, permissionChecker: () => checker([]) };
    expect(await forbiddenFieldsOf(setOf(), ['code'], system, deps)).toEqual([]);
    expect(await forbiddenFieldsOf(setOf(), ['code'], apiKey, deps)).toEqual([
      { key: 'code', permission: 'acme:code', reason: 'api-key-scopes-unresolved' },
    ]);
    expect(await forbiddenFieldsOf(setOf(), ['code'], admin, { isPresent: () => true, permissionChecker: () => undefined })).toEqual([
      { key: 'code', permission: 'acme:code', reason: 'missing-permission' },
    ]);
  });
});

describe('FormRegistry.forbiddenFields (193 T107)', () => {
  it('asks the composition’s permission checker over the sealed set', async () => {
    const registry = new FormRegistry({ permissionChecker: () => checker(['widgets:secret']) });
    registry.registerFieldSets('widgets', [{ set: SET, writers: WRITERS }]);
    registry.seal(sealInput());
    expect(await registry.forbiddenFields('widget', ['code', 'secret'], admin)).toEqual([
      { key: 'code', permission: 'acme:code', reason: 'missing-permission' },
    ]);
  });

  it('answers nothing for an unknown set, and nothing before the seal', async () => {
    const registry = new FormRegistry({ permissionChecker: () => checker([]) });
    expect(await registry.forbiddenFields('widget', ['code'], admin)).toEqual([]);
    registry.registerFieldSets('widgets', [{ set: SET, writers: WRITERS }]);
    registry.seal(sealInput());
    expect(await registry.forbiddenFields('gadget', ['code'], admin)).toEqual([]);
  });
});

describe('a form registry is built with its permission checker (issue #2202)', () => {
  it.each([[undefined], [{}], [{ isPresent: () => true, permissionChecker: undefined }]])('refuses %j, naming what to pass', (options) => {
    expect(() => new FormRegistry(options as never)).toThrow(/without a permissionChecker.*containerPermissionChecker/su);
  });

  it('keeps a guarded write closed while the checker answers undefined (admin_roles off)', async () => {
    const registry = new FormRegistry({ permissionChecker: () => undefined });
    registry.registerFieldSets('widgets', [{ set: SET, writers: WRITERS }]);
    registry.seal(sealInput());
    expect((await registry.forbiddenFields('widget', ['secret'], admin)).length).toBe(1);
  });
});

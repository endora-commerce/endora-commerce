import { describe, expect, it } from 'vitest';
import type { ModuleManifest } from '@endora-commerce/contracts';
import {
  SettingPermissionDeclarations,
  UnknownSettingPermission,
  assertSettingPermissionsKnown,
} from './setting-permissions.js';

/**
 * A setting's `readPermission` / `writePermission` are read from the manifests
 * the deployment composed, and a code nobody declares refuses the boot: a typo
 * there would otherwise lock every role out of the setting on the generic
 * Settings screen, with nothing saying why.
 */
function entry(manifest: Partial<ModuleManifest> & { id: string }): { manifest: ModuleManifest } {
  return { manifest: manifest as unknown as ModuleManifest };
}

const crm = entry({
  id: 'crm',
  permissions: [
    { code: 'crm:read', label: 'View CRM' },
    { code: 'crm:configure', label: 'Configure CRM' },
  ],
  settings: {
    moduleCode: 'crm',
    groups: [],
    settings: [
      {
        code: 'crm.board_card_fields',
        name: 'Board card fields',
        valueType: 'json',
        defaultValue: [],
        readPermission: 'crm:read',
        writePermission: 'crm:configure',
      },
      { code: 'crm.enabled', name: 'Enabled', valueType: 'boolean', defaultValue: true },
    ],
  },
});

describe('SettingPermissionDeclarations', () => {
  it('answers the codes a setting declares', () => {
    const declarations = new SettingPermissionDeclarations([crm]);
    expect(declarations.forCode('crm.board_card_fields')).toEqual({
      readPermission: 'crm:read',
      writePermission: 'crm:configure',
    });
  });

  it('answers nothing for an undeclared or unknown setting', () => {
    const declarations = new SettingPermissionDeclarations([crm]);
    expect(declarations.forCode('crm.enabled')).toEqual({});
    expect(declarations.forCode('nobody.declares_this')).toEqual({});
  });
});

describe('assertSettingPermissionsKnown — the boot check', () => {
  it('accepts codes a module manifest declares', () => {
    expect(() => assertSettingPermissionsKnown([crm])).not.toThrow();
  });

  it('accepts a code from the core permission catalogue', () => {
    const orders = entry({
      id: 'orders',
      settings: {
        moduleCode: 'orders',
        groups: [],
        settings: [
          {
            code: 'orders.example',
            name: 'Example',
            valueType: 'string',
            defaultValue: '',
            readPermission: 'orders:read',
            writePermission: 'orders:write',
          },
        ],
      },
    });
    expect(() => assertSettingPermissionsKnown([orders])).not.toThrow();
  });

  it('refuses a code no manifest and no core catalogue row declares, naming it', () => {
    const typo = entry({
      id: 'tasks',
      permissions: [{ code: 'tasks:read', label: 'View tasks' }],
      settings: {
        moduleCode: 'tasks',
        groups: [],
        settings: [
          {
            code: 'tasks.time_zone',
            name: 'Time zone',
            valueType: 'string',
            defaultValue: 'UTC',
            readPermission: 'tasks:read',
            writePermission: 'tasks:configur',
          },
        ],
      },
    });
    expect(() => assertSettingPermissionsKnown([crm, typo])).toThrow(UnknownSettingPermission);
    expect(() => assertSettingPermissionsKnown([crm, typo])).toThrow(
      /tasks\.time_zone.*writePermission.*tasks:configur/,
    );
  });

  it('accepts a code another module declares', () => {
    const borrower = entry({
      id: 'borrower',
      settings: {
        moduleCode: 'borrower',
        groups: [],
        settings: [
          {
            code: 'borrower.example',
            name: 'Example',
            valueType: 'string',
            defaultValue: '',
            writePermission: 'crm:configure',
          },
        ],
      },
    });
    expect(() => assertSettingPermissionsKnown([crm, borrower])).not.toThrow();
  });
});

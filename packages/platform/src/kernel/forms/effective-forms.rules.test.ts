import { describe, expect, it } from 'vitest';
import { EffectiveFieldSchema, hookableAction, type FieldOverride, type ModuleOrigin } from '@endora-commerce/contracts';
import { computeEffectiveForms } from './effective-forms.js';
import { sealForms } from './seal.js';

/**
 * Issue #2030 (owner ruling A / A / A, `contracts/field-rules.md` §1, §6): the
 * effective forms serve every pattern and every format in force on a field as
 * a list, each held on its own — never one expression joined from several
 * modules' sources. The single `pattern` / `format` stay one release,
 * deprecated, filled only when exactly one is in force.
 */

const OWNER = 'widgets';
const UPDATE = hookableAction<unknown>('widget.update', 'widget', ['beforeCommit']);

function served(overrides: readonly { moduleId: string; override: Omit<FieldOverride, 'reason'> }[], isPresent: (moduleId: string) => boolean = () => true) {
  const modules = [...new Set(overrides.map((entry) => entry.moduleId))];
  const origins: Record<string, ModuleOrigin> = { [OWNER]: 'core' };
  const moduleDependencies: Record<string, readonly string[]> = { [OWNER]: [] };
  for (const id of modules) {
    origins[id] = 'deployment';
    moduleDependencies[id] = [OWNER];
  }
  const sealed = sealForms({
    fieldSets: [{ moduleId: OWNER, set: { id: 'widget', ownerModuleId: OWNER, fields: [{ key: 'code', type: 'string', required: false, accepts: ['validation'] }] } }],
    adminForms: [{ moduleId: OWNER, form: { id: 'widget.edit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['code'] }] } }],
    formOverrides: overrides.map(({ moduleId, override }) => ({ moduleId, override: { ...override, reason: 'Because.' } as FieldOverride })),
    inputControls: [],
    hookableActions: [{ moduleId: OWNER, action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] }],
    moduleDependencies,
    permissionCodes: [],
    origins,
    installedPackageNames: {},
    writers: [{ moduleId: OWNER, set: { id: 'widget', ownerModuleId: OWNER, fields: [] }, writers: [{ on: UPDATE, mode: 'update', writes: ['code'], project: () => ({ after: {}, changed: [] }) }] }],
    formats: [{ moduleId: 'acme', id: 'acme.corp_domain', validate: (value) => value.endsWith('@acme.example') }],
  });
  const field = computeEffectiveForms(sealed, isPresent, []).forms[0]!.fields[0]!;
  expect(EffectiveFieldSchema.safeParse(field).success).toBe(true);
  return field.validation;
}

const BACKREFERENCE = '^(\\d)\\1$';
const LETTERS = '^([a-z])\\1';

describe('effective forms — patterns (#2030)', () => {
  it('serves each module’s pattern unjoined, in module order', () => {
    const validation = served([
      { moduleId: 'acme_two', override: { target: 'widget.code', validation: { pattern: LETTERS } } },
      { moduleId: 'acme', override: { target: 'widget.code', validation: { pattern: BACKREFERENCE } } },
    ]);
    expect(validation?.patterns).toEqual([BACKREFERENCE, LETTERS]);
    expect(validation).not.toHaveProperty('pattern');
  });

  it('serves two patterns that share a group name, each compiling on its own', () => {
    const validation = served([
      { moduleId: 'acme', override: { target: 'widget.code', validation: { pattern: '^(?<code>[A-Z]{2})' } } },
      { moduleId: 'acme_two', override: { target: 'widget.code', validation: { pattern: '(?<code>\\d{2})$' } } },
    ]);
    expect(validation?.patterns).toHaveLength(2);
    for (const pattern of validation!.patterns!) expect(() => new RegExp(pattern, 'u')).not.toThrow();
  });

  it('fills the deprecated pattern from the one pattern in force, and drops it with its module', () => {
    const overrides = [
      { moduleId: 'acme', override: { target: 'widget.code', validation: { pattern: BACKREFERENCE } } },
      { moduleId: 'acme_two', override: { target: 'widget.code', validation: { pattern: LETTERS } } },
    ];
    const validation = served(overrides, (moduleId) => moduleId !== 'acme_two');
    expect(validation).toMatchObject({ patterns: [BACKREFERENCE], pattern: BACKREFERENCE });
  });

  it('serves no list when no pattern is in force', () => {
    const validation = served([{ moduleId: 'acme', override: { target: 'widget.code', validation: { maxLength: 5 } } }]);
    expect(validation).toEqual({ maxLength: 5 });
  });
});

describe('effective forms — formats (#2030)', () => {
  it('serves a platform format and a module format on one field, both', () => {
    const validation = served([
      { moduleId: 'acme', override: { target: 'widget.code', validation: { format: 'acme.corp_domain' } } },
      { moduleId: 'acme_two', override: { target: 'widget.code', validation: { format: 'email' } } },
    ]);
    expect(validation?.formats).toEqual(['acme.corp_domain', 'email']);
    expect(validation).not.toHaveProperty('format');
  });

  it('fills the deprecated format from the one format in force', () => {
    const validation = served([{ moduleId: 'acme_two', override: { target: 'widget.code', validation: { format: 'email' } } }]);
    expect(validation).toMatchObject({ formats: ['email'], format: 'email' });
  });

  it('serves one format two modules both name once', () => {
    const validation = served([
      { moduleId: 'acme', override: { target: 'widget.code', validation: { format: 'email' } } },
      { moduleId: 'acme_two', override: { target: 'widget.code', validation: { format: 'email' } } },
    ]);
    expect(validation).toMatchObject({ formats: ['email'], format: 'email' });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';

const captured = vi.hoisted(() => ({ reservedNames: [] as string[][] }));

vi.mock('../commands/organization-role-create.command.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/organization-role-create.command.js')>()),
  makeCreateOrganizationRoleCommand: (deps: { reservedNames: readonly string[] }) => {
    captured.reservedNames.push([...deps.reservedNames]);
    return { action: 'organization_role.create' };
  },
}));

import { OrganizationRoleService, type OrganizationRoleServiceDeps } from './organization-role-service.js';

/**
 * Issue #2605 — a custom role may not take a predefined role's name in **any** language enabled on
 * the Languages screen, not only English and Polish: with German enabled, `Mitglied` is refused as
 * `Member` and `Członek` are. The names are read from this module's bundle, so an override from the
 * Translations screen is the name reserved.
 */

const ORGANIZATION_ID = '00000000-0000-4000-8000-00000000a001';

const NAMES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  en: { administrator: 'Administrator', member: 'Member' },
  pl: { administrator: 'Administrator', member: 'Członek' },
  de: { administrator: 'Verwalter', member: 'Mitglied' },
  fr: { administrator: 'Administrateur', member: 'Membre' },
};

class Stop extends Error {}

function service(): OrganizationRoleService {
  const deps: OrganizationRoleServiceDeps = {
    emFactory: () => ({ findOne: async () => ({ id: ORGANIZATION_ID, isPersonal: false }) }) as never,
    commandBus: {
      run: async () => {
        throw new Stop('the command is not this test’s subject');
      },
    },
    cache: { dropAndAnnounce: async () => undefined },
    catalogue: {} as never,
    permissions: {} as never,
    customerAccountRead: {} as never,
    customerAccountRoles: {} as never,
    translate: async (moduleId, key, language) => {
      const kind = /^organizationRoles\.(administrator|member)\.name$/.exec(key)?.[1];
      return (kind && NAMES[language]?.[kind]) ?? `${moduleId}.${key}`;
    },
  };
  return new OrganizationRoleService(deps);
}

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
  captured.reservedNames.length = 0;
});

async function reservedOnCreate(): Promise<string[]> {
  await expect(
    service().create(ORGANIZATION_ID, { name: 'Buyers', permissions: [] } as never, 'en'),
  ).rejects.toBeInstanceOf(Stop);
  expect(captured.reservedNames).toHaveLength(1);
  return captured.reservedNames[0]!;
}

describe('OrganizationRoleService — reserved role names', () => {
  it('reserves the predefined names in every enabled language', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const reserved = await reservedOnCreate();
    expect(reserved).toEqual(expect.arrayContaining(['Administrator', 'Member', 'Członek', 'Verwalter', 'Mitglied']));
  });

  it('does not reserve the names of a language that is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const reserved = await reservedOnCreate();
    expect(reserved).not.toContain('Membre');
    expect(reserved).not.toContain('Administrateur');
  });

  it('reserves the shipped languages’ names with no provider registered', async () => {
    const reserved = await reservedOnCreate();
    expect([...reserved].sort()).toEqual(['Administrator', 'Członek', 'Member']);
  });
});

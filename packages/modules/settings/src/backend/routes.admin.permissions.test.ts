import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES, type SettingDto, type SettingsListResponse } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory, Setting, SettingGroup } from '@endora-commerce/platform/kernel';
import { registerSettingsAdminRoutes } from './routes.admin.js';
import type { SettingsAdminService } from './services/settings-admin.service.js';

/**
 * The generic settings routes respect the owning module's permissions.
 *
 * - A `hidden` setting is managed only through its owning module's own surface,
 *   so `GET /:code`, `PUT /:code/value` and `DELETE /:code/values` answer 404 for
 *   it, as the list already leaves it out.
 * - A setting whose manifest declares `readPermission` / `writePermission` needs
 *   that code **in addition to** `settings:read` / `settings:write`. In the list,
 *   a setting the caller may not read is left out, and one the caller may not
 *   change is returned with `editable: false` and the code it is missing.
 *
 * A bare Fastify instance, with a guard that reads the caller's codes from a
 * header, so what is asserted is the decision the routes make; the platform's
 * envelope around a refusal is the contract suite's.
 */

const VERSION = '2026-12-01T00:00:00.000Z';
const PERMISSIONS_HEADER = 'x-test-permissions';

const requireAdmin: RequireAdminFactory = (permission?: string) => async (request) => {
  const held = String(request.headers[PERMISSIONS_HEADER] ?? '')
    .split(',')
    .map((code) => code.trim())
    .filter(Boolean);
  if (permission !== undefined && !held.includes(permission)) {
    throw new HttpError(403, ERROR_CODES.FORBIDDEN, `Missing permission: ${permission}.`);
  }
};

interface FakeSetting {
  code: string;
  ownerModule: string;
  valueType: string;
  hidden: boolean;
  readPermission?: string;
  writePermission?: string;
}

const SETTINGS: FakeSetting[] = [
  { code: 'shop.name', ownerModule: 'settings', valueType: 'string', hidden: false },
  { code: 'pwa.theme_color', ownerModule: 'pwa', valueType: 'string', hidden: true },
  {
    code: 'crm.board_card_fields',
    ownerModule: 'crm',
    valueType: 'json',
    hidden: false,
    readPermission: 'crm:read',
    writePermission: 'crm:configure',
  },
  {
    code: 'search.llm.enabled',
    ownerModule: 'search',
    valueType: 'boolean',
    hidden: false,
    writePermission: 'search:write',
  },
];

function entityOf(fake: FakeSetting): Setting {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    code: fake.code,
    name: fake.code,
    description: null,
    valueType: fake.valueType,
    ownerModule: fake.ownerModule,
    salesChannels: { getItems: () => [] },
    enumOptions: null,
    configurationType: null,
    multiline: false,
    defaultValue: null,
    globalValue: null,
    hidden: fake.hidden,
    updatedAt: new Date(VERSION),
  } as unknown as Setting;
}

const group = {
  id: '00000000-0000-4000-8000-0000000000aa',
  code: 'general',
  name: 'General',
  isSystemProtected: true,
  ownerModule: 'settings',
  salesChannels: { getItems: () => [] },
  updatedAt: new Date(VERSION),
} as unknown as SettingGroup;

function notRegistered(code: string): HttpError {
  return new HttpError(404, ERROR_CODES.SETTING_NOT_REGISTERED, `Setting "${code}" is not registered.`);
}

function fakeService() {
  const find = (code: string): FakeSetting | undefined => SETTINGS.find((s) => s.code === code);
  const detail = async (code: string) => {
    const fake = find(code);
    if (!fake) throw notRegistered(code);
    return { setting: entityOf(fake), values: [], version: VERSION, editable: true, activationControl: false };
  };
  const written = async (code: string) => {
    const fake = find(code);
    if (!fake) throw notRegistered(code);
    return { setting: entityOf(fake), affectedChannelIds: [], newVersion: VERSION };
  };
  return {
    listGroups: vi.fn(async () => ({
      groups: [
        {
          group,
          // The service already leaves a hidden setting out of the list.
          settings: SETTINGS.filter((s) => !s.hidden).map((s) => ({
            setting: entityOf(s),
            values: [],
            editable: true,
            activationControl: false,
          })),
        },
      ],
    })),
    getSettingByCode: vi.fn(detail),
    findSettingVisibility: vi.fn(async (code: string) => {
      const fake = find(code);
      return fake ? { hidden: fake.hidden } : null;
    }),
    setValueForAllChannels: vi.fn(async (code: string) => written(code)),
    setValueForSubset: vi.fn(async (code: string) => written(code)),
    resetValues: vi.fn(async (code: string) => ({
      ...(await written(code)),
      resetChannelIds: [],
      globalValueCleared: false,
    })),
    computeSettingVersion: vi.fn(() => VERSION),
  };
}

let app: FastifyInstance | undefined;
let service: ReturnType<typeof fakeService>;

async function build(): Promise<FastifyInstance> {
  service = fakeService();
  app = Fastify();
  // The platform's error envelope decorates every request with its response
  // language; the value write reads it (issue #2602).
  app.decorateRequest('responseLanguage', async () => 'en');
  await registerSettingsAdminRoutes(app, {
    adminService: service as unknown as SettingsAdminService,
    requireAdmin,
    permissionDeclarations: {
      forCode: (code: string) => {
        const fake = SETTINGS.find((s) => s.code === code);
        return {
          ...(fake?.readPermission ? { readPermission: fake.readPermission } : {}),
          ...(fake?.writePermission ? { writePermission: fake.writePermission } : {}),
        };
      },
    },
  });
  return app;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

const as = (...codes: string[]) => ({ [PERMISSIONS_HEADER]: codes.join(',') });

const detailUrl = (code: string) => `/api/v1/admin/settings/${encodeURIComponent(code)}`;
const valueUrl = (code: string) => `${detailUrl(code)}/value`;
const valuesUrl = (code: string) => `${detailUrl(code)}/values`;

describe('hidden settings are not served by the generic routes', () => {
  const both = as('settings:read', 'settings:write');

  it('answers 404 to GET /:code', async () => {
    const server = await build();
    const res = await server.inject({ method: 'GET', url: detailUrl('pwa.theme_color'), headers: both });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe(ERROR_CODES.SETTING_NOT_REGISTERED);
  });

  it('answers 404 to PUT /:code/value and writes nothing', async () => {
    const server = await build();
    const res = await server.inject({
      method: 'PUT',
      url: valueUrl('pwa.theme_color'),
      headers: both,
      payload: { scope: 'all', value: '#123456' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe(ERROR_CODES.SETTING_NOT_REGISTERED);
    expect(service.setValueForAllChannels).not.toHaveBeenCalled();
  });

  it('answers 404 to DELETE /:code/values and resets nothing', async () => {
    const server = await build();
    const res = await server.inject({ method: 'DELETE', url: valuesUrl('pwa.theme_color'), headers: both });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe(ERROR_CODES.SETTING_NOT_REGISTERED);
    expect(service.resetValues).not.toHaveBeenCalled();
  });

  it('still answers 403 before 404 to a caller without settings:write', async () => {
    const server = await build();
    const res = await server.inject({
      method: 'PUT',
      url: valueUrl('pwa.theme_color'),
      headers: as('settings:read'),
      payload: { scope: 'all', value: '#123456' },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("generic settings routes respect the owning module's write permission", () => {
  it('refuses PUT with 403 to a caller holding only settings:write, and writes nothing', async () => {
    const server = await build();
    const res = await server.inject({
      method: 'PUT',
      url: valueUrl('crm.board_card_fields'),
      headers: as('settings:read', 'settings:write', 'crm:read'),
      payload: { scope: 'all', value: [] },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe(ERROR_CODES.FORBIDDEN);
    expect(res.json().message).toContain('crm:configure');
    expect(service.setValueForAllChannels).not.toHaveBeenCalled();
  });

  it('accepts PUT from a caller holding settings:write and the declared code', async () => {
    const server = await build();
    const res = await server.inject({
      method: 'PUT',
      url: valueUrl('crm.board_card_fields'),
      headers: as('settings:write', 'crm:configure'),
      payload: { scope: 'all', value: [] },
    });
    expect(res.statusCode).toBe(200);
    expect(service.setValueForAllChannels).toHaveBeenCalledTimes(1);
  });

  it('refuses a PUT holding only the declared code, without settings:write', async () => {
    const server = await build();
    const res = await server.inject({
      method: 'PUT',
      url: valueUrl('crm.board_card_fields'),
      headers: as('crm:configure'),
      payload: { scope: 'all', value: [] },
    });
    expect(res.statusCode).toBe(403);
    expect(service.setValueForAllChannels).not.toHaveBeenCalled();
  });

  it('refuses DELETE with 403 to a caller holding only settings:write', async () => {
    const server = await build();
    const res = await server.inject({
      method: 'DELETE',
      url: valuesUrl('search.llm.enabled'),
      headers: as('settings:write'),
    });
    expect(res.statusCode).toBe(403);
    expect(service.resetValues).not.toHaveBeenCalled();
  });

  it('accepts DELETE from a caller holding settings:write and the declared code', async () => {
    const server = await build();
    const res = await server.inject({
      method: 'DELETE',
      url: valuesUrl('search.llm.enabled'),
      headers: as('settings:write', 'search:write'),
    });
    expect(res.statusCode).toBe(200);
    expect(service.resetValues).toHaveBeenCalledTimes(1);
  });

  it('leaves an undeclared setting on settings:write alone', async () => {
    const server = await build();
    const res = await server.inject({
      method: 'PUT',
      url: valueUrl('shop.name'),
      headers: as('settings:write'),
      payload: { scope: 'all', value: 'Shop' },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("generic settings routes respect the owning module's read permission", () => {
  it('refuses GET /:code with 403 to a caller holding only settings:read', async () => {
    const server = await build();
    const res = await server.inject({
      method: 'GET',
      url: detailUrl('crm.board_card_fields'),
      headers: as('settings:read'),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toContain('crm:read');
  });

  it('serves GET /:code read-only to a caller who may read but not change it', async () => {
    const server = await build();
    const res = await server.inject({
      method: 'GET',
      url: detailUrl('crm.board_card_fields'),
      headers: as('settings:read', 'crm:read'),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as SettingDto;
    expect(body.editable).toBe(false);
    expect(body.missingWritePermission).toBe('crm:configure');
  });

  it('serves GET /:code editable to a caller holding both declared codes', async () => {
    const server = await build();
    const res = await server.inject({
      method: 'GET',
      url: detailUrl('crm.board_card_fields'),
      headers: as('settings:read', 'crm:read', 'crm:configure'),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as SettingDto;
    expect(body.editable).toBe(true);
    expect(body.missingWritePermission).toBeUndefined();
  });

  it('serves a setting that declares only a write permission on settings:read, read-only', async () => {
    const server = await build();
    const res = await server.inject({
      method: 'GET',
      url: detailUrl('search.llm.enabled'),
      headers: as('settings:read'),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as SettingDto;
    expect(body.editable).toBe(false);
    expect(body.missingWritePermission).toBe('search:write');
  });
});

describe('the list applies the declared permissions per setting', () => {
  async function list(...codes: string[]): Promise<Map<string, SettingDto>> {
    const server = await build();
    const res = await server.inject({ method: 'GET', url: '/api/v1/admin/settings', headers: as(...codes) });
    expect(res.statusCode).toBe(200);
    const body = res.json() as SettingsListResponse;
    return new Map(body.groups.flatMap((g) => g.settings).map((s) => [s.code, s]));
  }

  it('leaves out a setting whose read permission the caller lacks', async () => {
    const rows = await list('settings:read');
    expect(rows.has('crm.board_card_fields')).toBe(false);
    expect(rows.has('shop.name')).toBe(true);
  });

  it('marks a setting whose write permission the caller lacks as not editable', async () => {
    const rows = await list('settings:read', 'crm:read');
    expect(rows.get('crm.board_card_fields')).toMatchObject({
      editable: false,
      missingWritePermission: 'crm:configure',
    });
    expect(rows.get('search.llm.enabled')).toMatchObject({
      editable: false,
      missingWritePermission: 'search:write',
    });
    expect(rows.get('shop.name')?.editable).toBe(true);
    expect(rows.get('shop.name')?.missingWritePermission).toBeUndefined();
  });

  it('returns every row editable to a caller holding every declared code', async () => {
    const rows = await list('settings:read', 'crm:read', 'crm:configure', 'search:write');
    for (const code of ['shop.name', 'crm.board_card_fields', 'search.llm.enabled']) {
      expect(rows.get(code)?.editable, code).toBe(true);
    }
  });
});

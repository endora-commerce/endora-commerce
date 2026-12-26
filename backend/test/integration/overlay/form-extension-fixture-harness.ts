import { expect } from 'vitest';
import { EffectiveFormsResponseSchema, type EffectiveFormsResponse } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';

import { FORM_EXTENSION_FIXTURE_ID } from '../../../src/apps/example/modules/form_extension_fixture/manifest.js';
import { deploymentDatabase, type DeploymentDatabase } from '../../helpers/deployment-database.js';
import { uniqueNip } from '../../helpers/polish-tax-id.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * What the `form_extension_fixture` test files share (`specs/193-admin-form-extensions/`
 * WP-G: T072, T073, T074, T109; and issue #2103's writePermission contract test).
 *
 * The fixture owns a side table on `organizations`, so each file runs the
 * server on the `example` deployment's own database, selected **in-process**
 * before the ORM opens, as `overlay-notes-fixture-off-state.test.ts` sets out:
 * the run's database is bare core and has no such table.
 *
 * The fixture **ships off** (its manifest says why), while this harness starts
 * every composed module activated whatever its default. So each file states the
 * state it needs through the activation endpoint, the presence path an operator
 * has, rather than relying on either default.
 */
export const DEPLOYMENT = 'example';
export const FIXTURE = FORM_EXTENSION_FIXTURE_ID;
export const ADMIN = { b2b_session: 'stub-admin-session' } as const;

export interface FixtureServer {
  readonly h: BackendServerHandle;
  readonly close: () => Promise<void>;
}

/** The server on the deployment's own database, with the deployment selected in-process. */
export async function bootOnDeploymentDatabase(): Promise<FixtureServer> {
  const database: DeploymentDatabase = await deploymentDatabase(DEPLOYMENT);
  const restore: Record<string, string | undefined> = {};
  for (const name of ['DEPLOYMENT', 'DATABASE_URL']) restore[name] = process.env[name];
  process.env['DEPLOYMENT'] = DEPLOYMENT;
  process.env['DATABASE_URL'] = database.url;
  let h: BackendServerHandle | undefined;
  const close = async (): Promise<void> => {
    if (h) await teardownBackendServer(h);
    for (const [name, value] of Object.entries(restore)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await database.drop();
  };
  try {
    h = await setupBackendServer({ deployment: DEPLOYMENT });
  } catch (error) {
    await close();
    throw error;
  }
  return { h, close };
}

/** Switch a module on or off on the operator axis, through the endpoint an operator uses. */
export async function setActive(h: BackendServerHandle, moduleId: string, active: boolean): Promise<void> {
  const res = await h.app.inject({
    method: 'POST',
    url: `/api/v1/admin/modules/${moduleId}/activation`,
    cookies: ADMIN,
    payload: { active },
  });
  expect(res.statusCode, `${active ? 'activating' : 'deactivating'} ${moduleId}: ${res.body}`).toBe(200);
}

/** A sales channel of this file's own, for the Organizations it creates. */
export async function createSalesChannel(h: BackendServerHandle, code: string): Promise<string> {
  const em = h.em().fork();
  const channel = em.create(SalesChannel, {
    code,
    name: { en: code },
    defaultLanguage: 'en',
    languages: ['en'],
    defaultCurrency: 'PLN',
    currencies: ['PLN'],
  });
  await em.persist(channel).flush();
  return channel.id;
}

/** `GET /api/v1/admin/effective-forms`, as the admin's provider reads it. */
export async function effectiveForms(h: BackendServerHandle): Promise<EffectiveFormsResponse> {
  const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/effective-forms', cookies: ADMIN });
  expect(res.statusCode, res.body).toBe(200);
  return EffectiveFormsResponseSchema.parse(res.json());
}

export function effectiveForm(response: EffectiveFormsResponse, formId: string): EffectiveFormsResponse['forms'][number] {
  const form = response.forms.find((candidate) => candidate.id === formId);
  if (form === undefined) throw new Error(`the effective forms serve no '${formId}'`);
  return form;
}

/** A thrown write's status and code, for a port call that must be refused. */
export async function refusalOf(promise: Promise<unknown>): Promise<{ statusCode: number; code: string; details: unknown }> {
  try {
    await promise;
  } catch (error) {
    const e = error as { statusCode?: number; code?: string; details?: unknown };
    return { statusCode: e.statusCode ?? 0, code: e.code ?? String(error), details: e.details };
  }
  throw new Error('expected the write to be refused');
}

/**
 * A tax ID unique to this run: `PL` and a checksum-valid NIP (issue #3292 — the writes these tests
 * make refuse a Polish id whose check digit does not match).
 */
export function taxIdFactory(): () => string {
  return () => `PL${uniqueNip()}`;
}

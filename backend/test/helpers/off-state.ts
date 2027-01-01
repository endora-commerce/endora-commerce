import { expect } from 'vitest';
import type { InjectOptions } from 'fastify';
import { effectiveState } from '../../src/kernel/lifecycle/effective-state.js';
import { registryCache } from '../../src/kernel/lifecycle/registry-cache.js';
import { REGISTERED_MANIFESTS } from '../../src/lifecycle/registered-manifests.js';

/**
 * Shared off-state harness — feature 073, FR-052 / Constitution XVII.
 *
 * Every module ships a test proving that while it is off it is absent from
 * every surface, that its configuration is not editable, and that switching it
 * back on restores everything. That is ~66 tests, so the shape of *this* file
 * decides whether the suite survives them.
 *
 * Two rules follow from that, and neither is negotiable:
 *
 *  1. **It never boots a server.** It flips state against the one the caller
 *     already has, through `registryCache.__setEnabledForTesting`, which
 *     touches neither Redis nor the database. 555 of 908 backend test files
 *     already call `setupBackendServer()` under vitest 2's `singleFork`, and the
 *     measured baseline reaches PostgreSQL's `max_connections` partway through
 *     the run (`specs/073-lifecycle-gating-completion/baseline.md`). There is
 *     no headroom to spend.
 *  2. **It drives both axes.** A module that is *platform-available but
 *     deactivated* is the case an operator actually creates, and until this
 *     feature no seam could even see it. Asserting only the platform axis
 *     would pass on code that ignores activation entirely.
 *
 * Rule 2 has one exception since feature 074, and it is asserted rather than
 * skipped. A module that declares itself `nonDeactivatable` has no operator
 * axis to drive: `effectiveState` forces it activated whatever the activation
 * map holds, so seeding a deactivation would leave the module **present** and
 * every assertion under it would be measuring the module switched on. The
 * harness therefore proves the door is shut — the module stays present under a
 * seeded deactivation — and then drives the platform axis, which a deployment
 * that never installs the module still reaches. A caller gets that behaviour
 * from the manifest; there is no flag to pass and no way to ask for the wrong
 * one.
 *
 * The caller declares the surfaces; the harness refuses to run against an
 * empty declaration, so an off-state test cannot pass vacuously.
 */

/**
 * Which axis is being driven off. Both produce absence; they are not
 * interchangeable, because a `nonDeactivatable` module has no off state on the
 * operator axis at all.
 */
export type OffStateAxis = 'deactivated' | 'platform-unavailable';

/**
 * Run `body` with `moduleId` genuinely off on `axis`, and restore afterwards.
 *
 * The point of this helper is the line in the middle: after the flip it asserts
 * that the module **is** absent, before the body observes anything. Issue #141
 * is what that line is for — four tests seeded an off state that never took and
 * then asserted behaviour a switched-*on* module produces anyway, so all four
 * were green while measuring nothing:
 *
 *  - `{ deactivated: ['admin_users'] }` is inert. The module declares itself
 *    `nonDeactivatable`, so `ModuleEffectiveState` returns `true` for its
 *    operator axis whatever is stored — the seed wrote a value nothing reads.
 *  - an *exemption* test ("this surface keeps answering while its module is
 *    off") asserts the same outcome in both states by construction, so the flip
 *    going inert is invisible to it. The positive control is the only thing
 *    that can tell the two apart.
 *
 * Misuse throws rather than failing an expectation: asking for the operator
 * axis of a module that has none is a wiring mistake in the test, and the
 * message says which axis to use instead.
 */
export async function withModuleOff<T>(
  moduleId: string,
  axis: OffStateAxis,
  body: () => Promise<T> | T,
): Promise<T> {
  const baseline = registryCache.enabledIds();
  if (!baseline.includes(moduleId)) {
    throw new Error(
      `[off-state] "${moduleId}" is not enabled before the test runs, so ` +
        `switching it off proves nothing. Seed the registry cache first.`,
    );
  }
  if (axis === 'deactivated' && registryCache.activationDeclaration(moduleId)?.settingCode === null) {
    throw new Error(
      `[off-state] "${moduleId}" declares itself non-deactivatable, so the ` +
        `operator axis has no off state for it and seeding one changes nothing. ` +
        `Drive the platform axis instead: withModuleOff('${moduleId}', 'platform-unavailable', …).`,
    );
  }

  // Every other module keeps the operator axis it had (#2118): the seam resets
  // activation for whatever `deactivated` does not name, so a flip that passed
  // only `moduleId` switched every deactivated fixture back on, and a response
  // that depends on other modules' presence (`behaviourModules`) then measured
  // that side effect rather than this module's absence.
  const wasDeactivated = baseline.filter((id) => registryCache.activationValue(id) === false);
  const deactivated = wasDeactivated.filter((id) => id !== moduleId);
  if (axis === 'deactivated') {
    registryCache.__setEnabledForTesting(baseline, { deactivated: [...deactivated, moduleId] });
  } else {
    registryCache.__setEnabledForTesting(baseline.filter((id) => id !== moduleId), { deactivated });
  }

  try {
    expect(
      effectiveState.isPresent(moduleId),
      `[off-state:${axis}] "${moduleId}" is still present after the flip — ` +
        `whatever the body asserts, it is not measuring an off module`,
    ).toBe(false);
    if (axis === 'deactivated') {
      // The axes are orthogonal: the case Constitution XVII calls out by name
      // is the one where the platform still offers the module.
      expect(
        effectiveState.presence(moduleId)?.platformAvailable,
        `[off-state:deactivated] "${moduleId}" lost its platform axis too — ` +
          `that is the other case, and it is asserted separately`,
      ).toBe(true);
    }
    return await body();
  } finally {
    registryCache.__setEnabledForTesting(baseline, { deactivated: wasDeactivated });
  }
}

/**
 * What a probed route answers with while its module is on (issue #102).
 *
 *  - `'json'` (the default) — the route speaks JSON, so whatever it answers can
 *    be read for an error envelope, and the on-phases assert only that the
 *    envelope is not `MODULE_DISABLED`.
 *  - `'non-json'` — the route's own answer is XML, CSV, plain text or similar,
 *    as `seo`'s storefront sitemap is. Its body is never parsed while the
 *    module is on; the on-phases instead hold it to answering a body that does
 *    not declare itself JSON, which is the positive control: the refusal is a
 *    JSON envelope, so a route that answers JSON while on is not answering in
 *    its own voice. Off, it is held to the `MODULE_DISABLED` envelope exactly
 *    like every other probe — the platform's refusal is the same whatever the
 *    route would have said.
 */
export type OffStateSuccessBody = 'json' | 'non-json';

/** A request to make while the module is off. A bare string means `GET`. */
export interface OffStateProbe {
  method?: InjectOptions['method'];
  url: string;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
  payload?: unknown;
  /** Defaults to `'json'`. See {@link OffStateSuccessBody}. */
  successBody?: OffStateSuccessBody;
}

export interface OffStateSurfaces {
  /**
   * Routes the module owns — admin and storefront alike. Each must answer the
   * `MODULE_DISABLED` envelope while off and stop doing so once restored.
   * Required and non-empty.
   *
   * `'none'` is for a module that serves no route **yet** — one landing in parts,
   * whose data comes before its API. It is measured, not believed: the served
   * OpenAPI document must hold no path with the module's segment (its id with
   * hyphens), so the declaration fails with the module's first route and has to
   * become a probe list. It needs `adminPresence`, which is then the surface the
   * off state is measured on.
   */
  readonly routes: readonly (string | OffStateProbe)[] | 'none';
  /**
   * The admin presence projection (`GET /api/v1/admin/module-presence`). Give
   * it the admin's session cookies; the module must be reported absent while
   * off and present again after restoration.
   */
  readonly adminPresence?: { readonly cookies: Record<string, string> };
  /**
   * One ordinary (non-activation) setting the module owns. Writing it while
   * the module is off must be refused with `400 MODULE_SETTING_READ_ONLY` —
   * Constitution XVII counts an editable configuration surface as the module
   * still being observable — and the same write must succeed once it is back
   * (the positive control, issue #174), after which the stored value is put
   * back. `value` must therefore be one the setting accepts. The module's
   * own activation control is the single exception and is covered by the
   * activation endpoint's own contract test, not here.
   */
  readonly settingWrite?: {
    readonly code: string;
    readonly value: unknown;
    readonly cookies: Record<string, string>;
  };
}

/**
 * The two surfaces the harness reads. `permissionCatalogueService` is optional
 * only because the harness's own unit test drives a bare `{ app }` fixture;
 * every real caller passes the `BackendServerHandle`, which carries it, so the
 * catalogue sweep runs everywhere it can mean something rather than everywhere
 * somebody remembered to ask for it.
 */
interface ServerLike {
  app: {
    inject(opts: InjectOptions): Promise<{
      statusCode: number;
      headers: Record<string, unknown>;
      body: string;
      json(): { error?: { code?: string } };
    }>;
  };
  permissionCatalogueService?: {
    listAssignable(): ReadonlyArray<{ code: string }>;
    listOwnedCodes(moduleId: string): string[];
  };
}

/**
 * Whether the module's own manifest closes the operator axis (feature 074).
 * Read from the manifest rather than taken as an argument: a caller who could
 * assert the wrong axis would eventually assert the wrong axis.
 */
function isCore(moduleId: string): boolean {
  const activation = REGISTERED_MANIFESTS.find(
    (entry) => entry.manifest.id === moduleId,
  )?.manifest.activation;
  return activation !== undefined && 'nonDeactivatable' in activation;
}

function toInject(probe: string | OffStateProbe): InjectOptions {
  const p: OffStateProbe = typeof probe === 'string' ? { url: probe } : probe;
  return {
    method: p.method ?? 'GET',
    url: p.url,
    ...(p.headers ? { headers: p.headers } : {}),
    ...(p.cookies ? { cookies: p.cookies } : {}),
    ...(p.payload !== undefined ? { payload: p.payload as InjectOptions['payload'] } : {}),
  } as InjectOptions;
}

function successBodyOf(probe: string | OffStateProbe): OffStateSuccessBody {
  return typeof probe === 'string' ? 'json' : (probe.successBody ?? 'json');
}

function label(probe: string | OffStateProbe): string {
  const p: OffStateProbe = typeof probe === 'string' ? { url: probe } : probe;
  return `${p.method ?? 'GET'} ${p.url}`;
}

function probesOf(surfaces: OffStateSurfaces): readonly (string | OffStateProbe)[] {
  return surfaces.routes === 'none' ? [] : surfaces.routes;
}

/** Holds a `routes: 'none'` declaration to the document of what the platform serves. */
async function expectNoRoutesServed(server: ServerLike, moduleId: string, surfaces: OffStateSurfaces): Promise<void> {
  if (!surfaces.adminPresence) {
    throw new Error(
      `[off-state] "${moduleId}" declared no routes and no adminPresence, so there is ` +
        `no surface to measure and the test passes vacuously — give it the admin's cookies.`,
    );
  }
  const res = await server.app.inject({
    method: 'GET',
    url: '/api/v1/_openapi.json',
    cookies: surfaces.adminPresence.cookies,
  });
  const paths = Object.keys((JSON.parse(res.body) as { paths?: Record<string, unknown> }).paths ?? {});
  expect(paths.length, `[off-state] the OpenAPI document must list the platform's routes`).toBeGreaterThan(0);
  const segment = moduleId.replace(/_/g, '-');
  expect(
    paths.filter((path) => path.split('/').includes(segment)),
    `[off-state] "${moduleId}" declares \`routes: 'none'\` and serves these — probe them instead`,
  ).toEqual([]);
}

async function expectRoutesRefused(
  server: ServerLike,
  moduleId: string,
  surfaces: OffStateSurfaces,
  phase: string,
): Promise<void> {
  for (const probe of probesOf(surfaces)) {
    const res = await server.app.inject(toInject(probe));
    expect(
      res.statusCode,
      `[off-state:${phase}] ${label(probe)} should refuse while "${moduleId}" is off`,
    ).toBe(503);
    // Parsed from the raw body rather than through `res.json()`, so a route
    // whose own answer is not JSON (issue #102) fails here on the assertion —
    // "no MODULE_DISABLED envelope" — and not on a parse error that names
    // nothing.
    expect(
      envelopeCodeOf(res.body),
      `[off-state:${phase}] ${label(probe)} should carry the MODULE_DISABLED envelope`,
    ).toBe('MODULE_DISABLED');
    expect(
      res.headers['retry-after'],
      `[off-state:${phase}] ${label(probe)} should tell a client when to come back`,
    ).toBe('60');
  }
}

async function expectRoutesAnswering(
  server: ServerLike,
  moduleId: string,
  surfaces: OffStateSurfaces,
  phase: string,
): Promise<void> {
  for (const probe of probesOf(surfaces)) {
    const res = await server.app.inject(toInject(probe));
    if (successBodyOf(probe) === 'non-json') {
      // Its body is not parsed: an XML or plain-text answer is the route
      // speaking for itself, and a JSON one is not — whatever envelope it
      // carries, it is not the answer this probe declared.
      expect(
        String(res.headers['content-type'] ?? ''),
        `[off-state:${phase}] ${label(probe)} was declared to answer a non-JSON body ` +
          `while "${moduleId}" is on, and answered JSON (${res.statusCode}): ${res.body.slice(0, 200)}`,
      ).not.toMatch(/json/i);
      continue;
    }
    // The route may legitimately answer 401/404/422 for the probe's payload —
    // what it must not do is claim the module is absent.
    expect(
      res.json().error?.code,
      `[off-state:${phase}] ${label(probe)} should not report "${moduleId}" as disabled`,
    ).not.toBe('MODULE_DISABLED');
  }
}

/** The error envelope's code, or `undefined` for a body that is not a JSON envelope. */
function envelopeCodeOf(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { error?: { code?: unknown } } | null;
    const code = parsed?.error?.code;
    return typeof code === 'string' ? code : undefined;
  } catch {
    return undefined;
  }
}

async function expectPresenceReports(
  server: ServerLike,
  moduleId: string,
  surfaces: OffStateSurfaces,
  present: boolean,
  phase: string,
): Promise<void> {
  if (!surfaces.adminPresence) return;
  const res = await server.app.inject({
    method: 'GET',
    url: '/api/v1/admin/module-presence',
    cookies: surfaces.adminPresence.cookies,
  });
  expect(
    res.statusCode,
    `[off-state:${phase}] the admin presence projection must answer`,
  ).toBe(200);
  const body = res.json() as unknown as { modules?: Array<{ id: string; present: boolean }> };
  const entry = body.modules?.find((m) => m.id === moduleId);
  expect(entry, `[off-state:${phase}] "${moduleId}" missing from the presence projection`).toBeDefined();
  expect(
    entry?.present,
    `[off-state:${phase}] the admin must resolve "${moduleId}" as ${present ? 'present' : 'absent'}`,
  ).toBe(present);
}

/**
 * Constitution XVII item 5, on the surface it had never been checked on: a
 * module that is off contributes **no permission** to `/admin-roles`.
 *
 * This is issue #213's obligation, and it is asserted automatically rather than
 * declared per module for the reason the whole file exists — an off-state
 * obligation a caller has to opt into is an off-state obligation half the
 * callers will not opt into. `listOwnedCodes` is read from the catalogue rather
 * than from the manifest, because a module's codes are not all in its manifest:
 * `blog.read`, `orders:write` and thirteen others live in the core
 * `PERMISSION_CATALOGUE`, and a manifest-only sweep would have measured nothing
 * for exactly the modules the defect was reported against.
 *
 * A **shared** code is excluded while it still has a present owner:
 * `integrations:manage` gates both `api_keys` and `webhooks`, and switching one
 * of them off must leave the other's gate grantable. The exclusion is computed
 * from the live presence set rather than listed, so a second owner added later
 * is handled without editing this file.
 *
 * A module that owns no code of its own is skipped, and that is honest rather
 * than vacuous: there is nothing for it to contribute either way.
 */
function expectPermissionCatalogueReflects(
  server: ServerLike,
  moduleId: string,
  grantable: boolean,
  phase: string,
): void {
  const catalogue = server.permissionCatalogueService;
  if (!catalogue) return;
  const ownedByAnotherPresentModule = new Set(
    registryCache
      .enabledIds()
      .filter((id) => id !== moduleId && effectiveState.isPresent(id))
      .flatMap((id) => catalogue.listOwnedCodes(id)),
  );
  const exclusive = catalogue
    .listOwnedCodes(moduleId)
    .filter((code) => !ownedByAnotherPresentModule.has(code));
  if (exclusive.length === 0) return;

  const assignable = new Set(catalogue.listAssignable().map((entry) => entry.code));
  if (grantable) {
    expect(
      exclusive.filter((code) => !assignable.has(code)),
      `[off-state:${phase}] "${moduleId}" owns these codes but /admin-roles does not offer them`,
    ).toEqual([]);
  } else {
    expect(
      exclusive.filter((code) => assignable.has(code)),
      `[off-state:${phase}] "${moduleId}" is off, so /admin-roles must not offer ` +
        `its permission codes (Constitution XVII item 5)`,
    ).toEqual([]);
  }
}

/**
 * What the probe setting held before the harness touched it, so the positive
 * control can put it back. `null` when the module has no `settingWrite`.
 */
interface SettingSnapshot {
  readonly globalValue: unknown;
}

function settingUrl(code: string, tail = ''): string {
  return `/api/v1/admin/settings/${encodeURIComponent(code)}${tail}`;
}

/**
 * Read the probe setting while the module is on, so the positive control can
 * restore it afterwards. A secret setting with a stored value is refused here,
 * before anything is written: its `globalValue` is redacted on every read, so
 * the harness could overwrite it but never put it back.
 */
async function snapshotSetting(
  server: ServerLike,
  moduleId: string,
  surfaces: OffStateSurfaces,
): Promise<SettingSnapshot | null> {
  if (!surfaces.settingWrite) return null;
  const { code, cookies } = surfaces.settingWrite;
  const res = await server.app.inject({ method: 'GET', url: settingUrl(code), cookies });
  expect(
    res.statusCode,
    `[off-state:before] "${code}" must be readable while "${moduleId}" is on: ${JSON.stringify(res.json())}`,
  ).toBe(200);
  const body = res.json() as unknown as {
    ownerModule?: string;
    valueType?: string;
    globalValue?: unknown;
    globalValueIsSet?: boolean;
  };
  if (body.ownerModule !== undefined && body.ownerModule !== moduleId) {
    throw new Error(
      `[off-state] "${code}" is owned by "${body.ownerModule}", not "${moduleId}", so ` +
        `switching "${moduleId}" off says nothing about whether it is editable.`,
    );
  }
  if (body.valueType === 'secret' && body.globalValueIsSet === true) {
    throw new Error(
      `[off-state] "${code}" is a secret setting with a stored value. Its value is ` +
        `redacted on read, so the positive control could not restore it — ` +
        `probe an ordinary setting instead.`,
    );
  }
  return { globalValue: body.globalValue ?? null };
}

/**
 * Constitution XVII — an absent module's configuration is not editable.
 *
 * The body is one `SetValueRequestSchema` accepts (issue #174: without `scope`
 * the route's own parse refused it, so the assertion held whether the module
 * was off or on), and the refusal asserted is the one the settings service
 * gives for an absent owner, not any 4xx.
 */
async function expectSettingWriteRefused(
  server: ServerLike,
  moduleId: string,
  surfaces: OffStateSurfaces,
  phase: string,
): Promise<void> {
  if (!surfaces.settingWrite) return;
  const { code, value, cookies } = surfaces.settingWrite;
  const res = await server.app.inject({
    method: 'PUT',
    url: settingUrl(code, '/value'),
    cookies,
    payload: { scope: 'all', value },
  });
  const body = res.json();
  const detail = JSON.stringify(body);
  expect(
    { status: res.statusCode, code: body.error?.code },
    `[off-state:${phase}] "${code}" must not be editable while "${moduleId}" is off: ${detail}`,
  ).toEqual({ status: 400, code: 'MODULE_SETTING_READ_ONLY' });
}

/**
 * The positive control for `expectSettingWriteRefused`: once the module is back,
 * the very same write succeeds. Without it, a probe refused for any other reason
 * — a bad value, a missing permission, the activation control — reads as the
 * module being absent. The stored value is then put back the way it was found:
 * a value that was never set is reset rather than written, so the setting keeps
 * following its default.
 */
async function expectSettingWriteAccepted(
  server: ServerLike,
  moduleId: string,
  surfaces: OffStateSurfaces,
  snapshot: SettingSnapshot | null,
): Promise<void> {
  if (!surfaces.settingWrite || !snapshot) return;
  const { code, value, cookies } = surfaces.settingWrite;
  const res = await server.app.inject({
    method: 'PUT',
    url: settingUrl(code, '/value'),
    cookies,
    payload: { scope: 'all', value },
  });
  expect(
    res.statusCode,
    `[off-state:restored] "${code}" must be editable again once "${moduleId}" is back — ` +
      `otherwise its refusal while off was not about the module: ${JSON.stringify(res.json())}`,
  ).toBe(200);

  const restore =
    snapshot.globalValue === null
      ? await server.app.inject({ method: 'DELETE', url: settingUrl(code, '/values'), cookies })
      : await server.app.inject({
          method: 'PUT',
          url: settingUrl(code, '/value'),
          cookies,
          payload: { scope: 'all', value: snapshot.globalValue },
        });
  expect(
    restore.statusCode,
    `[off-state:restored] could not put "${code}" back after the positive control: ` +
      JSON.stringify(restore.json()),
  ).toBe(200);
}

/**
 * Assert that `moduleId` is absent on every declared surface while it is off —
 * on **each axis independently** — and fully restored afterwards.
 *
 * The `/admin-roles` permission catalogue is swept on every call and takes no
 * declaration: issue #213 found all 65 modules contributing their codes to it
 * while deactivated, and the reason it went unnoticed is that this harness had
 * never looked at that surface. See `expectPermissionCatalogueReflects`.
 *
 * ```ts
 * await expectModuleAbsent(server, 'pim_ergonode', {
 *   routes: ['/api/v1/admin/pim-ergonode/connection'],
 *   adminPresence: { cookies: ADMIN.cookies },
 * });
 * ```
 *
 * The registry state is restored even if an assertion fails, so one red
 * off-state test cannot cascade into every file that runs after it.
 */
export async function expectModuleAbsent(
  server: ServerLike,
  moduleId: string,
  surfaces: OffStateSurfaces,
): Promise<void> {
  if (surfaces.routes === 'none') {
    await expectNoRoutesServed(server, moduleId, surfaces);
  } else if (surfaces.routes.length === 0) {
    throw new Error(
      `[off-state] "${moduleId}" declared no routes. An off-state test that ` +
        `asserts nothing passes vacuously — list the module's routes.`,
    );
  }
  const baseline = registryCache.enabledIds();
  if (!baseline.includes(moduleId)) {
    throw new Error(
      `[off-state] "${moduleId}" is not enabled before the test runs, so ` +
        `switching it off proves nothing. Seed the registry cache first.`,
    );
  }

  let snapshot: SettingSnapshot | null = null;
  try {
    // Precondition: the module answers to begin with. Without this an
    // always-broken route would read as a successful absence.
    await expectRoutesAnswering(server, moduleId, surfaces, 'before');
    await expectPresenceReports(server, moduleId, surfaces, true, 'before');
    expectPermissionCatalogueReflects(server, moduleId, true, 'before');
    snapshot = await snapshotSetting(server, moduleId, surfaces);

    // Axis 1 — the operator switched it off; the platform still offers it.
    // This is the case Constitution XVII calls out by name.
    if (isCore(moduleId)) {
      // …except that this module declares itself non-deactivatable, so seeding
      // an activation value does nothing and the assertion worth making is that
      // it does nothing. Anything else here would be a green measured with the
      // module running. `withModuleOff` refuses this axis for a core module by
      // design (issue #141), so the seeding stays inline — the point is that the
      // flip is inert, which is precisely what the helper will not let a caller
      // assume elsewhere.
      registryCache.__setEnabledForTesting(baseline, { deactivated: [moduleId] });
      expect(
        effectiveState.isPresent(moduleId),
        `[off-state:deactivated] "${moduleId}" declares itself non-deactivatable, so no ` +
          `seeded activation value may make it absent`,
      ).toBe(true);
      await expectRoutesAnswering(server, moduleId, surfaces, 'deactivated');
      expectPermissionCatalogueReflects(server, moduleId, true, 'deactivated');
      registryCache.__setEnabledForTesting(baseline);
    } else {
      // `withModuleOff` asserts the flip actually took before anything observes
      // a surface (issue #141), and restores in its own `finally`.
      await withModuleOff(moduleId, 'deactivated', async () => {
        await expectRoutesRefused(server, moduleId, surfaces, 'deactivated');
        await expectPresenceReports(server, moduleId, surfaces, false, 'deactivated');
        await expectSettingWriteRefused(server, moduleId, surfaces, 'deactivated');
        expectPermissionCatalogueReflects(server, moduleId, false, 'deactivated');
      });
    }

    // Axis 2 — the deployment does not offer it at all. This one holds for every
    // module, `nonDeactivatable` included: that declaration binds the operator
    // axis, not the platform's.
    await withModuleOff(moduleId, 'platform-unavailable', async () => {
      await expectRoutesRefused(server, moduleId, surfaces, 'platform-unavailable');
      await expectPresenceReports(server, moduleId, surfaces, false, 'platform-unavailable');
      await expectSettingWriteRefused(server, moduleId, surfaces, 'platform-unavailable');
      expectPermissionCatalogueReflects(server, moduleId, false, 'platform-unavailable');
    });
  } finally {
    registryCache.__setEnabledForTesting(baseline);
  }

  // Off is non-destructive and reversible: everything answers again.
  await expectRoutesAnswering(server, moduleId, surfaces, 'restored');
  await expectPresenceReports(server, moduleId, surfaces, true, 'restored');
  expectPermissionCatalogueReflects(server, moduleId, true, 'restored');
  await expectSettingWriteAccepted(server, moduleId, surfaces, snapshot);
}

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import { registerErrorEnvelope } from '@endora-commerce/platform/composition';
import { SetValueRequestSchema } from '@endora-commerce/contracts';
import { defineModuleRoutes } from '../../../src/kernel/lifecycle/plugin-helpers.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { effectiveState } from '../../../src/kernel/lifecycle/effective-state.js';
import { expectModuleAbsent, withModuleOff } from '../../helpers/off-state.js';
import { activationDeclarationsFrom } from '@endora-commerce/platform/composition';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';

/**
 * The off-state harness is about to be used by ~66 modules, so it gets its own
 * test — including the case that matters most: it must **fail** against a
 * module that ignores the gate. A harness that cannot go red is worse than no
 * harness, because every conversion after it would report a green vacuously.
 *
 * Deliberately a unit test over a bare Fastify app: no `setupBackendServer`,
 * no database, no Redis. That is the same budget discipline the harness itself
 * exists to enforce.
 */

const GATED = 'fixture_gated';
const UNGATED = 'fixture_ungated';
/**
 * A real module that declares itself non-deactivatable (feature 074). Named
 * rather than invented, because the branch it exercises is selected from
 * `REGISTERED_MANIFESTS`: a fixture id would take the ordinary path and the
 * case would assert nothing.
 */
const CORE = 'audit_logs';

describe('expectModuleAbsent', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    registerErrorEnvelope(app);
    const gated = defineModuleRoutes(GATED, async (scoped) => {
      scoped.get('/api/v1/admin/fixture-gated/ping', async () => ({ ok: true }));
    });
    await gated(app);
    const core = defineModuleRoutes(CORE, async (scoped) => {
      scoped.get('/api/v1/admin/fixture-core/ping', async () => ({ ok: true }));
    });
    await core(app);
    // The real activation declarations, which a booted server loads before the
    // first module registers. Without them `effectiveState` cannot tell a core
    // module from an unconverted one, and the core branch below would assert
    // the opposite of what it says.
    registryCache.setActivationDeclarations(
      activationDeclarationsFrom(REGISTERED_MANIFESTS.map((entry) => entry.manifest)),
    );
    // The failure mode the ratchet exists to catch: a module that registers
    // its routes outside the wrapper.
    app.get('/api/v1/admin/fixture-ungated/ping', async () => ({ ok: true }));
    await app.ready();
  });

  afterEach(() => {
    registryCache.__setEnabledForTesting([]);
  });

  afterAll(async () => {
    // Put the singleton back the way this file found it: an empty declaration
    // set is what a unit file that never booted a server expects.
    registryCache.setActivationDeclarations([]);
    await app.close();
  });

  it('passes for a module gated at the route-registration seam', async () => {
    registryCache.__setEnabledForTesting([GATED, UNGATED]);
    await expectModuleAbsent({ app }, GATED, {
      routes: ['/api/v1/admin/fixture-gated/ping'],
    });
  });

  it('fails for a module whose routes bypass the wrapper', async () => {
    registryCache.__setEnabledForTesting([GATED, UNGATED]);
    await expect(
      expectModuleAbsent({ app }, UNGATED, {
        routes: ['/api/v1/admin/fixture-ungated/ping'],
      }),
    ).rejects.toThrow(/should refuse while "fixture_ungated" is off/);
  });

  it('restores the registry state even when an assertion fails', async () => {
    registryCache.__setEnabledForTesting([GATED, UNGATED]);
    await expect(
      expectModuleAbsent({ app }, UNGATED, {
        routes: ['/api/v1/admin/fixture-ungated/ping'],
      }),
    ).rejects.toThrow();
    expect(registryCache.enabledIds()).toEqual([GATED, UNGATED]);
    const res = await app.inject({ method: 'GET', url: '/api/v1/admin/fixture-gated/ping' });
    expect(res.statusCode).toBe(200);
  });

  it('refuses an empty surface declaration rather than passing vacuously', async () => {
    registryCache.__setEnabledForTesting([GATED]);
    await expect(expectModuleAbsent({ app }, GATED, { routes: [] })).rejects.toThrow(
      /passes vacuously/,
    );
  });

  describe("a module that declares `routes: 'none'`", () => {
    /** The two platform surfaces the declaration is measured on, answered for {@link GATED}. */
    const serving = (paths: string[], present = () => effectiveState.isPresent(GATED)) => ({
      app: {
        inject: async (request: { url?: unknown }) => {
          const body =
            request.url === '/api/v1/_openapi.json'
              ? { paths: Object.fromEntries(paths.map((path) => [path, {}])) }
              : { modules: [{ id: GATED, present: present() }] };
          return { statusCode: 200, headers: {}, body: JSON.stringify(body), json: () => body as never };
        },
      },
    });
    const declared = { routes: 'none', adminPresence: { cookies: {} } } as const;

    it('is measured on the presence projection', async () => {
      registryCache.__setEnabledForTesting([GATED]);
      await expectModuleAbsent(serving(['/api/v1/other']), GATED, declared);
      await expect(expectModuleAbsent(serving(['/api/v1/other'], () => true), GATED, declared)).rejects.toThrow(
        /must resolve "fixture_gated" as absent/,
      );
    });

    it('fails once the module serves a route, and against a document that lists none at all', async () => {
      registryCache.__setEnabledForTesting([GATED]);
      await expect(
        expectModuleAbsent(serving(['/api/v1/admin/fixture-gated/{id}']), GATED, declared),
      ).rejects.toThrow(/probe them instead/);
      await expect(expectModuleAbsent(serving([]), GATED, declared)).rejects.toThrow(/must list the platform's routes/);
    });

    it('is refused without a presence projection to measure', async () => {
      registryCache.__setEnabledForTesting([GATED]);
      await expect(expectModuleAbsent(serving(['/api/v1/other']), GATED, { routes: 'none' })).rejects.toThrow(
        /passes vacuously/,
      );
    });
  });

  it('refuses to run against a module that was never on', async () => {
    registryCache.__setEnabledForTesting([]);
    await expect(
      expectModuleAbsent({ app }, GATED, { routes: ['/api/v1/admin/fixture-gated/ping'] }),
    ).rejects.toThrow(/not enabled before the test runs/);
  });

  it('proves the operator axis is shut for a core module instead of measuring it off', async () => {
    // Feature 074. Seeding a deactivation for a `nonDeactivatable` module leaves
    // it present, so the ordinary path would have asserted a 503 that could
    // never come — and if the harness had simply skipped the axis, the platform
    // half would still have to run. It does both: the closed door is asserted,
    // then the axis a deployment can still reach is driven.
    registryCache.__setEnabledForTesting([GATED, UNGATED, CORE]);
    await expectModuleAbsent({ app }, CORE, {
      routes: ['/api/v1/admin/fixture-core/ping'],
    });
  });

  it('still fails for a core module whose platform axis is not gated', async () => {
    // The core branch must not become a way to pass without a seam. The
    // ungated route is registered outside the wrapper, so the platform half
    // catches it exactly as it does for an ordinary module.
    registryCache.__setEnabledForTesting([GATED, UNGATED, CORE]);
    await expect(
      expectModuleAbsent({ app }, CORE, {
        routes: ['/api/v1/admin/fixture-ungated/ping'],
      }),
    ).rejects.toThrow(/platform-unavailable/);
  });

  it('exercises the deactivated-while-platform-available axis, not just the platform one', async () => {
    // A seam that resolved the platform axis alone would pass the second half
    // of the harness and fail here — which is exactly what T017 changed.
    registryCache.__setEnabledForTesting([GATED], { deactivated: [GATED] });
    const res = await app.inject({ method: 'GET', url: '/api/v1/admin/fixture-gated/ping' });
    expect(res.statusCode).toBe(503);
    expect(registryCache.isEnabled(GATED)).toBe(true);
  });
});

/**
 * Issue #102 — a route whose success body is not JSON.
 *
 * The harness used to read `res.json()` on every probe in every phase, so a
 * route answering XML threw a parse error in the on-phase before any assertion
 * ran, and `seo` had to hand-assert its sitemap beside the harness. A probe now
 * declares `successBody: 'non-json'`; the on-phases then hold the route to
 * answering a non-JSON body of its own, and the off-phases to the JSON
 * `MODULE_DISABLED` envelope exactly as for every other probe.
 */
describe('expectModuleAbsent — non-JSON success bodies', () => {
  const XML_OWNER = 'fixture_xml';
  const XML_UNGATED = 'fixture_xml_ungated';
  const JSON_AS_XML = 'fixture_xml_mislabelled';
  const SITEMAP = '<?xml version="1.0" encoding="UTF-8"?><urlset/>';
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    registerErrorEnvelope(app);
    const owner = defineModuleRoutes(XML_OWNER, async (scoped) => {
      scoped.get('/fixture-xml/sitemap.xml', async (_request, reply) =>
        reply.type('application/xml').send(SITEMAP),
      );
    });
    await owner(app);
    const mislabelled = defineModuleRoutes(JSON_AS_XML, async (scoped) => {
      scoped.get('/fixture-xml-mislabelled/sitemap.xml', async () => ({ ok: true }));
    });
    await mislabelled(app);
    app.get('/fixture-xml-ungated/sitemap.xml', async (_request, reply) =>
      reply.type('application/xml').send(SITEMAP),
    );
    await app.ready();
  });

  afterEach(() => {
    registryCache.__setEnabledForTesting([]);
  });

  afterAll(async () => {
    await app.close();
  });

  it('passes for a gated route that answers XML while on', async () => {
    registryCache.__setEnabledForTesting([XML_OWNER]);
    await expectModuleAbsent({ app }, XML_OWNER, {
      routes: [{ url: '/fixture-xml/sitemap.xml', successBody: 'non-json' }],
    });
  });

  it('still fails for an XML route that bypasses the wrapper', async () => {
    registryCache.__setEnabledForTesting([XML_UNGATED]);
    await expect(
      expectModuleAbsent({ app }, XML_UNGATED, {
        routes: [{ url: '/fixture-xml-ungated/sitemap.xml', successBody: 'non-json' }],
      }),
    ).rejects.toThrow(/should refuse while "fixture_xml_ungated" is off/);
  });

  it('fails when a probe declared non-JSON answers JSON while on — the positive control', async () => {
    registryCache.__setEnabledForTesting([JSON_AS_XML]);
    await expect(
      expectModuleAbsent({ app }, JSON_AS_XML, {
        routes: [{ url: '/fixture-xml-mislabelled/sitemap.xml', successBody: 'non-json' }],
      }),
    ).rejects.toThrow(/\[off-state:before\][\s\S]*non-JSON body/);
  });
});

/**
 * Issue #141 — the seeded off state has to be shown to have taken.
 *
 * Every case below is about the same defect from a different side: a test can
 * ask for an off state, be given none, and still go green. `withModuleOff` is
 * where that stops, so its own red proofs live here.
 */
describe('withModuleOff', () => {
  const CORE = 'fixture_non_deactivatable';

  afterEach(() => {
    registryCache.setActivationDeclarations([]);
    registryCache.__setEnabledForTesting([]);
  });

  function declareNonDeactivatable(): void {
    registryCache.setActivationDeclarations([
      {
        moduleId: CORE,
        settingCode: null,
        default: true,
        nonDeactivatableReason: 'the platform cannot run without it',
      },
    ]);
  }

  it('leaves a non-deactivatable module present when the operator axis is seeded off', () => {
    // The defect itself, stated as a fact about the platform rather than about
    // any one test: `{ deactivated: [id] }` writes a value that
    // `ModuleEffectiveState` does not read for such a module.
    declareNonDeactivatable();
    registryCache.__setEnabledForTesting([CORE], { deactivated: [CORE] });
    expect(effectiveState.isPresent(CORE)).toBe(true);
  });

  it('refuses the operator axis for it, naming the axis that does work', async () => {
    declareNonDeactivatable();
    registryCache.__setEnabledForTesting([CORE]);
    await expect(withModuleOff(CORE, 'deactivated', () => undefined)).rejects.toThrow(
      /non-deactivatable[\s\S]*platform-unavailable/,
    );
  });

  it('takes the same module off on the platform axis', async () => {
    declareNonDeactivatable();
    registryCache.__setEnabledForTesting([CORE]);
    await withModuleOff(CORE, 'platform-unavailable', () => {
      expect(effectiveState.isPresent(CORE)).toBe(false);
    });
    expect(effectiveState.isPresent(CORE)).toBe(true);
  });

  it('keeps the platform axis untouched while driving the operator one', async () => {
    registryCache.__setEnabledForTesting([GATED, UNGATED]);
    await withModuleOff(GATED, 'deactivated', () => {
      expect(registryCache.isEnabled(GATED), 'the platform axis moved too').toBe(true);
      expect(effectiveState.isPresent(GATED)).toBe(false);
    });
  });

  it("keeps every other module's operator axis on both axes, and restores it (#2118)", async () => {
    // A third module an operator switched off must stay off while another is
    // driven off, or a response that depends on presence measures the flip's
    // side effect (the seam resets activation for whatever it is not told).
    for (const axis of ['platform-unavailable', 'deactivated'] as const) {
      registryCache.__setEnabledForTesting([GATED, UNGATED], { deactivated: [UNGATED] });
      await withModuleOff(GATED, axis, () => {
        expect(effectiveState.isPresent(UNGATED), `${axis}: the other module came back on`).toBe(false);
      });
      expect(effectiveState.isPresent(UNGATED), `${axis}: the restore switched it back on`).toBe(false);
      expect(effectiveState.isPresent(GATED)).toBe(true);
    }
  });

  it('restores the baseline even when the body throws', async () => {
    registryCache.__setEnabledForTesting([GATED, UNGATED]);
    await expect(
      withModuleOff(GATED, 'deactivated', () => {
        throw new Error('the body failed');
      }),
    ).rejects.toThrow('the body failed');
    expect(registryCache.enabledIds()).toEqual([GATED, UNGATED]);
    expect(effectiveState.isPresent(GATED)).toBe(true);
  });

  it('refuses to run against a module that was never on', async () => {
    registryCache.__setEnabledForTesting([]);
    await expect(withModuleOff(GATED, 'deactivated', () => undefined)).rejects.toThrow(
      /not enabled before the test runs/,
    );
  });
});

/**
 * Issue #174 — the setting-write probe has to be able to fail.
 *
 * It used to send `{ value }`, which `SetValueRequestSchema` rejects for the
 * missing `scope` before the settings service — where presence is decided — is
 * reached, and it accepted any 4xx. So it passed against a platform that let an
 * absent module's configuration be edited, and against a module that was on.
 *
 * The fixture mirrors the real route's order of operations: parse the body with
 * the real schema, then refuse with `MODULE_SETTING_READ_ONLY` when the owner is
 * absent (unless the fixture is told to model a platform gap), then store. It
 * keeps the value in memory so the restoration the harness owes can be seen.
 */
describe('expectModuleAbsent — settingWrite', () => {
  const OWNER = 'fixture_configured';
  const CODE = 'fixture_configured.page_size';
  type Mode = 'refuses-when-absent' | 'never-refuses' | 'always-refuses' | 'wrong-refusal';
  let app: FastifyInstance;
  let mode: Mode = 'refuses-when-absent';
  let globalValue: unknown = null;
  const writes: unknown[] = [];

  beforeAll(async () => {
    app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    registerErrorEnvelope(app);
    const owner = defineModuleRoutes(OWNER, async (scoped) => {
      scoped.get('/api/v1/admin/fixture-configured/ping', async () => ({ ok: true }));
    });
    await owner(app);
    app.get('/api/v1/admin/settings/:code', async () => ({
      code: CODE,
      valueType: 'number',
      ownerModule: OWNER,
      globalValue,
    }));
    app.put('/api/v1/admin/settings/:code/value', async (request, reply) => {
      const parsed = SetValueRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: { code: 'VALIDATION_ERROR' } });
      }
      const absent = !effectiveState.isPresent(OWNER);
      if (mode === 'always-refuses' || (mode === 'refuses-when-absent' && absent)) {
        return reply.code(400).send({ error: { code: 'MODULE_SETTING_READ_ONLY' } });
      }
      if (mode === 'wrong-refusal' && absent) {
        return reply.code(403).send({ error: { code: 'FORBIDDEN' } });
      }
      globalValue = parsed.data.value;
      writes.push(parsed.data.value);
      return { code: CODE, globalValue };
    });
    app.delete('/api/v1/admin/settings/:code/values', async (_request, reply) => {
      if (mode === 'always-refuses' || !effectiveState.isPresent(OWNER)) {
        return reply.code(400).send({ error: { code: 'MODULE_SETTING_READ_ONLY' } });
      }
      globalValue = null;
      return { code: CODE, globalValue };
    });
    await app.ready();
  });

  afterEach(() => {
    mode = 'refuses-when-absent';
    globalValue = null;
    writes.length = 0;
    registryCache.__setEnabledForTesting([]);
  });

  afterAll(async () => {
    await app.close();
  });

  const surfaces = {
    routes: ['/api/v1/admin/fixture-configured/ping'],
    settingWrite: { code: CODE, value: 42, cookies: {} },
  };

  it('passes when the platform refuses the write while off and accepts it once restored', async () => {
    registryCache.__setEnabledForTesting([OWNER]);
    await expectModuleAbsent({ app }, OWNER, surfaces);
    // The positive control wrote once, while the module was on.
    expect(writes).toEqual([42]);
  });

  it('restores a value that was never set by resetting it, not by writing the probe back', async () => {
    registryCache.__setEnabledForTesting([OWNER]);
    await expectModuleAbsent({ app }, OWNER, surfaces);
    expect(globalValue).toBeNull();
  });

  it('restores a stored value after the positive control', async () => {
    registryCache.__setEnabledForTesting([OWNER]);
    globalValue = 7;
    await expectModuleAbsent({ app }, OWNER, surfaces);
    expect(globalValue).toBe(7);
    expect(writes).toEqual([42, 7]);
  });

  it('fails against a platform that lets an absent module be configured', async () => {
    // The red proof: the old `{ value }` body was refused by the schema here,
    // so the old helper passed against exactly this fixture.
    registryCache.__setEnabledForTesting([OWNER]);
    mode = 'never-refuses';
    await expect(expectModuleAbsent({ app }, OWNER, surfaces)).rejects.toThrow(
      /must not be editable while "fixture_configured" is off/,
    );
  });

  it('fails on a refusal that is not the absent-module one', async () => {
    registryCache.__setEnabledForTesting([OWNER]);
    mode = 'wrong-refusal';
    await expect(expectModuleAbsent({ app }, OWNER, surfaces)).rejects.toThrow(
      /must not be editable while "fixture_configured" is off/,
    );
  });

  it('fails when the same write is refused with the module on — the positive control', async () => {
    registryCache.__setEnabledForTesting([OWNER]);
    mode = 'always-refuses';
    await expect(expectModuleAbsent({ app }, OWNER, surfaces)).rejects.toThrow(
      /\[off-state:restored\][\s\S]*editable again/,
    );
  });
});

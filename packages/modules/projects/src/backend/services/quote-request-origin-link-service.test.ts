import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { EventBus } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import {
  namesProjectOrBaseOrigin,
  PROJECT_ORIGIN_TYPE,
  QUOTE_REQUEST_ORIGIN_SOURCE,
  QuoteRequestOriginLinkService,
  type QuoteRequestOriginLinkServiceDeps,
} from './quote-request-origin-link-service.js';

const PROJECT_ID = '00000000-0000-4000-8000-0000000207a1';
const OTHER_PROJECT_ID = '00000000-0000-4000-8000-0000000207a2';
const RFQ_ID = '00000000-0000-4000-8000-0000000207b1';
const ORGANIZATION_ID = '00000000-0000-4000-8000-0000000207c1';
const ADMIN_ID = '00000000-0000-4000-8000-0000000207d1';
const OPPORTUNITY_ID = '00000000-0000-4000-8000-0000000207e1';

const WARN_MESSAGE = 'projects: a quote request named a project as its origin and was not linked to it';

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eventId: '00000000-0000-4000-8000-0000000207f1',
    occurredAt: '2026-12-09T10:00:00.000Z',
    rfqId: RFQ_ID,
    organizationId: ORGANIZATION_ID,
    adminUserId: ADMIN_ID,
    origin: { type: PROJECT_ORIGIN_TYPE, id: PROJECT_ID },
    ...overrides,
  };
}

/** Every collaborator answering "yes", so a case changes exactly the one it is about. */
function service() {
  const acting: string[] = [];
  const deps = {
    access: { canSeeAs: vi.fn(async (_adminUserId: string, _projectId: string) => true) },
    permissions: { listPermissions: vi.fn(async (_adminUserId: string) => ['projects:write', 'rfqs:handle'] as string[]) },
    owners: { isPresent: vi.fn((_kind: string) => true) },
    links: {
      holderOf: vi.fn(async (_kind: string, _recordId: string) => null as string | null),
      link: vi.fn(async (_projectId: string, _body: unknown, _caller?: unknown) => {
        // What the link service would see as its actor: the administrator the
        // service is acting for at the moment of the call, if any.
        expect(acting.at(-1)).toBeDefined();
        return 'link-1';
      }),
    },
    actingFor: vi.fn(async <T>(adminUserId: string, _reason: string, fn: () => Promise<T>): Promise<T> => {
      acting.push(adminUserId);
      try {
        return await fn();
      } finally {
        acting.pop();
      }
    }),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
  return {
    deps,
    acting,
    subject: new QuoteRequestOriginLinkService(deps as never as QuoteRequestOriginLinkServiceDeps),
  };
}

type Deps = ReturnType<typeof service>['deps'];

/** Nothing was asked of any collaborator. */
function expectNothingAsked(deps: Deps): void {
  expect(deps.access.canSeeAs).not.toHaveBeenCalled();
  expect(deps.permissions.listPermissions).not.toHaveBeenCalled();
  expect(deps.owners.isPresent).not.toHaveBeenCalled();
  expect(deps.links.holderOf).not.toHaveBeenCalled();
  expect(deps.links.link).not.toHaveBeenCalled();
  expect(deps.actingFor).not.toHaveBeenCalled();
}

function expectSilent(deps: Deps): void {
  expect(deps.log.warn).not.toHaveBeenCalled();
  expect(deps.log.error).not.toHaveBeenCalled();
  expect(deps.log.info).not.toHaveBeenCalled();
}

/** Exactly one `warn`, carrying the five fields every refusal carries, and `extra`. */
function expectOneRefusal(deps: Deps, reason: string, extra: Record<string, unknown> = {}, adminUserId: string | null = ADMIN_ID): void {
  expect(deps.log.warn).toHaveBeenCalledTimes(1);
  expect(deps.log.warn).toHaveBeenCalledWith(
    {
      projectId: PROJECT_ID,
      quoteRequestId: RFQ_ID,
      organizationId: ORGANIZATION_ID,
      adminUserId,
      reason,
      ...extra,
    },
    WARN_MESSAGE,
  );
  expect(deps.log.error).not.toHaveBeenCalled();
  expect(deps.links.link).not.toHaveBeenCalled();
}

describe('QuoteRequestOriginLinkService — not ours', () => {
  it('answers not-ours for a create without origin, asking nothing and logging nothing', async () => {
    const { deps, subject } = service();
    expect(await subject.onCreated(payload({ origin: null }))).toBe('not-ours');
    expect(await subject.onCreated(payload({ origin: undefined }))).toBe('not-ours');
    expectNothingAsked(deps);
    expectSilent(deps);
  });

  it('answers not-ours for an origin of another module (crm_opportunity)', async () => {
    const { deps, subject } = service();
    expect(await subject.onCreated(payload({ origin: { type: 'crm_opportunity', id: OPPORTUNITY_ID } }))).toBe('not-ours');
    expectNothingAsked(deps);
    expectSilent(deps);
  });

  it('answers not-ours for an origin that is not one (malformed shape)', async () => {
    const { deps, subject } = service();
    expect(await subject.onCreated(payload({ origin: { type: PROJECT_ORIGIN_TYPE, id: 'not-a-uuid' } }))).toBe('not-ours');
    expect(await subject.onCreated(payload({ origin: 'projects_project' }))).toBe('not-ours');
    expectNothingAsked(deps);
    expectSilent(deps);
  });
});

describe('QuoteRequestOriginLinkService — refusals', () => {
  it('refuses a create that names no administrator: the system is never a linking actor', async () => {
    const { deps, subject } = service();
    expect(await subject.onCreated(payload({ adminUserId: null }))).toBe('refused');
    expectOneRefusal(deps, 'no-creating-administrator', {}, null);
    expect(deps.access.canSeeAs).not.toHaveBeenCalled();
    expect(deps.actingFor).not.toHaveBeenCalled();
  });

  it('answers owner-absent when quote_requests is not present — decided, not caught, and silent', async () => {
    const { deps, subject } = service();
    deps.owners.isPresent.mockReturnValue(false);
    expect(await subject.onCreated(payload())).toBe('owner-absent');
    expect(deps.owners.isPresent).toHaveBeenCalledWith('quote_request');
    expect(deps.access.canSeeAs).not.toHaveBeenCalled();
    expect(deps.links.link).not.toHaveBeenCalled();
    expectSilent(deps);
  });

  it('refuses a Project the creating administrator may not see — missing, forged, foreign and out of reach alike', async () => {
    const { deps, subject } = service();
    deps.access.canSeeAs.mockResolvedValue(false);
    expect(await subject.onCreated(payload())).toBe('refused');
    expect(deps.access.canSeeAs).toHaveBeenCalledWith(ADMIN_ID, PROJECT_ID);
    expectOneRefusal(deps, 'project-not-visible');
  });

  it('refuses an administrator without projects:write, naming the code in the log only', async () => {
    const { deps, subject } = service();
    deps.permissions.listPermissions.mockResolvedValue(['projects:read', 'rfqs:handle']);
    expect(await subject.onCreated(payload())).toBe('refused');
    expect(deps.permissions.listPermissions).toHaveBeenCalledWith(ADMIN_ID);
    expectOneRefusal(deps, 'missing-permission', { missingPermissions: ['projects:write'] });
  });

  it('refuses an administrator without rfqs:handle', async () => {
    const { deps, subject } = service();
    deps.permissions.listPermissions.mockResolvedValue(['projects:read', 'projects:write']);
    expect(await subject.onCreated(payload())).toBe('refused');
    expectOneRefusal(deps, 'missing-permission', { missingPermissions: ['rfqs:handle'] });
  });

  it('counts the wildcard as every code', async () => {
    const { deps, subject } = service();
    deps.permissions.listPermissions.mockResolvedValue(['*']);
    expect(await subject.onCreated(payload())).toBe('linked');
  });

  it('refuses a Quote Request already held by another Project', async () => {
    const { deps, subject } = service();
    deps.links.holderOf.mockResolvedValue(OTHER_PROJECT_ID);
    expect(await subject.onCreated(payload())).toBe('refused');
    expect(deps.links.holderOf).toHaveBeenCalledWith('quote_request', RFQ_ID);
    expectOneRefusal(deps, 'held-by-another-project');
  });

  it('refuses, with code, status and details in full, when the link Command refuses', async () => {
    const { deps, subject } = service();
    const details = { organizationId: ORGANIZATION_ID, note: 'kept verbatim' };
    deps.links.link.mockRejectedValue(
      new HttpError(
        422,
        ERROR_CODES.PROJECT_LINK_ORGANIZATION_MISMATCH,
        'The record belongs to an organization this project does not have.',
        details,
      ),
    );
    expect(await subject.onCreated(payload())).toBe('refused');
    expect(deps.log.warn).toHaveBeenCalledTimes(1);
    expect(deps.log.warn).toHaveBeenCalledWith(
      {
        projectId: PROJECT_ID,
        quoteRequestId: RFQ_ID,
        organizationId: ORGANIZATION_ID,
        adminUserId: ADMIN_ID,
        reason: 'link-refused',
        code: ERROR_CODES.PROJECT_LINK_ORGANIZATION_MISMATCH,
        statusCode: 422,
        details,
      },
      WARN_MESSAGE,
    );
    expect(deps.log.error).not.toHaveBeenCalled();
  });

  it('logs anything that is not an HttpError at error, with the error, and does not rethrow it', async () => {
    const { deps, subject } = service();
    const failure = new Error('connection reset');
    deps.links.link.mockRejectedValue(failure);
    expect(await subject.onCreated(payload())).toBe('refused');
    expect(deps.log.error).toHaveBeenCalledTimes(1);
    expect(deps.log.error).toHaveBeenCalledWith(
      {
        projectId: PROJECT_ID,
        quoteRequestId: RFQ_ID,
        organizationId: ORGANIZATION_ID,
        adminUserId: ADMIN_ID,
        reason: 'unexpected-error',
        error: failure,
      },
      'projects: linking a quote request to the project named as its origin failed',
    );
    expect(deps.log.warn).not.toHaveBeenCalled();
  });

  it('rethrows ModuleDisabledError — an HttpError, so the catch tests it first — and never swallows it', async () => {
    const { deps, subject } = service();
    const off = new ModuleDisabledError('quote_requests');
    expect(off).toBeInstanceOf(HttpError);
    deps.links.link.mockRejectedValue(off);
    await expect(subject.onCreated(payload())).rejects.toBe(off);
    expect(deps.log.warn).not.toHaveBeenCalled();
    expect(deps.log.error).not.toHaveBeenCalled();
  });
});

describe('QuoteRequestOriginLinkService — linked and redelivered', () => {
  it('links through the link service, inside actingFor the creating administrator, with the origin source', async () => {
    const { deps, subject } = service();
    expect(await subject.onCreated(payload())).toBe('linked');
    expect(deps.actingFor).toHaveBeenCalledTimes(1);
    expect(deps.actingFor).toHaveBeenCalledWith(ADMIN_ID, expect.stringMatching(/\S/), expect.any(Function));
    expect(deps.links.link).toHaveBeenCalledTimes(1);
    expect(deps.links.link).toHaveBeenCalledWith(
      PROJECT_ID,
      { kind: 'quote_request', recordId: RFQ_ID },
      { source: QUOTE_REQUEST_ORIGIN_SOURCE },
    );
    expect(QUOTE_REQUEST_ORIGIN_SOURCE).toBe('quote_request_origin');
    // The claim is checked as that administrator before anything is written.
    expect(deps.access.canSeeAs).toHaveBeenCalledWith(ADMIN_ID, PROJECT_ID);
    expect(deps.permissions.listPermissions).toHaveBeenCalledWith(ADMIN_ID);
    expectSilent(deps);
  });

  it('answers already-linked for a redelivered event — no second link, no warning', async () => {
    const { deps, subject } = service();
    deps.links.holderOf.mockResolvedValue(PROJECT_ID);
    expect(await subject.onCreated(payload())).toBe('already-linked');
    expect(deps.links.link).not.toHaveBeenCalled();
    expect(deps.actingFor).not.toHaveBeenCalled();
    expect(deps.log.warn).not.toHaveBeenCalled();
    expect(deps.log.error).not.toHaveBeenCalled();
    // `PlatformLogger` has no debug level; the quiet redelivery is one info line.
    expect(deps.log.info).toHaveBeenCalledTimes(1);
  });

  it('answers already-linked for a redelivery after the creator lost their rights — info, not a refusal', async () => {
    // The link was made; a later redelivery must not log a missing-permission
    // warning about a Quote Request that is in fact linked.
    const { deps, subject } = service();
    deps.links.holderOf.mockResolvedValue(PROJECT_ID);
    deps.permissions.listPermissions.mockResolvedValue(['projects:read']);
    deps.access.canSeeAs.mockResolvedValue(false);
    expect(await subject.onCreated(payload())).toBe('already-linked');
    expect(deps.log.warn).not.toHaveBeenCalled();
    expect(deps.log.info).toHaveBeenCalledTimes(1);
    expect(deps.links.link).not.toHaveBeenCalled();
  });

  it('answers already-linked when a concurrent redelivery won the insert (409 at the unique key) — info, not a refusal', async () => {
    const { deps, subject } = service();
    // Both deliveries saw no holder; this one lost the insert.
    deps.links.holderOf.mockResolvedValueOnce(null).mockResolvedValueOnce(PROJECT_ID);
    deps.links.link.mockRejectedValue(
      new HttpError(409, ERROR_CODES.PROJECT_RECORD_ALREADY_LINKED, 'This record already belongs to a project.'),
    );
    expect(await subject.onCreated(payload())).toBe('already-linked');
    expect(deps.log.warn).not.toHaveBeenCalled();
    expect(deps.log.error).not.toHaveBeenCalled();
    expect(deps.log.info).toHaveBeenCalledTimes(1);
  });

  it('still refuses when the insert lost to another Project', async () => {
    const { deps, subject } = service();
    deps.links.holderOf.mockResolvedValueOnce(null).mockResolvedValueOnce(OTHER_PROJECT_ID);
    deps.links.link.mockRejectedValue(
      new HttpError(409, ERROR_CODES.PROJECT_RECORD_ALREADY_LINKED, 'This record already belongs to a project.'),
    );
    expect(await subject.onCreated(payload())).toBe('refused');
    expect(deps.log.warn).toHaveBeenCalledTimes(1);
    expect(deps.log.warn.mock.calls[0]![0]).toMatchObject({ reason: 'link-refused', code: ERROR_CODES.PROJECT_RECORD_ALREADY_LINKED });
  });

  // The admin's copy is pinned to the same word by
  // `src/admin/lib/quote-request-origin.test.ts`; a backend test importing admin
  // code would put the browser layer into the backend program
  // (`module-composition.md` § *Backend, admin and the neutral layers*).
  it('names its origin type projects_project — the word the admin sends (research R-03)', () => {
    expect(PROJECT_ORIGIN_TYPE).toBe('projects_project');
  });
});

describe('QuoteRequestOriginLinkService on a real EventBus (FR-007)', () => {
  /**
   * The create's reply is what the emitter's scope returns. A subscriber that
   * throws — here the one throw this service lets through — is isolated by the
   * bus (`EventBus.dispatch`), so the emitter's result is unchanged.
   */
  it('a handler that throws leaves the emitter’s result as it is', async () => {
    const { deps, subject } = service();
    deps.links.link.mockRejectedValue(new ModuleDisabledError('quote_requests'));
    const bus = new EventBus();
    const handled = vi.fn(async (event: unknown) => {
      await subject.onCreated(event);
    });
    bus.on('rfq.created_by_admin.v1', handled);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const reply = { data: { id: RFQ_ID } };
      const answered = await bus.run(async () => {
        bus.emit('rfq.created_by_admin.v1', payload() as never);
        return reply;
      });
      expect(answered).toBe(reply);
      expect(handled).toHaveBeenCalledTimes(1);
      await expect(handled.mock.results[0]!.value).rejects.toBeInstanceOf(ModuleDisabledError);
    } finally {
      warn.mockRestore();
    }
  });
});

/**
 * `specs/219-quote-base-document/` T035 (FR-004, FR-042; research R-10) — a quote created based on
 * another, with no Project origin, joins the base quote's Project under the same checks, as the
 * creating administrator. An explicit Project origin wins.
 */
describe('QuoteRequestOriginLinkService — the base quote’s Project', () => {
  const BASE_ID = '00000000-0000-4000-8000-0000000219b0';
  const based = (overrides: Record<string, unknown> = {}) => payload({ origin: null, baseQuoteRequestId: BASE_ID, ...overrides });
  /** The base is held by PROJECT_ID; the new quote by nobody yet. */
  const holding = (deps: Deps, holders: Record<string, string | null> = { [BASE_ID]: PROJECT_ID }) =>
    deps.links.holderOf.mockImplementation(async (_kind: string, recordId: string) => holders[recordId] ?? null);

  it('the subscriber asks about a create that names a Project origin or a base quote, and nothing else', () => {
    expect(namesProjectOrBaseOrigin(payload())).toBe(true);
    expect(namesProjectOrBaseOrigin(based())).toBe(true);
    expect(namesProjectOrBaseOrigin(payload({ origin: null }))).toBe(false);
    expect(namesProjectOrBaseOrigin(payload({ origin: null, baseQuoteRequestId: 'not-a-uuid' }))).toBe(false);
  });

  it('links B to the Project holding A, acting for the creating administrator, after the same checks', async () => {
    const { deps, subject, acting } = service();
    holding(deps);
    expect(await subject.onCreated(based())).toBe('linked');
    expect(deps.access.canSeeAs).toHaveBeenCalledWith(ADMIN_ID, PROJECT_ID);
    expect(deps.permissions.listPermissions).toHaveBeenCalledWith(ADMIN_ID);
    expect(deps.actingFor).toHaveBeenCalledWith(ADMIN_ID, expect.any(String), expect.any(Function));
    expect(deps.links.link).toHaveBeenCalledWith(PROJECT_ID, { kind: 'quote_request', recordId: RFQ_ID }, { source: QUOTE_REQUEST_ORIGIN_SOURCE });
    expect(acting).toEqual([]);
    expectSilent(deps);
  });

  it('an explicit Project origin wins over the base’s Project', async () => {
    const { deps, subject } = service();
    holding(deps, { [BASE_ID]: OTHER_PROJECT_ID });
    expect(await subject.onCreated(payload({ baseQuoteRequestId: BASE_ID }))).toBe('linked');
    expect(deps.links.link).toHaveBeenCalledWith(PROJECT_ID, expect.anything(), expect.anything());
    expect(deps.links.holderOf).not.toHaveBeenCalledWith('quote_request', BASE_ID);
  });

  it('A without a Project: nothing more, and nothing said', async () => {
    const { deps, subject } = service();
    holding(deps, {});
    expect(await subject.onCreated(based())).toBe('not-ours');
    expect(deps.access.canSeeAs).not.toHaveBeenCalled();
    expect(deps.links.link).not.toHaveBeenCalled();
    expectSilent(deps);
  });

  it('quote_requests absent: decided first, nothing asked', async () => {
    const { deps, subject } = service();
    deps.owners.isPresent.mockReturnValue(false);
    expect(await subject.onCreated(based())).toBe('owner-absent');
    expect(deps.links.holderOf).not.toHaveBeenCalled();
    expectSilent(deps);
  });

  it('a redelivery: already linked to the base’s Project, info only', async () => {
    const { deps, subject } = service();
    holding(deps, { [BASE_ID]: PROJECT_ID, [RFQ_ID]: PROJECT_ID });
    expect(await subject.onCreated(based())).toBe('already-linked');
    expect(deps.links.link).not.toHaveBeenCalled();
    expect(deps.log.warn).not.toHaveBeenCalled();
    expect(deps.log.info).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['project-not-visible', (deps: Deps) => deps.access.canSeeAs.mockResolvedValue(false), {}],
    ['missing-permission', (deps: Deps) => deps.permissions.listPermissions.mockResolvedValue(['rfqs:handle']), { missingPermissions: ['projects:write'] }],
    [
      'held-by-another-project',
      (deps: Deps) => holding(deps, { [BASE_ID]: PROJECT_ID, [RFQ_ID]: OTHER_PROJECT_ID }),
      {},
    ],
    [
      'link-refused',
      (deps: Deps) =>
        deps.links.link.mockRejectedValue(new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Refused.', { code: 'x' })),
      { code: ERROR_CODES.VALIDATION_FAILED, statusCode: 422, details: { code: 'x' } },
    ],
  ] as const)('refused %s: B stays created, one warning naming both quotes and the Project', async (reason, arrange, extra) => {
    const { deps, subject } = service();
    holding(deps);
    arrange(deps);
    expect(await subject.onCreated(based())).toBe('refused');
    expect(deps.log.warn).toHaveBeenCalledTimes(1);
    expect(deps.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: PROJECT_ID, quoteRequestId: RFQ_ID, baseQuoteRequestId: BASE_ID, adminUserId: ADMIN_ID, reason, ...extra }),
      WARN_MESSAGE,
    );
    expect(deps.log.error).not.toHaveBeenCalled();
  });

  it('a base quote created by no administrator: refused with one warning, as an origin is', async () => {
    const { deps, subject } = service();
    holding(deps);
    expect(await subject.onCreated(based({ adminUserId: null }))).toBe('refused');
    expect(deps.log.warn).toHaveBeenCalledWith(expect.objectContaining({ reason: 'no-creating-administrator' }), WARN_MESSAGE);
    expect(deps.links.link).not.toHaveBeenCalled();
  });
});

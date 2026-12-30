import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { OrderReadPort } from '@endora-commerce/contracts';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedCrmOrder, seedCrmOrganization, submitCrmQuoteRequest } from '../../helpers/seed-crm.js';
import {
  acceptedQuoteRequest,
  checkOutBasket,
  convertQuoteRequestToCart,
  whenOrderCreatedSettled,
} from '../../helpers/quote-conversion.js';
import { topUpStock } from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { mergeFreezeState } from '../../../../packages/platform/dist/tenancy/merge-freeze.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import type { LinkService } from '../../../../packages/modules/projects/src/backend/services/link-service.js';
import { OrderProjectLinkService } from '../../../../packages/modules/projects/src/backend/services/order-project-link-service.js';
import { runOrderJoinJob } from '../../../../packages/modules/projects/src/backend/workers/order-join-worker.js';
import { callProjects, closeProject, createProject, deleteProjects, dictionaryIds } from './helpers.js';

/**
 * `specs/223-project-value-and-parties/` FR-018, research R-3 — an order placed
 * from a quote linked to a Project joins that Project by itself.
 *
 * The subscriber on `order.created.v1` notes the order in `project_order_joins`
 * (only when its Organization is on a Project with a linked quote); a scheduled
 * pass, driven here as its consumer runs it, makes the link in the system scope
 * from the quote **the order** names, settling the row once.
 */
describe('projects — an order placed from a linked quote joins the project (223 FR-018)', () => {
  let h: BackendServerHandle;
  let orgB: string;
  let orgOther: string;
  const created: string[] = [];
  const MINUTE = 60_000;

  type JoinRow = { attempts: number; next_attempt_at: number; settled_at: string | null; outcome: string | null };

  const sql = async <T>(query: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(query, params)) as T[];

  /** The order's waiting row, `next_attempt_at` in epoch milliseconds. */
  const joinRow = async (orderId: string): Promise<JoinRow | null> => {
    const [row] = await sql<Omit<JoinRow, 'next_attempt_at'> & { next_attempt_at: string | Date }>(
      `select "attempts", "next_attempt_at", "settled_at", "outcome" from "project_order_joins" where "order_id" = ?`,
      [orderId],
    );
    return row ? { ...row, next_attempt_at: new Date(row.next_attempt_at).getTime() } : null;
  };

  const holderOfOrder = async (orderId: string): Promise<string[]> =>
    (
      await sql<{ project_id: string }>(
        `select "project_id" from "project_links" where "record_kind" = 'order' and "record_id" = ?`,
        [orderId],
      )
    ).map((row) => row.project_id);

  const orderLinkAudit = async (projectId: string, orderId: string) =>
    (await h.auditLogService.query({ objectType: 'project', objectId: projectId, action: 'projects.project.link_add' })).filter(
      (row) => (row.stateAfter as { recordId?: string } | null)?.recordId === orderId,
    );

  /** `order.created.v1` as `orders` announces it, awaited through every subscriber. */
  const announce = (orderId: string, organizationId: string): Promise<void> =>
    h.eventBus.run(async () => {
      h.eventBus.emit('order.created.v1' as never, { eventId: randomUUID(), occurredAt: new Date().toISOString(), orderId, organizationId } as never);
    });

  /**
   * A clock a second past the database's: a row is due from the `now()` that wrote it, in
   * microseconds, and a JavaScript `Date` taken in the same millisecond would be before it.
   */
  const soon = (): Date => new Date(Date.now() + 1000);

  /** One tick of the composed consumer, outside any tenant context, at `now`. */
  const tick = (now: Date = soon()): Promise<void> =>
    runWithoutTenantContext(() => h.container.resolve<(now?: Date) => Promise<void>>('projectsOrderJoinJob')(now));

  const composed = () => h.container.resolve<OrderProjectLinkService>('projectsOrderProjectLinkService');
  const realLinks = () => h.container.resolve<LinkService>('projectsLinkService');

  /** A service over the real tables, with its collaborators wrapped by the case. */
  function serviceWith(overrides: { orders?: Pick<OrderReadPort, 'findByIds'>; links?: Pick<LinkService, 'holderOf' | 'link'> }) {
    const errors: Array<Record<string, unknown>> = [];
    const service = new OrderProjectLinkService({
      emFactory: () => h.em(),
      orders: overrides.orders ?? h.container.resolve<OrderReadPort>('orderReadPort'),
      links: overrides.links ?? realLinks(),
      log: { info: () => undefined, error: (context: object) => void errors.push(context as Record<string, unknown>) },
    });
    return { service, errors };
  }

  const pass = (service: OrderProjectLinkService, now: Date) => enterSystemScope('test: projects order join', () => service.pass(now));

  /** Two callers released together once both have arrived. */
  function barrier(): () => Promise<void> {
    let waiting = 0;
    let release: () => void = () => undefined;
    const all = new Promise<void>((resolve) => (release = resolve));
    return async () => {
      waiting += 1;
      if (waiting === 2) release();
      await all;
    };
  }

  /** A Project of `organizationIds` with a pending quote of the test Organization linked to it. */
  async function projectWithLinkedQuote(title: string, organizationIds: string[] = [TEST_ORGANIZATION_ID]) {
    const project = await createProject(h, { title, organizationIds, visibility: 'everyone' });
    created.push(project.id);
    const quote = await submitCrmQuoteRequest(h);
    const linked = await callProjects(h, 'POST', `/${project.id}/links`, { payload: { kind: 'quote_request', recordId: quote.id } });
    expect(linked.statusCode, linked.body).toBe(201);
    return { project, quoteId: quote.id };
  }

  /** An order the platform placed from `quoteId`, noted by the subscriber. */
  async function notedOrder(quoteId: string, organizationId = TEST_ORGANIZATION_ID): Promise<string> {
    const order = await seedCrmOrder(h.em(), { organizationId, sourceQuoteRequestId: quoteId });
    await announce(order.id, organizationId);
    return order.id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    orgB = await seedCrmOrganization(h.em(), 'order joins B');
    orgOther = await seedCrmOrganization(h.em(), 'order joins other');
    await topUpStock(h.em(), [SEED_PRODUCT_101_ID]);
  });

  afterEach(async () => {
    mergeFreezeState.clear();
  });

  afterAll(async () => {
    await deleteProjects(h, created);
    await teardownBackendServer(h);
  });

  describe('which orders join', () => {
    it('an order the customer places from a linked quote joins its project once, audited by the system as joined from the quote, also when the event comes again', async () => {
      const project = await createProject(h, { title: 'Joins from its quote', organizationIds: [TEST_ORGANIZATION_ID], visibility: 'everyone' });
      created.push(project.id);
      const quote = await acceptedQuoteRequest(h);
      const linked = await callProjects(h, 'POST', `/${project.id}/links`, { payload: { kind: 'quote_request', recordId: quote.id } });
      expect(linked.statusCode, linked.body).toBe(201);
      await convertQuoteRequestToCart(h, quote.id);
      const placed = await whenOrderCreatedSettled(h, () => checkOutBasket(h));
      expect(await joinRow(placed.id)).toMatchObject({ settled_at: null, outcome: null, attempts: 0 });

      await tick();

      expect(await holderOfOrder(placed.id)).toEqual([project.id]);
      expect((await joinRow(placed.id))?.outcome).toBe('linked');
      const [entry, ...more] = await orderLinkAudit(project.id, placed.id);
      expect(more).toEqual([]);
      // The system's: no administrator and no customer behind it.
      expect([entry?.actorAdminUserId ?? null, entry?.actorCustomerAccountId ?? null]).toEqual([null, null]);
      expect(entry).toMatchObject({
        stateAfter: { recordKind: 'order', recordId: placed.id, organizationId: TEST_ORGANIZATION_ID, joinedFrom: 'quote_request' },
      });

      await announce(placed.id, TEST_ORGANIZATION_ID);
      await tick();
      expect(await holderOfOrder(placed.id)).toEqual([project.id]);
      expect(await orderLinkAudit(project.id, placed.id)).toHaveLength(1);
    });

    it('joins a closed project', async () => {
      const { project, quoteId } = await projectWithLinkedQuote('Closed, still joined');
      const reasons = await dictionaryIds(h, 'project_loss_reasons');
      const closed = await closeProject(h, project.id, { outcome: 'lost', version: project.version, lossReasonId: reasons.price });
      expect(closed.statusCode, closed.body).toBe(200);
      const orderId = await notedOrder(quoteId);
      await tick();
      expect(await holderOfOrder(orderId)).toEqual([project.id]);
    });

    it('joins when its quote was moved to another Organization but the order’s Organization is on the project', async () => {
      const { project, quoteId } = await projectWithLinkedQuote('Quote moved', [TEST_ORGANIZATION_ID, orgB]);
      // As an operator's move of an unshared quote leaves it: the quote's Organization changes, its link stays.
      await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [orgB, quoteId]);
      const orderId = await notedOrder(quoteId);
      await tick();
      expect(await holderOfOrder(orderId)).toEqual([project.id]);
    });

    it('an order of an Organization the project does not have stays out: organization_mismatch', async () => {
      const { quoteId } = await projectWithLinkedQuote('Not the order’s Organization');
      // Its Organization is on another project with a linked quote, so the order is noted.
      await projectWithLinkedQuote('The other Organization’s own', [orgOther, TEST_ORGANIZATION_ID]);
      const orderId = await notedOrder(quoteId, orgOther);
      await tick();
      expect(await holderOfOrder(orderId)).toEqual([]);
      expect((await joinRow(orderId))?.outcome).toBe('organization_mismatch');
    });

    it('an order already in another project stays there: already_linked', async () => {
      const { quoteId } = await projectWithLinkedQuote('Holds the quote');
      const elsewhere = await createProject(h, { title: 'Holds the order', organizationIds: [TEST_ORGANIZATION_ID], visibility: 'everyone' });
      created.push(elsewhere.id);
      const order = await seedCrmOrder(h.em(), { sourceQuoteRequestId: quoteId });
      // Linked between its commit and the subscriber's insert: nothing was waiting to be settled.
      const byHand = await callProjects(h, 'POST', `/${elsewhere.id}/links`, { payload: { kind: 'order', recordId: order.id } });
      expect(byHand.statusCode, byHand.body).toBe(201);
      await announce(order.id, TEST_ORGANIZATION_ID);
      await tick();
      expect(await holderOfOrder(order.id)).toEqual([elsewhere.id]);
      expect((await joinRow(order.id))?.outcome).toBe('already_linked');
    });

    it('an order whose quote is in no project, or that names no quote, is settled without a link', async () => {
      await projectWithLinkedQuote('Another quote is linked');
      const unlinkedQuote = await submitCrmQuoteRequest(h);
      const fromUnlinked = await notedOrder(unlinkedQuote.id);
      const plain = await seedCrmOrder(h.em());
      await announce(plain.id, TEST_ORGANIZATION_ID);
      await tick();
      expect((await joinRow(fromUnlinked))?.outcome).toBe('no_project');
      expect((await joinRow(plain.id))?.outcome).toBe('no_source');
      expect(await holderOfOrder(fromUnlinked)).toEqual([]);
      expect(await holderOfOrder(plain.id)).toEqual([]);
    });

    it('an order of an Organization on no project with a linked quote writes no row', async () => {
      const alone = await seedCrmOrganization(h.em(), 'order joins, on no project');
      const order = await seedCrmOrder(h.em(), { organizationId: alone });
      await announce(order.id, alone);
      expect(await joinRow(order.id)).toBeNull();
    });
  });

  describe('tried again', () => {
    it('a project frozen by a merge is tried again after a minute, and joins once it is free', async () => {
      const { project, quoteId } = await projectWithLinkedQuote('Frozen for a while');
      const orderId = await notedOrder(quoteId);
      mergeFreezeState.freeze('project', project.id, randomUUID());
      const now = soon();
      await tick(now);
      expect(await holderOfOrder(orderId)).toEqual([]);
      const putOff = await joinRow(orderId);
      expect(putOff).toMatchObject({ attempts: 1, outcome: null });
      expect(putOff!.next_attempt_at).toBe(now.getTime() + MINUTE);

      mergeFreezeState.unfreeze('project', project.id);
      await tick(new Date(now.getTime() + MINUTE));
      expect(await holderOfOrder(orderId)).toEqual([project.id]);
      expect((await joinRow(orderId))?.outcome).toBe('linked');
    });

    describe('an Organization merge between its steps: the order and the project’s Organizations move separately', () => {
      it.each([
        ['the project still has the frozen loser, the order is on the survivor already', 'project', true],
        ['the order is still on the frozen loser, the project has the survivor already', 'order', true],
        ['(control) a real mismatch while an Organization of neither is frozen is settled at once', 'neither', false],
      ] as const)('%s', async (_case, loserOn, putOff) => {
        const loser = await seedCrmOrganization(h.em(), `order joins merge loser ${loserOn}`);
        const survivor = await seedCrmOrganization(h.em(), `order joins merge survivor ${loserOn}`);
        const projectOrganizations = { project: [loser], order: [survivor], neither: [] }[loserOn];
        const { project, quoteId } = await projectWithLinkedQuote(`Merging, ${loserOn}`, [TEST_ORGANIZATION_ID, ...projectOrganizations]);
        const order = await seedCrmOrder(h.em(), { organizationId: loserOn === 'order' ? loser : survivor, sourceQuoteRequestId: quoteId });
        await sql(`insert into "project_order_joins" ("order_id") values (?)`, [order.id]);
        mergeFreezeState.freeze('organization', loser, randomUUID());
        const now = soon();
        await tick(now);
        expect(await holderOfOrder(order.id)).toEqual([]);
        if (!putOff) {
          expect(await joinRow(order.id)).toMatchObject({ outcome: 'organization_mismatch', attempts: 0 });
          return;
        }
        expect(await joinRow(order.id)).toMatchObject({ outcome: null, attempts: 1, next_attempt_at: now.getTime() + MINUTE });

        // The merge completes: both sides are on the survivor.
        mergeFreezeState.unfreeze('organization', loser);
        if (loserOn === 'project') {
          await sql(`insert into "project_organizations" ("project_id", "organization_id") values (?, ?)`, [project.id, survivor]);
        } else {
          await sql(`update "orders" set "organization_id" = ? where "id" = ?`, [survivor, order.id]);
        }
        await tick(new Date(now.getTime() + MINUTE));
        expect(await holderOfOrder(order.id)).toEqual([project.id]);
        expect((await joinRow(order.id))?.outcome).toBe('linked');
      });
    });

    describe('an Organization merge that completes after the link was refused and before the check', () => {
      /**
       * A service whose link, once refused as a mismatch, lets `completeMerge` run before
       * the refusal reaches the check — the interleaving, driven without waiting.
       */
      function refusedThen(completeMerge: () => Promise<void>) {
        const links = realLinks();
        return serviceWith({
          links: {
            holderOf: (kind, recordId) => links.holderOf(kind, recordId),
            link: async (...args) => {
              try {
                return await links.link(...args);
              } catch (error) {
                await completeMerge();
                throw error;
              }
            },
          },
        }).service;
      }

      it.each([
        ['the order’s Organization, as the pass read it, is now archived into the survivor', 'order-archived'],
        ['an Organization of the project is now archived into the survivor', 'project-archived'],
        ['nothing is frozen or archived, but the project’s Organizations were moved onto the order’s', 'project-moved'],
      ] as const)('%s: put off, and linked by the next pass', async (_case, shape) => {
        const loser = await seedCrmOrganization(h.em(), `order joins completed merge loser ${shape}`);
        const survivor = await seedCrmOrganization(h.em(), `order joins completed merge survivor ${shape}`);
        const onProject = shape === 'order-archived' ? survivor : loser;
        const { project, quoteId } = await projectWithLinkedQuote(`Merge completed, ${shape}`, [TEST_ORGANIZATION_ID, onProject]);
        const order = await seedCrmOrder(h.em(), { organizationId: shape === 'order-archived' ? loser : survivor, sourceQuoteRequestId: quoteId });
        await sql(`insert into "project_order_joins" ("order_id") values (?)`, [order.id]);
        const mergeId = randomUUID();
        const service = refusedThen(async () => {
          if (shape === 'order-archived') {
            mergeFreezeState.archive('organization', loser, mergeId, survivor);
            await sql(`update "orders" set "organization_id" = ? where "id" = ?`, [survivor, order.id]);
          } else if (shape === 'project-archived') {
            mergeFreezeState.archive('organization', loser, mergeId, survivor);
          } else {
            await sql(`insert into "project_organizations" ("project_id", "organization_id") values (?, ?)`, [project.id, survivor]);
          }
        });
        const now = soon();
        await pass(service, now);
        expect(await holderOfOrder(order.id)).toEqual([]);
        expect(await joinRow(order.id)).toMatchObject({ outcome: null, attempts: 1, next_attempt_at: now.getTime() + MINUTE });

        if (shape === 'project-archived') {
          await sql(`insert into "project_organizations" ("project_id", "organization_id") values (?, ?)`, [project.id, survivor]);
        }
        await tick(new Date(now.getTime() + MINUTE));
        expect(await holderOfOrder(order.id)).toEqual([project.id]);
        expect((await joinRow(order.id))?.outcome).toBe('linked');
      });

      it('(control) a real mismatch, with no merge behind it, is settled at once', async () => {
        const stranger = await seedCrmOrganization(h.em(), 'order joins completed merge, a real stranger');
        const { quoteId } = await projectWithLinkedQuote('Merge completed, real mismatch');
        const order = await seedCrmOrder(h.em(), { organizationId: stranger, sourceQuoteRequestId: quoteId });
        await sql(`insert into "project_order_joins" ("order_id") values (?)`, [order.id]);
        await pass(refusedThen(async () => undefined), soon());
        expect(await holderOfOrder(order.id)).toEqual([]);
        expect(await joinRow(order.id)).toMatchObject({ outcome: 'organization_mismatch', attempts: 0 });
      });
    });

    it('a row that still fails after 7 days is given up and logged once', async () => {
      const orderId = randomUUID();
      // Noted, but its order is never readable.
      await sql(`insert into "project_order_joins" ("order_id") values (?)`, [orderId]);
      const { service, errors } = serviceWith({});
      const later = new Date(Date.now() + 7 * 24 * 60 * MINUTE + MINUTE);
      await pass(service, later);
      await pass(service, new Date(later.getTime() + 24 * 60 * MINUTE));
      expect(await joinRow(orderId)).toMatchObject({ outcome: 'given_up', attempts: 1 });
      expect(errors.filter((line) => line.outcome === 'given_up')).toEqual([
        expect.objectContaining({ orderId, outcome: 'given_up' }),
      ]);
    });
  });

  describe('by hand comes first', () => {
    it('an order linked by hand before it was noted, and unlinked while it waits, does not join again', async () => {
      const { project, quoteId } = await projectWithLinkedQuote('Unlinked by hand');
      const order = await seedCrmOrder(h.em(), { sourceQuoteRequestId: quoteId });
      const orderId = order.id;
      const added = await callProjects(h, 'POST', `/${project.id}/links`, { payload: { kind: 'order', recordId: orderId } });
      expect(added.statusCode, added.body).toBe(201);
      await announce(orderId, TEST_ORGANIZATION_ID);
      expect((await joinRow(orderId))?.outcome).toBeNull();
      const linkId = (added.json() as { data: { id: string } }).data.id;
      expect((await callProjects(h, 'DELETE', `/${project.id}/links/${linkId}`)).statusCode).toBe(204);
      await tick();
      expect(await holderOfOrder(orderId)).toEqual([]);
      expect((await joinRow(orderId))?.outcome).toBe('by_hand');
    });

    it('an order linked and unlinked by hand after it committed but before it was noted does not join', async () => {
      const { project, quoteId } = await projectWithLinkedQuote('Linked and unlinked before noted');
      const order = await seedCrmOrder(h.em(), { sourceQuoteRequestId: quoteId });
      const added = await callProjects(h, 'POST', `/${project.id}/links`, { payload: { kind: 'order', recordId: order.id } });
      expect(added.statusCode, added.body).toBe(201);
      const linkId = (added.json() as { data: { id: string } }).data.id;
      expect((await callProjects(h, 'DELETE', `/${project.id}/links/${linkId}`)).statusCode).toBe(204);
      await announce(order.id, TEST_ORGANIZATION_ID);
      await tick();
      expect(await holderOfOrder(order.id)).toEqual([]);
      expect((await joinRow(order.id))?.outcome).toBe('by_hand');
    });

    it('an order unlinked by hand after its Organization’s last linked quote was unlinked does not come back when a quote is linked again', async () => {
      // An Organization on this project only, so no other linked quote can satisfy the noting condition.
      const only = await seedCrmOrganization(h.em(), 'order joins, its one linked quote unlinked');
      const { project, quoteId } = await projectWithLinkedQuote('Quote unlinked, then order unlinked', [TEST_ORGANIZATION_ID, only]);
      const order = await seedCrmOrder(h.em(), { organizationId: only, sourceQuoteRequestId: quoteId });
      const added = await callProjects(h, 'POST', `/${project.id}/links`, { payload: { kind: 'order', recordId: order.id } });
      expect(added.statusCode, added.body).toBe(201);
      await announce(order.id, only);
      expect(await joinRow(order.id)).toMatchObject({ settled_at: null, outcome: null });

      const [quoteLink] = await sql<{ id: string }>(
        `select "id" from "project_links" where "project_id" = ? and "record_kind" = 'quote_request' and "record_id" = ?`,
        [project.id, quoteId],
      );
      expect((await callProjects(h, 'DELETE', `/${project.id}/links/${quoteLink!.id}`)).statusCode).toBe(204);
      const orderLinkId = (added.json() as { data: { id: string } }).data.id;
      expect((await callProjects(h, 'DELETE', `/${project.id}/links/${orderLinkId}`)).statusCode).toBe(204);
      expect((await joinRow(order.id))?.outcome).toBe('by_hand');

      const relinked = await callProjects(h, 'POST', `/${project.id}/links`, { payload: { kind: 'quote_request', recordId: quoteId } });
      expect(relinked.statusCode, relinked.body).toBe(201);
      await tick();
      expect(await holderOfOrder(order.id)).toEqual([]);
      expect((await joinRow(order.id))?.outcome).toBe('by_hand');
    });

    it('an order of an Organization on no project with a linked quote, unlinked by hand, leaves no row', async () => {
      const alone = await seedCrmOrganization(h.em(), 'order joins, unlinked, no quote anywhere');
      const project = await createProject(h, { title: 'No linked quote', organizationIds: [alone], visibility: 'everyone' });
      created.push(project.id);
      const order = await seedCrmOrder(h.em(), { organizationId: alone });
      const added = await callProjects(h, 'POST', `/${project.id}/links`, { payload: { kind: 'order', recordId: order.id } });
      expect(added.statusCode, added.body).toBe(201);
      const linkId = (added.json() as { data: { id: string } }).data.id;
      expect((await callProjects(h, 'DELETE', `/${project.id}/links/${linkId}`)).statusCode).toBe(204);
      expect(await joinRow(order.id)).toBeNull();
    });

    it('also when the pass had read the row before the hand-made link and unlink: its link is rolled back', async () => {
      const { project, quoteId } = await projectWithLinkedQuote('Unlinked during a pass');
      const orderId = await notedOrder(quoteId);
      const links = realLinks();
      const { service } = serviceWith({
        links: {
          holderOf: async (kind, recordId) => {
            const holder = await links.holderOf(kind, recordId);
            // Somebody links and unlinks the order while this pass holds the row it read.
            const added = await callProjects(h, 'POST', `/${project.id}/links`, { payload: { kind: 'order', recordId: orderId } });
            const linkId = (added.json() as { data: { id: string } }).data.id;
            await callProjects(h, 'DELETE', `/${project.id}/links/${linkId}`);
            return holder;
          },
          link: (...args) => links.link(...args),
        },
      });
      await pass(service, soon());
      expect(await holderOfOrder(orderId)).toEqual([]);
      expect((await joinRow(orderId))?.outcome).toBe('by_hand');
      expect((await orderLinkAudit(project.id, orderId)).map((row) => row.actorAdminUserId)).toEqual([expect.any(String)]);
    });
  });

  describe('two passes on one row', () => {
    it('make one link and one result', async () => {
      const { project, quoteId } = await projectWithLinkedQuote('Two passes link once');
      const orderId = await notedOrder(quoteId);
      const links = realLinks();
      const together = barrier();
      const wrapped: Pick<LinkService, 'holderOf' | 'link'> = {
        holderOf: async (kind, recordId) => {
          const holder = await links.holderOf(kind, recordId);
          await together();
          return holder;
        },
        link: (...args) => links.link(...args),
      };
      const now = soon();
      await Promise.all([pass(serviceWith({ links: wrapped }).service, now), pass(serviceWith({ links: wrapped }).service, now)]);
      expect(await holderOfOrder(orderId)).toEqual([project.id]);
      expect(await joinRow(orderId)).toMatchObject({ outcome: 'linked', attempts: 0 });
      expect(await orderLinkAudit(project.id, orderId)).toHaveLength(1);
    });

    it('the slower of two failing passes changes neither the attempt count nor the next attempt', async () => {
      const orderId = randomUUID();
      await sql(`insert into "project_order_joins" ("order_id") values (?)`, [orderId]);
      // Both read the row; the slower one goes on only once the first has put it off.
      const together = barrier();
      let firstDone: () => void = () => undefined;
      const firstFinished = new Promise<void>((resolve) => (firstDone = resolve));
      const unreadable = (wait: () => Promise<void>): Pick<OrderReadPort, 'findByIds'> => ({
        findByIds: async () => {
          await together();
          await wait();
          return [];
        },
      });
      const now = soon();
      const late = new Date(now.getTime() + 30_000);
      await Promise.all([
        pass(serviceWith({ orders: unreadable(async () => undefined) }).service, now).then(() => firstDone()),
        pass(serviceWith({ orders: unreadable(() => firstFinished) }).service, late),
      ]);
      expect(await joinRow(orderId)).toMatchObject({ attempts: 1, next_attempt_at: now.getTime() + MINUTE, outcome: null });
    });
  });

  describe('placing an order is never held by this', () => {
    it('an order is placed while the insert fails, and nothing is noted', async () => {
      const { project } = await projectWithLinkedQuote('Insert fails');
      const quote = await acceptedQuoteRequest(h);
      const linked = await callProjects(h, 'POST', `/${project.id}/links`, { payload: { kind: 'quote_request', recordId: quote.id } });
      expect(linked.statusCode, linked.body).toBe(201);
      await convertQuoteRequestToCart(h, quote.id);
      await sql(`alter table "project_order_joins" rename to "project_order_joins_away"`);
      let placedId: string;
      try {
        placedId = (await whenOrderCreatedSettled(h, () => checkOutBasket(h))).id;
      } finally {
        await sql(`alter table "project_order_joins_away" rename to "project_order_joins"`);
      }
      expect(await sql(`select 1 from "orders" where "id" = ?`, [placedId])).toHaveLength(1);
      expect(await joinRow(placedId)).toBeNull();
    });

    it('a subscriber registered after this one runs while Redis does not answer', async () => {
      await projectWithLinkedQuote('Redis away');
      // The subscriber reads nothing of the order; an id other modules find no order for keeps
      // their own work on this event out of the measurement.
      const order = { id: randomUUID() };
      let laterRan = false;
      const off = h.eventBus.on('order.created.v1' as never, () => {
        laterRan = true;
      });
      const admin = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', { lazyConnect: true });
      await admin.connect();
      try {
        await admin.call('CLIENT', 'PAUSE', '2000', 'ALL');
        const started = Date.now();
        await announce(order.id, TEST_ORGANIZATION_ID);
        expect(Date.now() - started).toBeLessThan(1000);
        expect(laterRan).toBe(true);
        expect(await joinRow(order.id)).toMatchObject({ outcome: null });
      } finally {
        await admin.call('CLIENT', 'UNPAUSE').catch(() => undefined);
        admin.disconnect();
        off();
      }
    });

    it('an idle tick asks the probe outside any scope and runs no pass; a due row runs one', async () => {
      await sql(`update "project_order_joins" set "settled_at" = now(), "outcome" = 'given_up' where "settled_at" is null`);
      let passes = 0;
      const joins = {
        hasWork: (now: Date) => composed().hasWork(now),
        pass: async () => {
          passes += 1;
          return { linked: 0, settled: 0, retried: 0, givenUp: 0 };
        },
      };
      const log = { info: () => undefined, error: () => undefined };
      await runWithoutTenantContext(() => runOrderJoinJob({ joins, isPresent: () => true, log }));
      expect(passes).toBe(0);
      await sql(`insert into "project_order_joins" ("order_id", "next_attempt_at") values (?, now() - interval '1 minute')`, [randomUUID()]);
      await runWithoutTenantContext(() => runOrderJoinJob({ joins, isPresent: () => true, log }));
      expect(passes).toBe(1);
    });
  });
});

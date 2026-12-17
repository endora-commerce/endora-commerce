import { randomBytes } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import { Webhook } from '../entities/webhook.entity.js';
import { recordedWebhookUrl } from './recorded-url.js';

/**
 * The webhook subscription Commands (issue #2474, Constitution XIII).
 * `POST /api/v1/admin/webhooks` runs `webhook.create`, `PATCH
 * /api/v1/admin/webhooks/:id` runs `webhook.update` and `DELETE
 * /api/v1/admin/webhooks/:id` runs `webhook.delete`; the Command Bus records
 * each write's one audit entry, with the actor it derives from the request, in
 * the write's own transaction.
 *
 * The action names, the object and the recorded state are the ones the service
 * wrote by hand before. A `Webhook` is `@GlobalEntity` — admin-managed platform
 * configuration, whose optional organization id is a delivery filter and not a
 * tenant anchor — so its entry may carry values
 * (`specs/conventions/audit-state.md` §5): the name, the target URL, the status
 * and the bound organization's id. The signing secret is never recorded: it is
 * minted inside `webhook.create` and no state below names it.
 *
 * The target URL is recorded through {@link recordedWebhookUrl} — scheme,
 * host, port and path, without the query string or fragment (issue #2564) —
 * by every state below that names it. Only `webhook.create` does today.
 */
export const WEBHOOK_CREATE_ACTION = 'webhook.create';
export const WEBHOOK_UPDATE_ACTION = 'webhook.update';
export const WEBHOOK_DELETE_ACTION = 'webhook.delete';
export const WEBHOOK_OBJECT_TYPE = 'webhook';

/** A subscription as `webhook.create` writes it, already judged deliverable and public before the Command. */
export interface WebhookCreateValues {
  name: string;
  url: string;
  eventTypes: string[];
  organizationId: string | null;
  createdByAdminUserId?: string;
}

export interface WebhookChange {
  name?: string | undefined;
  url?: string | undefined;
  eventTypes?: string[] | undefined;
  status?: 'active' | 'paused' | undefined;
  organizationId?: string | null | undefined;
}

export interface WebhookCommandDeps {
  /** Refuses an unknown webhook (404). Thrown inside the Command, so nothing is written or recorded. */
  notFound(): Error;
}

async function load(em: EntityManager, id: string, deps: WebhookCommandDeps): Promise<Webhook> {
  const row = await em.findOne(Webhook, { id });
  if (row === null) throw deps.notFound();
  return row;
}

/**
 * `webhook.create` — writes a new subscription with a freshly minted 64-char
 * hex signing secret.
 *
 * @param rowId the new subscription's id, chosen before the Command runs so the
 *   entry is recorded against it.
 */
export function makeCreateWebhookCommand(values: WebhookCreateValues, rowId: string): Command<Webhook> {
  return {
    action: WEBHOOK_CREATE_ACTION,
    objectType: WEBHOOK_OBJECT_TYPE,
    objectId: rowId,
    run: async ({ em }) => {
      const row = em.create(Webhook, {
        id: rowId,
        name: values.name,
        url: values.url,
        eventTypes: values.eventTypes,
        secret: randomBytes(32).toString('hex'),
        organizationId: values.organizationId,
        ...(values.createdByAdminUserId !== undefined
          ? { createdByAdminUserId: values.createdByAdminUserId }
          : {}),
      });
      em.persist(row);
      await em.flush();
      return {
        result: row,
        before: null,
        after: { name: row.name, url: recordedWebhookUrl(row.url), organizationId: row.organizationId ?? null },
      };
    },
  };
}

/**
 * `webhook.update` — applies a change; an absent member leaves the stored
 * value, and a `null` organization id makes the subscription platform-wide.
 * The change arrives already judged (deliverable event types, a public target
 * URL): that judgement, and the URL's DNS lookup, run before the Command, so no
 * transaction is held open across a lookup. Inside, only an unknown webhook is
 * refused, so a refusal writes and records nothing.
 */
export function makeUpdateWebhookCommand(
  deps: WebhookCommandDeps,
  id: string,
  change: WebhookChange,
): Command<Webhook> {
  return {
    action: WEBHOOK_UPDATE_ACTION,
    objectType: WEBHOOK_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const row = await load(em, id, deps);
      if (change.name !== undefined) row.name = change.name;
      if (change.url !== undefined) row.url = change.url;
      if (change.eventTypes !== undefined) row.eventTypes = change.eventTypes;
      if (change.status !== undefined) row.status = change.status;
      if (change.organizationId !== undefined) row.organizationId = change.organizationId;
      await em.flush();
      return {
        result: row,
        before: null,
        after: { name: row.name, status: row.status, organizationId: row.organizationId ?? null },
      };
    },
  };
}

/** `webhook.delete` — removes the subscription; an unknown one is refused (404). */
export function makeDeleteWebhookCommand(deps: WebhookCommandDeps, id: string): Command<void> {
  return {
    action: WEBHOOK_DELETE_ACTION,
    objectType: WEBHOOK_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const row = await load(em, id, deps);
      const before = { name: row.name };
      em.remove(row);
      await em.flush();
      return { result: undefined, before, after: null };
    },
  };
}

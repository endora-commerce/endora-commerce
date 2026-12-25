import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Migration20261225T223301EmailDeliveryLogLinks } from '@endora-commerce/mod-email/migrations';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/** The delivery log keeps no links and tokens: rows of earlier versions lose theirs. */
describe('email_deliveries — links and tokens of earlier rows', () => {
  let h: BackendServerHandle;
  const ids: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    for (const id of ids) await h.em().execute('delete from "email_deliveries" where "id" = ?', [id]);
    await teardownBackendServer(h);
  });

  async function row(kind: string, context: object | null, messageId = `m-${randomUUID()}`) {
    const id = randomUUID();
    ids.push(id);
    await h.em().execute(
      `insert into "email_deliveries" ("id", "message_id", "recipient", "kind", "status", "context", "attempted_at", "created_at", "updated_at")
       values (?, ?, 'log@example.test', ?, 'sent', ?::jsonb, now(), now(), now())`,
      [id, messageId, kind, context && JSON.stringify(context)],
    );
    return {
      messageId,
      read: async () =>
        (
          await h.em().execute<Array<{ message_id: string; context: unknown }>>(
            'select "message_id", "context" from "email_deliveries" where "id" = ?',
            [id],
          )
        )[0]!,
    };
  }

  async function migrate(): Promise<void> {
    const em = h.em();
    const migration = new Migration20261225T223301EmailDeliveryLogLinks(em.getDriver(), em.config);
    await migration.up();
    for (const query of migration.getQueries()) await em.execute(query as string);
  }

  it('removes the link and keeps the rest, twice over', async () => {
    const link = 'https://shop.example.test/x?token=secret';
    const cleaned = [
      [await row('email_verification', { kind: 'email_verification', customerAccountId: 'c', verifyUrl: link }), { kind: 'email_verification', customerAccountId: 'c' }],
      [await row('customer_email_verification', { customerAccountId: 'c', verifyUrl: link }), { customerAccountId: 'c' }],
      [await row('organization_join_request_email_confirmation', { customerAccountId: 'c', confirmUrl: link }), { customerAccountId: 'c' }],
      [await row('organization_invitation', { invitationId: 'i', acceptUrl: link }), { invitationId: 'i' }],
    ] as const;
    const token = `${'eyJwIjoiY29uZmlybSJ9'}.${randomUUID()}`;
    const confirmation = await row('newsletter_confirmation', null, `newsletter-confirm-${token}`);
    const others = [
      await row('organization_invitation', null),
      await row('organization_invitation', { invitationId: 'i' }),
      await row('order_confirmation', { orderId: 'o', confirmUrl: 'kept' }),
      await row('order_confirmation', null, `newsletter-confirm-${token}`),
    ];
    const before = await Promise.all(others.map((other) => other.read()));

    for (let run = 0; run < 2; run += 1) {
      await migrate();
      for (const [written, context] of cleaned) {
        expect(await written.read()).toEqual({ message_id: written.messageId, context });
      }
      expect((await confirmation.read()).message_id).toBe(
        `newsletter-confirm-${createHash('sha256').update(token, 'utf8').digest('hex')}`,
      );
      expect(await Promise.all(others.map((other) => other.read()))).toEqual(before);
    }
  });
});

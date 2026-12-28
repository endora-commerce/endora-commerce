import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { makeCleanupConfirmationSendsCommand } from '../commands/cleanup-confirmation-sends.command.js';
import { CONFIRMATION_SEND_WINDOW_MS } from '../commands/subscribe-subscriber.command.js';

const PAGE_SIZE = 500;
const DUE_CONDITION = `(
  exists (
    select 1
      from jsonb_array_elements_text("s"."confirmation_sends") as "sent"("at")
     where "sent"."at"::timestamptz <= ?
  )
  or ("s"."pending_signup"->'proposal'->>'expiresAt')::bigint < ?
)`;

export class NewsletterConfirmationSendCleanupService {
  constructor(private readonly deps: { emFactory: () => EntityManager; commandBus: CommandBus; isPresent?: () => boolean }) {}

  /** Only a yes-or-no global read leaves the worker's system scope unopened when idle. */
  async hasWork(): Promise<boolean> {
    const now = Date.now();
    const cutoff = new Date(now - CONFIRMATION_SEND_WINDOW_MS);
    const rows = (await this.deps.emFactory().getConnection().execute(
      `select exists (
         select 1 from "newsletter_subscribers" as "s"
        where ${DUE_CONDITION}
        ) as "any"`,
      [cutoff, Math.floor(now / 1000)],
    )) as Array<{ any: boolean }>;
    return rows[0]?.any === true;
  }

  /** Page over ids; each subscriber is re-read under a Command lock before changing its JSON. */
  async reconcile(now: Date = new Date()): Promise<number> {
    let removed = 0;
    let after: string | null = null;
    const cutoff = new Date(now.getTime() - CONFIRMATION_SEND_WINDOW_MS);
    for (;;) {
      if (this.deps.isPresent?.() === false) break;
      const page = (await this.deps
        .emFactory()
        .getConnection()
        .execute(
          `select "s"."id"
             from "newsletter_subscribers" as "s"
            where (?::uuid is null or "s"."id" > ?::uuid)
               and ${DUE_CONDITION}
            order by "s"."id" asc
            limit ?`,
           [after, after, cutoff, Math.floor(now.getTime() / 1000), PAGE_SIZE],
        )) as Array<{ id: string }>;
      if (page.length === 0) break;
      for (const subscriber of page) {
        if (this.deps.isPresent?.() === false) return removed;
        removed += await this.deps.commandBus.run(makeCleanupConfirmationSendsCommand(subscriber.id, now));
      }
      after = page[page.length - 1]!.id;
      if (page.length < PAGE_SIZE) break;
    }
    return removed;
  }
}

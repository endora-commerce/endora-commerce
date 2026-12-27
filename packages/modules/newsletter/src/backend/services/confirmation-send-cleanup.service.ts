import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { makeCleanupConfirmationSendsCommand } from '../commands/cleanup-confirmation-sends.command.js';
import { CONFIRMATION_SEND_WINDOW_MS } from '../commands/subscribe-subscriber.command.js';

const PAGE_SIZE = 500;

export class NewsletterConfirmationSendCleanupService {
  constructor(private readonly deps: { emFactory: () => EntityManager; commandBus: CommandBus }) {}

  /** Only a yes-or-no global read leaves the worker's system scope unopened when idle. */
  async hasWork(): Promise<boolean> {
    const cutoff = new Date(Date.now() - CONFIRMATION_SEND_WINDOW_MS);
    const rows = (await this.deps.emFactory().getConnection().execute(
      `select exists (
         select 1 from "newsletter_subscribers" as "s",
              jsonb_array_elements_text("s"."confirmation_sends") as "sent"("at")
        where "sent"."at"::timestamptz <= ?
       ) as "any"`,
      [cutoff],
    )) as Array<{ any: boolean }>;
    return rows[0]?.any === true;
  }

  /** Page over ids; each subscriber is re-read under a Command lock before changing its JSON. */
  async reconcile(now: Date = new Date()): Promise<number> {
    let removed = 0;
    let after: string | null = null;
    const cutoff = new Date(now.getTime() - CONFIRMATION_SEND_WINDOW_MS);
    for (;;) {
      const page = (await this.deps
        .emFactory()
        .getConnection()
        .execute(
          `select "s"."id"
             from "newsletter_subscribers" as "s"
            where (?::uuid is null or "s"."id" > ?::uuid)
              and exists (
                select 1
                  from jsonb_array_elements_text("s"."confirmation_sends") as "sent"("at")
                 where "sent"."at"::timestamptz <= ?
              )
            order by "s"."id" asc
            limit ?`,
          [after, after, cutoff, PAGE_SIZE],
        )) as Array<{ id: string }>;
      if (page.length === 0) break;
      for (const subscriber of page) {
        removed += await this.deps.commandBus.run(makeCleanupConfirmationSendsCommand(subscriber.id, now));
      }
      after = page[page.length - 1]!.id;
      if (page.length < PAGE_SIZE) break;
    }
    return removed;
  }
}

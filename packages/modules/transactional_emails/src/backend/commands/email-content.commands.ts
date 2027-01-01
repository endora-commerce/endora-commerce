import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type ResolvedEmailContent } from '@endora-commerce/contracts';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import { cleanEmailBuilderContent } from '@endora-commerce/email-components/tree/clean-stored-html';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { TransactionalEmail } from '../entities/transactional-email.entity.js';
import { TransactionalEmailContent } from '../entities/transactional-email-content.entity.js';
import { assertEmailAssetsLinkable, type EmailAssetVisibility } from '../services/linkable-assets.js';

/**
 * The e-mail body Commands (issue #2474, Constitution XIII). The e-mail editor
 * saves a body for one scope — every channel or one sales channel, in one
 * language — and resets it to what the scope inherits, through `PUT` /
 * `DELETE /api/v1/admin/transactional-emails/:code/content`; each runs one of
 * these, and the Command Bus records the write's one audit entry, with the
 * actor it derives from the request, in the write's own transaction.
 *
 * The action names, the object (`transactional_email`, keyed by the e-mail's
 * code) and the recorded state (`{ scope }`) are the ones the service wrote by
 * hand before. A `TransactionalEmail` and its content rows are `@GlobalEntity`
 * and are about no tenant-scoped record (`specs/conventions/audit-state.md`
 * §5).
 */
export const TRANSACTIONAL_EMAIL_OBJECT_TYPE = 'transactional_email';
export const TRANSACTIONAL_EMAIL_CONTENT_SAVED_ACTION = 'transactional_email.content.saved';
export const TRANSACTIONAL_EMAIL_CONTENT_RESET_ACTION = 'transactional_email.content.reset';

export interface EmailContentScope {
  salesChannelId: string | null;
  language: string;
}

export interface SaveEmailContentValues {
  subject: string;
  content: PuckDataTree;
  expectedVersion?: number;
}

export interface SaveEmailContentDeps {
  /** The tags this e-mail may be edited and stored under (issue #2457). */
  editableLanguagesOf(email: TransactionalEmail): Promise<string[]>;
  /** Issue #1354 — asked before a save stores an asset id none of the e-mail's bodies held. */
  assets: EmailAssetVisibility | undefined;
}

/**
 * The refusal of a save under a language that may not be written (issue #2457): an e-mail's
 * body, and since issue #3776 a block's or template's content, in the same words.
 */
export function languageNotEditable(language: string): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.VALIDATION_FAILED,
    `Language "${language}" is not a content language of any sales channel whose language is enabled.`,
  );
}

async function loadEmailOrThrow(em: EntityManager, code: string): Promise<TransactionalEmail> {
  const email = await em.findOne(TransactionalEmail, { code });
  if (!email) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Transactional email "${code}" not found.`);
  return email;
}

/**
 * `transactional_email.content.saved` — the subject and body for one scope,
 * created or overwritten (its version bumped). A language no sales channel
 * offers, a stale version and an asset id the caller may not see are refused,
 * and a refusal rolls back.
 */
export function makeSaveEmailContentCommand(
  code: string,
  scope: EmailContentScope,
  values: SaveEmailContentValues,
  deps: SaveEmailContentDeps,
): Command<ResolvedEmailContent> {
  return {
    action: TRANSACTIONAL_EMAIL_CONTENT_SAVED_ACTION,
    objectType: TRANSACTIONAL_EMAIL_OBJECT_TYPE,
    objectId: code,
    run: async ({ em }) => {
      const email = await loadEmailOrThrow(em, code);
      if (!(await deps.editableLanguagesOf(email)).includes(scope.language)) {
        throw languageNotEditable(scope.language);
      }
      // What the e-mail already stores is every body it holds — each channel's
      // and language's, and the declared default — so a channel override started
      // from the platform-wide body keeps the images that body already has.
      const stored = await em.find(TransactionalEmailContent, { emailId: email.id });
      await assertEmailAssetsLinkable(deps.assets, values.content, [
        email.defaultContent,
        ...stored.map((body) => body.content),
      ]);
      // Stored as the sent e-mail renders it, so the builder canvas reads the same markup.
      const content = cleanEmailBuilderContent(values.content);
      let row = await em.findOne(TransactionalEmailContent, {
        emailId: email.id,
        salesChannelId: scope.salesChannelId,
        language: scope.language,
      });
      if (row) {
        if (values.expectedVersion !== undefined && values.expectedVersion !== row.version) {
          throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Email content was modified by someone else.');
        }
        row.subject = values.subject;
        row.content = content;
        row.version += 1;
      } else {
        row = em.create(TransactionalEmailContent, {
          emailId: email.id,
          salesChannelId: scope.salesChannelId,
          language: scope.language,
          subject: values.subject,
          content,
          version: 1,
        });
      }
      await em.flush();
      return {
        result: {
          subject: row.subject,
          content: row.content as PuckDataTree,
          source: scope.salesChannelId ? 'channel' : 'global',
          version: row.version,
          language: row.language,
        },
        before: null,
        after: { scope: { salesChannelId: scope.salesChannelId, language: scope.language } },
      };
    },
  };
}

/**
 * `transactional_email.content.reset` — removes the body stored for one scope,
 * so the scope inherits again. A scope with no stored body writes nothing and
 * records nothing. Answers whether a body was removed.
 */
export function makeResetEmailContentCommand(code: string, scope: EmailContentScope): Command<boolean> {
  return {
    action: TRANSACTIONAL_EMAIL_CONTENT_RESET_ACTION,
    objectType: TRANSACTIONAL_EMAIL_OBJECT_TYPE,
    objectId: code,
    run: async ({ em }) => {
      const email = await loadEmailOrThrow(em, code);
      const row = await em.findOne(TransactionalEmailContent, {
        emailId: email.id,
        salesChannelId: scope.salesChannelId,
        language: scope.language,
      });
      if (!row) return { result: false, skipAudit: true };
      em.remove(row);
      await em.flush();
      return {
        result: true,
        before: null,
        after: { scope: { salesChannelId: scope.salesChannelId, language: scope.language } },
      };
    },
  };
}

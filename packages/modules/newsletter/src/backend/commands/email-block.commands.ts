import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { NewsletterEmailBlock } from '../entities/newsletter-email-block.entity.js';
import { ChangedFields, emailBlockSnapshot } from './content-audit-state.js';

/**
 * The three e-mail block Commands (feature 048 US5, issue #1395, Principle
 * XIII). objectType `newsletter_email_block`, objectId the block id; one entry
 * each, naming the code, flags, version and, for a change, the changed fields —
 * never the name, description or content.
 *
 * `content` arrives as the stored envelope: the service wraps and cleans the
 * builder tree before the Command runs.
 */

const OBJECT_TYPE = 'newsletter_email_block';

export interface CreateEmailBlockInput {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly content: Record<string, unknown>;
}

export interface UpdateEmailBlockInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly active?: boolean | undefined;
  readonly content?: Record<string, unknown> | undefined;
}

export function makeCreateEmailBlockCommand(input: CreateEmailBlockInput): Command<NewsletterEmailBlock> {
  return {
    action: 'newsletter_email_block.create',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      // `blockCode`, not `code`: the error envelope reads `details.code` as the
      // refusal token that picks the sentence.
      if (await em.findOne(NewsletterEmailBlock, { code: input.code })) {
        throw new HttpError(409, ERROR_CODES.NEWSLETTER_EMAIL_BLOCK_CODE_TAKEN, 'Block code already exists.', {
          blockCode: input.code,
        });
      }
      const block = em.create(NewsletterEmailBlock, {
        id: input.id,
        code: input.code,
        name: input.name,
        description: input.description,
        content: input.content,
      });
      await em.flush();
      return { result: block, before: null, after: emailBlockSnapshot(block) };
    },
  };
}

export function makeUpdateEmailBlockCommand(input: UpdateEmailBlockInput): Command<NewsletterEmailBlock> {
  return {
    action: 'newsletter_email_block.update',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const block = await loadBlock(em, input.id);
      if (block.version !== input.expectedVersion) {
        throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Block was modified.');
      }
      const before = emailBlockSnapshot(block);
      const changed = new ChangedFields();
      if (input.name !== undefined) {
        changed.note('name', block.name, input.name);
        block.name = input.name;
      }
      if (input.description !== undefined) {
        changed.note('description', block.description, input.description);
        block.description = input.description;
      }
      if (input.active !== undefined) {
        changed.note('active', block.active, input.active);
        block.active = input.active;
      }
      if (input.content !== undefined) {
        changed.note('content', block.content, input.content);
        block.content = input.content;
      }
      block.version += 1;
      await em.flush();
      return { result: block, before, after: { ...emailBlockSnapshot(block), changedFields: changed.sorted } };
    },
  };
}

export function makeDeleteEmailBlockCommand(input: { readonly id: string }): Command<void> {
  return {
    action: 'newsletter_email_block.delete',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const block = await loadBlock(em, input.id);
      if (block.isSystem) {
        throw new HttpError(422, ERROR_CODES.NEWSLETTER_EMAIL_BLOCK_SYSTEM, 'System blocks cannot be deleted.', {
          blockId: block.id,
          blockCode: block.code,
        });
      }
      const before = emailBlockSnapshot(block);
      em.remove(block);
      await em.flush();
      return { result: undefined, before, after: null };
    },
  };
}

async function loadBlock(em: EntityManager, id: string): Promise<NewsletterEmailBlock> {
  const block = isUuidShape(id) ? await em.findOne(NewsletterEmailBlock, { id }) : null;
  if (!block) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Block not found.');
  return block;
}

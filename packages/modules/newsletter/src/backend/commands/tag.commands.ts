import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  type CreateNewsletterTagRequest,
  type UpdateNewsletterTagRequest,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { NewsletterTag } from '../entities/newsletter-tag.entity.js';
import { ChangedFields, tagSnapshot } from './content-audit-state.js';

/**
 * The three tag Commands (feature 048 US3, issue #1395, Principle XIII).
 * objectType `newsletter_tag`, objectId the tag id; one entry each, naming the
 * code and, for a change, the changed fields — never the name or description.
 */

const OBJECT_TYPE = 'newsletter_tag';

export function makeCreateTagCommand(input: CreateNewsletterTagRequest & { readonly id: string }): Command<NewsletterTag> {
  return {
    action: 'newsletter_tag.create',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      // `tagCode`, not `code`: the error envelope reads `details.code` as the
      // refusal token that picks the sentence.
      if (await em.findOne(NewsletterTag, { code: input.code })) {
        throw new HttpError(409, ERROR_CODES.NEWSLETTER_TAG_CODE_TAKEN, 'Tag code already exists.', {
          tagCode: input.code,
        });
      }
      const tag = em.create(NewsletterTag, {
        id: input.id,
        code: input.code,
        name: input.name,
        description: input.description ?? null,
      });
      await em.flush();
      return { result: tag, before: null, after: tagSnapshot(tag) };
    },
  };
}

export function makeUpdateTagCommand(input: UpdateNewsletterTagRequest & { readonly id: string }): Command<NewsletterTag> {
  return {
    action: 'newsletter_tag.update',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const tag = await loadTag(em, input.id);
      const before = tagSnapshot(tag);
      const changed = new ChangedFields();
      if (input.name !== undefined) {
        changed.note('name', tag.name, input.name);
        tag.name = input.name;
      }
      if (input.description !== undefined) {
        changed.note('description', tag.description, input.description);
        tag.description = input.description;
      }
      await em.flush();
      return { result: tag, before, after: { ...tagSnapshot(tag), changedFields: changed.sorted } };
    },
  };
}

export function makeDeleteTagCommand(input: { readonly id: string }): Command<void> {
  return {
    action: 'newsletter_tag.delete',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const tag = await loadTag(em, input.id);
      // Refused while a campaign target or an automation trigger names it.
      const refs = (await em.getConnection().execute(
        `select 1 from newsletter_campaigns where target_tag_ids @> ?::jsonb
         union all
         select 1 from newsletter_automations where trigger_tag_ids @> ?::jsonb limit 1`,
        [JSON.stringify([tag.id]), JSON.stringify([tag.id])],
        'all',
        em.getTransactionContext(),
      )) as unknown[];
      if (refs.length > 0) {
        throw new HttpError(409, ERROR_CODES.NEWSLETTER_TAG_IN_USE, 'Tag is used by a campaign or automation.', {
          tagId: tag.id,
          tagCode: tag.code,
        });
      }
      const before = tagSnapshot(tag);
      // Subscriber-tag bridge rows cascade via FK.
      em.remove(tag);
      await em.flush();
      return { result: undefined, before, after: null };
    },
  };
}

async function loadTag(em: EntityManager, id: string): Promise<NewsletterTag> {
  const tag = isUuidShape(id) ? await em.findOne(NewsletterTag, { id }) : null;
  if (!tag) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Tag not found.');
  return tag;
}

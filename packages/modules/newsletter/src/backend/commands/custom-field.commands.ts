import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  type CreateNewsletterCustomFieldRequest,
  type UpdateNewsletterCustomFieldRequest,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { NewsletterCustomField } from '../entities/newsletter-custom-field.entity.js';
import { ChangedFields, customFieldSnapshot } from './content-audit-state.js';

/**
 * The three custom-field definition Commands (feature 048 US3, issue #1395,
 * Principle XIII). objectType `newsletter_custom_field`, objectId the
 * definition id; one entry each, naming the key and type — never the label.
 */

const OBJECT_TYPE = 'newsletter_custom_field';

export function makeCreateCustomFieldCommand(
  input: CreateNewsletterCustomFieldRequest & { readonly id: string },
): Command<NewsletterCustomField> {
  return {
    action: 'newsletter_custom_field.create',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      if (await em.findOne(NewsletterCustomField, { key: input.key })) {
        throw new HttpError(409, ERROR_CODES.NEWSLETTER_CUSTOM_FIELD_KEY_TAKEN, 'Field key already exists.', {
          key: input.key,
        });
      }
      const field = em.create(NewsletterCustomField, {
        id: input.id,
        key: input.key,
        label: input.label,
        type: input.type,
      });
      await em.flush();
      return { result: field, before: null, after: customFieldSnapshot(field) };
    },
  };
}

export function makeUpdateCustomFieldCommand(
  input: UpdateNewsletterCustomFieldRequest & { readonly id: string },
): Command<NewsletterCustomField> {
  return {
    action: 'newsletter_custom_field.update',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const field = await loadField(em, input.id);
      const before = customFieldSnapshot(field);
      const changed = new ChangedFields();
      if (input.label !== undefined) {
        changed.note('label', field.label, input.label);
        field.label = input.label;
      }
      await em.flush();
      return { result: field, before, after: { ...customFieldSnapshot(field), changedFields: changed.sorted } };
    },
  };
}

export function makeDeleteCustomFieldCommand(input: { readonly id: string }): Command<void> {
  return {
    action: 'newsletter_custom_field.delete',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const field = await loadField(em, input.id);
      const before = customFieldSnapshot(field);
      em.remove(field);
      await em.flush();
      return { result: undefined, before, after: null };
    },
  };
}

async function loadField(em: EntityManager, id: string): Promise<NewsletterCustomField> {
  const field = isUuidShape(id) ? await em.findOne(NewsletterCustomField, { id }) : null;
  if (!field) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Field not found.');
  return field;
}

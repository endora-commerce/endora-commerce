import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CreateEmailTemplateRequest,
  type PatchEmailTemplateRequest,
  type PutEmailBlockContentRequest,
  isUuidShape,
} from '@endora-commerce/contracts';
import { cleanEmailBuilderContent } from '@endora-commerce/email-components/tree/clean-stored-html';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { EmailTemplate } from '../entities/email-template.entity.js';
import { EmailTemplateSalesChannel } from '../entities/email-template-sales-channel.entity.js';
import { assertEmailAssetsLinkable, type EmailAssetVisibility } from '../services/linkable-assets.js';
import type { FragmentEditableLanguages } from '../services/content-language.js';
import { languageNotEditable } from './email-content.commands.js';

/**
 * The reusable e-mail template Commands (issue #2474, Constitution XIII). The
 * template screens create, edit, fill and remove a template through
 * `POST` / `PATCH` / `PUT …/content/:language` / `DELETE
 * /api/v1/admin/transactional-emails/templates…`; each runs one of these, and
 * the Command Bus records the write's one audit entry, with the actor it
 * derives from the request, in the write's own transaction.
 *
 * The action names, the object (`email_template`, keyed by the template's id)
 * and the recorded state are the ones the service wrote by hand before. An
 * `EmailTemplate` is `@GlobalEntity` and is about no tenant-scoped record
 * (`specs/conventions/audit-state.md` §5).
 */
export const EMAIL_TEMPLATE_OBJECT_TYPE = 'email_template';
export const EMAIL_TEMPLATE_CREATE_ACTION = 'email_template.create';
export const EMAIL_TEMPLATE_UPDATE_ACTION = 'email_template.update';
export const EMAIL_TEMPLATE_SET_CONTENT_ACTION = 'email_template.set_content';
export const EMAIL_TEMPLATE_DELETE_ACTION = 'email_template.delete';

async function loadOrThrow(em: EntityManager, id: string): Promise<EmailTemplate> {
  if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Email template ${id} not found.`);
  const template = await em.findOne(EmailTemplate, { id });
  if (!template) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Email template ${id} not found.`);
  return template;
}

function stale(template: EmailTemplate, expectedVersion: number | undefined): void {
  if (expectedVersion !== undefined && expectedVersion !== template.version) {
    throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Template was modified by someone else.');
  }
}

/**
 * `email_template.create` — a new template and its sales-channel links. A code
 * already in use is refused `409`, and the refusal rolls back.
 *
 * @param id the new template's id, chosen before the Command runs so the entry
 *   is recorded against it.
 */
export function makeCreateEmailTemplateCommand(
  req: CreateEmailTemplateRequest & { languages: string[] },
  id: string,
): Command<string> {
  return {
    action: EMAIL_TEMPLATE_CREATE_ACTION,
    objectType: EMAIL_TEMPLATE_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const existing = await em.findOne(EmailTemplate, { code: req.code });
      if (existing) {
        throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, `Template code "${req.code}" already exists.`);
      }
      const template = em.create(EmailTemplate, {
        id,
        code: req.code,
        name: req.name,
        description: req.description ?? null,
        content: { schema_version: 1, languages: {} },
        languages: req.languages,
        isSystem: false,
        version: 1,
      });
      // The template first: a link names it by a plain id, not a relation, so
      // the unit of work does not order the two inserts on its own.
      await em.persist(template).flush();
      for (const scId of req.salesChannelIds ?? []) {
        em.persist(em.create(EmailTemplateSalesChannel, { templateId: id, salesChannelId: scId, code: template.code }));
      }
      await em.flush();
      return { result: id, before: null, after: { code: template.code, name: template.name } };
    },
  };
}

/**
 * `email_template.update` — the name, description and sales-channel links. A
 * system template keeps its links. A patch that changes nothing still records
 * its entry, as before.
 */
export function makePatchEmailTemplateCommand(id: string, req: PatchEmailTemplateRequest): Command<string> {
  return {
    action: EMAIL_TEMPLATE_UPDATE_ACTION,
    objectType: EMAIL_TEMPLATE_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const template = await loadOrThrow(em, id);
      stale(template, req.expectedVersion);
      if (req.name !== undefined) template.name = req.name;
      if (req.description !== undefined) template.description = req.description;
      if (req.salesChannelIds !== undefined && !template.isSystem) {
        const current = await em.find(EmailTemplateSalesChannel, { templateId: template.id });
        await em.remove(current).flush();
        for (const scId of req.salesChannelIds) {
          em.persist(
            em.create(EmailTemplateSalesChannel, { templateId: template.id, salesChannelId: scId, code: template.code }),
          );
        }
      }
      await em.flush();
      return { result: template.id, before: null, after: { code: template.code, name: template.name } };
    },
  };
}

/**
 * `email_template.set_content` — one language's tree, stored as the sent
 * e-mail renders it, and the version bumped. Issue #1354: an asset id the
 * template did not already hold is asked about first; a hidden or missing one
 * is refused and the refusal rolls back.
 *
 * Issue #3776: a language the template does not hold yet is added only when it is
 * one of its editable languages (`editableLanguagesOf`); any other is refused
 * `422`, as an e-mail body's save is, and nothing is written.
 */
export function makeSetEmailTemplateContentCommand(
  id: string,
  language: string,
  req: PutEmailBlockContentRequest,
  assets: EmailAssetVisibility | undefined,
  editableLanguagesOf: FragmentEditableLanguages,
): Command<string> {
  return {
    action: EMAIL_TEMPLATE_SET_CONTENT_ACTION,
    objectType: EMAIL_TEMPLATE_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const template = await loadOrThrow(em, id);
      // Issue #3776 — a language it holds stays writable; any other must be offered.
      if (!template.languages.includes(language)) {
        const linked = (await em.find(EmailTemplateSalesChannel, { templateId: template.id })).map((row) => row.salesChannelId);
        if (!(await editableLanguagesOf(template.languages, linked)).includes(language)) {
          throw languageNotEditable(language);
        }
      }
      stale(template, req.expectedVersion);
      await assertEmailAssetsLinkable(assets, req.content, [template.content]);
      const env = (template.content as { schema_version?: number; languages?: Record<string, unknown> }) ?? {};
      // Stored as the sent e-mail renders it, so the builder canvas reads the same markup.
      const languages = { ...(env.languages ?? {}), [language]: cleanEmailBuilderContent(req.content) };
      template.content = { schema_version: env.schema_version ?? 1, languages };
      if (!template.languages.includes(language)) template.languages = [...template.languages, language];
      template.version += 1;
      await em.flush();
      return { result: template.id, before: null, after: { language, version: template.version } };
    },
  };
}

/**
 * `email_template.delete` — the template and its sales-channel links. A
 * system template is refused `409` before anything is written.
 */
export function makeDeleteEmailTemplateCommand(id: string): Command<void> {
  return {
    action: EMAIL_TEMPLATE_DELETE_ACTION,
    objectType: EMAIL_TEMPLATE_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const template = await loadOrThrow(em, id);
      // `templateCode`, not `code`: the error envelope reads `details.code` as
      // the refusal token that picks the sentence (issue #638).
      if (template.isSystem) {
        throw new HttpError(
          409,
          ERROR_CODES.TRANSACTIONAL_EMAIL_SYSTEM_TEMPLATE,
          'System templates cannot be deleted.',
          { templateId: template.id, templateCode: template.code },
        );
      }
      const bridges = await em.find(EmailTemplateSalesChannel, { templateId: template.id });
      em.remove([...bridges, template]);
      await em.flush();
      return { result: undefined, before: { code: template.code }, after: null };
    },
  };
}

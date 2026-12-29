import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CreateEmailBlockRequest,
  type PatchEmailBlockRequest,
  type PutEmailBlockContentRequest,
  isUuidShape,
} from '@endora-commerce/contracts';
import { cleanEmailBuilderContent } from '@endora-commerce/email-components/tree/clean-stored-html';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { EmailBlock } from '../entities/email-block.entity.js';
import { EmailBlockSalesChannel } from '../entities/email-block-sales-channel.entity.js';
import { assertEmailAssetsLinkable, type EmailAssetVisibility } from '../services/linkable-assets.js';
import type { FragmentEditableLanguages } from '../services/content-language.js';
import { languageNotEditable } from './email-content.commands.js';

/**
 * The reusable e-mail block Commands (issue #2474, Constitution XIII). The
 * block screens create, edit, fill and remove a block through
 * `POST` / `PATCH` / `PUT …/content/:language` / `DELETE
 * /api/v1/admin/transactional-emails/blocks…`; each runs one of these, and the
 * Command Bus records the write's one audit entry, with the actor it derives
 * from the request, in the write's own transaction.
 *
 * The action names, the object (`email_block`, keyed by the block's id) and
 * the recorded state are the ones the service wrote by hand before. An
 * `EmailBlock` is `@GlobalEntity` and is about no tenant-scoped record
 * (`specs/conventions/audit-state.md` §5).
 */
export const EMAIL_BLOCK_OBJECT_TYPE = 'email_block';
export const EMAIL_BLOCK_CREATE_ACTION = 'email_block.create';
export const EMAIL_BLOCK_UPDATE_ACTION = 'email_block.update';
export const EMAIL_BLOCK_SET_CONTENT_ACTION = 'email_block.set_content';
export const EMAIL_BLOCK_DELETE_ACTION = 'email_block.delete';

async function loadOrThrow(em: EntityManager, id: string): Promise<EmailBlock> {
  if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Email block ${id} not found.`);
  const block = await em.findOne(EmailBlock, { id });
  if (!block) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Email block ${id} not found.`);
  return block;
}

function stale(block: EmailBlock, expectedVersion: number | undefined): void {
  if (expectedVersion !== undefined && expectedVersion !== block.version) {
    throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Block was modified by someone else.');
  }
}

/**
 * `email_block.create` — a new block and its sales-channel links. A code
 * already in use is refused `409`, and the refusal rolls back.
 *
 * @param id the new block's id, chosen before the Command runs so the entry is
 *   recorded against it.
 */
export function makeCreateEmailBlockCommand(
  req: CreateEmailBlockRequest & { languages: string[] },
  id: string,
): Command<string> {
  return {
    action: EMAIL_BLOCK_CREATE_ACTION,
    objectType: EMAIL_BLOCK_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const existing = await em.findOne(EmailBlock, { code: req.code });
      if (existing) throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, `Block code "${req.code}" already exists.`);
      const block = em.create(EmailBlock, {
        id,
        code: req.code,
        name: req.name,
        description: req.description ?? null,
        active: req.active ?? true,
        content: { schema_version: 1, languages: {} },
        languages: req.languages,
        isSystem: false,
        version: 1,
      });
      // The block first: a link names it by a plain id, not a relation, so the
      // unit of work does not order the two inserts on its own.
      await em.persist(block).flush();
      for (const scId of req.salesChannelIds ?? []) {
        em.persist(em.create(EmailBlockSalesChannel, { blockId: id, salesChannelId: scId, code: block.code }));
      }
      await em.flush();
      return { result: id, before: null, after: { code: block.code, name: block.name } };
    },
  };
}

/**
 * `email_block.update` — the name, description, active flag and sales-channel
 * links. A system block keeps its active flag and links. A patch that changes
 * nothing still records its entry, as before.
 */
export function makePatchEmailBlockCommand(id: string, req: PatchEmailBlockRequest): Command<string> {
  return {
    action: EMAIL_BLOCK_UPDATE_ACTION,
    objectType: EMAIL_BLOCK_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const block = await loadOrThrow(em, id);
      stale(block, req.expectedVersion);
      if (req.name !== undefined) block.name = req.name;
      if (req.description !== undefined) block.description = req.description;
      if (req.active !== undefined && !block.isSystem) block.active = req.active;
      if (req.salesChannelIds !== undefined && !block.isSystem) {
        const current = await em.find(EmailBlockSalesChannel, { blockId: block.id });
        await em.remove(current).flush();
        for (const scId of req.salesChannelIds) {
          em.persist(em.create(EmailBlockSalesChannel, { blockId: block.id, salesChannelId: scId, code: block.code }));
        }
      }
      await em.flush();
      return { result: block.id, before: null, after: { code: block.code, name: block.name } };
    },
  };
}

/**
 * `email_block.set_content` — one language's tree, stored as the sent e-mail
 * renders it, and the version bumped. Issue #1354: an asset id the block did
 * not already hold is asked about first; a hidden or missing one is refused
 * and the refusal rolls back.
 *
 * Issue #3776: a language the block does not hold yet is added only when it is
 * one of its editable languages (`editableLanguagesOf`); any other is refused
 * `422`, as an e-mail body's save is, and nothing is written.
 */
export function makeSetEmailBlockContentCommand(
  id: string,
  language: string,
  req: PutEmailBlockContentRequest,
  assets: EmailAssetVisibility | undefined,
  editableLanguagesOf: FragmentEditableLanguages,
): Command<string> {
  return {
    action: EMAIL_BLOCK_SET_CONTENT_ACTION,
    objectType: EMAIL_BLOCK_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const block = await loadOrThrow(em, id);
      // Issue #3776 — a language it holds stays writable; any other must be offered.
      if (!block.languages.includes(language)) {
        const linked = (await em.find(EmailBlockSalesChannel, { blockId: block.id })).map((row) => row.salesChannelId);
        if (!(await editableLanguagesOf(block.languages, linked)).includes(language)) {
          throw languageNotEditable(language);
        }
      }
      stale(block, req.expectedVersion);
      await assertEmailAssetsLinkable(assets, req.content, [block.content]);
      const env = (block.content as { schema_version?: number; languages?: Record<string, unknown> }) ?? {};
      // Stored as the sent e-mail renders it, so the builder canvas reads the same markup.
      const languages = { ...(env.languages ?? {}), [language]: cleanEmailBuilderContent(req.content) };
      block.content = { schema_version: env.schema_version ?? 1, languages };
      if (!block.languages.includes(language)) block.languages = [...block.languages, language];
      block.version += 1;
      await em.flush();
      return { result: block.id, before: null, after: { language, version: block.version } };
    },
  };
}

/**
 * `email_block.delete` — the block and its sales-channel links. A system block
 * is refused `409` before anything is written.
 */
export function makeDeleteEmailBlockCommand(id: string): Command<void> {
  return {
    action: EMAIL_BLOCK_DELETE_ACTION,
    objectType: EMAIL_BLOCK_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const block = await loadOrThrow(em, id);
      // `blockCode`, not `code`: the error envelope reads `details.code` as the
      // refusal token that picks the sentence (issue #638).
      if (block.isSystem) {
        throw new HttpError(409, ERROR_CODES.TRANSACTIONAL_EMAIL_SYSTEM_BLOCK, 'System blocks cannot be deleted.', {
          blockId: block.id,
          blockCode: block.code,
        });
      }
      const bridges = await em.find(EmailBlockSalesChannel, { blockId: block.id });
      em.remove([...bridges, block]);
      await em.flush();
      return { result: undefined, before: { code: block.code }, after: null };
    },
  };
}

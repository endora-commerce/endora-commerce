/**
 * Content resolver — feature 047 (R5/US1/US2), issue #2457.
 *
 * Resolves the effective subject + content for an email definition at a given
 * scope and language. Language beats scope (`pickContentLanguage`): the
 * reader's language across the per-channel override, the global override and
 * the module default, then English across the same three, then the e-mail's
 * first language. The language reported is the one that answered.
 */

import type { EntityManager } from '@mikro-orm/postgresql';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import type { TransactionalEmail } from '../entities/transactional-email.entity.js';
import { TransactionalEmailContent } from '../entities/transactional-email-content.entity.js';
import { pickContentLanguage } from './content-language.js';

export type ContentSource = 'channel' | 'global' | 'default';

export interface ResolvedContent {
  subject: string;
  content: PuckDataTree;
  source: ContentSource;
  version: number | null;
  /** The language of the body that answered — not necessarily the one asked for. */
  language: string;
}

export interface ResolveOptions {
  salesChannelId: string | null;
  language: string;
  /** The e-mail's first language: the last language asked when neither the reader's nor English answers. */
  fallbackLanguage?: string;
}

function envelopeLanguages(envelope: unknown): Record<string, unknown> {
  if (!envelope || typeof envelope !== 'object') return {};
  const langs = (envelope as { languages?: Record<string, unknown> }).languages;
  return langs && typeof langs === 'object' ? langs : {};
}

/** The languages the module default holds a content tree in. */
function defaultLanguages(email: TransactionalEmail): string[] {
  return Object.entries(envelopeLanguages(email.defaultContent))
    .filter(([, tree]) => tree !== null && typeof tree === 'object')
    .map(([language]) => language);
}

function defaultSubject(email: TransactionalEmail, language: string): string {
  const map = email.defaultSubject ?? {};
  return map[language] ?? Object.values(map)[0] ?? '';
}

function defaultContent(email: TransactionalEmail, language: string): PuckDataTree {
  const tree = envelopeLanguages(email.defaultContent)[language];
  return tree && typeof tree === 'object' ? (tree as PuckDataTree) : { root: { props: {} }, content: [] };
}

export class ContentResolver {
  /** The languages the e-mail has a body in at this scope: the shipped ones first, then the stored ones. */
  async storedLanguages(em: EntityManager, email: TransactionalEmail, salesChannelId: string | null): Promise<string[]> {
    const rows = await em.find(TransactionalEmailContent, {
      emailId: email.id,
      salesChannelId: salesChannelId === null ? null : { $in: [salesChannelId, null] },
    });
    return [...new Set([...defaultLanguages(email), ...rows.map((row) => row.language)])];
  }

  async resolve(
    em: EntityManager,
    email: TransactionalEmail,
    opts: ResolveOptions,
  ): Promise<ResolvedContent> {
    const channelRows = opts.salesChannelId
      ? await em.find(TransactionalEmailContent, { emailId: email.id, salesChannelId: opts.salesChannelId })
      : [];
    const globalRows = await em.find(TransactionalEmailContent, { emailId: email.id, salesChannelId: null });

    const picked = pickContentLanguage<ContentSource>(
      [
        { scope: 'channel', languages: channelRows.map((row) => row.language) },
        { scope: 'global', languages: globalRows.map((row) => row.language) },
        { scope: 'default', languages: defaultLanguages(email) },
      ],
      opts.language,
      opts.fallbackLanguage,
    );

    if (picked && picked.scope !== 'default') {
      const rows = picked.scope === 'channel' ? channelRows : globalRows;
      const row = rows.find((candidate) => candidate.language === picked.language)!;
      return {
        subject: row.subject,
        content: row.content as PuckDataTree,
        source: picked.scope,
        version: row.version,
        language: row.language,
      };
    }

    // The module default — also when nothing fits at all, which a definition
    // without a single content tree is the only way to reach.
    const language = picked?.language ?? opts.fallbackLanguage ?? opts.language;
    return {
      subject: defaultSubject(email, language),
      content: defaultContent(email, language),
      source: 'default',
      version: null,
      language,
    };
  }
}

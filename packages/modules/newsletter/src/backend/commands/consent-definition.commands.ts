import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  type InlineRichText,
  type NewsletterConsentTexts,
  type NewsletterConsentType,
} from '@endora-commerce/contracts';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { NewsletterConsentDefinition } from '../entities/newsletter-consent-definition.entity.js';
import { NEWSLETTER_CONSENT_MEMBER_TYPE } from '../services/consent-catalog.service.js';
import { normaliseConsentText } from '../services/consent-text.js';
import { consentDefinitionSnapshot } from './consent-audit-state.js';

/**
 * The four consent-definition Commands (`specs/196-newsletter-consents/`
 * `contracts/commands-and-audit.md` §1, Principle XIII). objectType
 * `newsletter_consent_definition`, objectId the definition id; one entry each.
 *
 * Channels are written through the platform's membership accessor on the
 * Command's own manager, so the bridge rows and the accessor's own
 * `sales_channel.membership.changed` entries commit or roll back with the
 * definition (Principle XII, issue #1926).
 *
 * What the service resolves before a Command runs — the platform's default
 * language and the languages it knows, whether the named channels exist —
 * arrives in {@link ConsentDefinitionCommandDeps}; what only the row can answer
 * (the code taken, the version, granted) is decided here, inside the
 * transaction.
 */

export interface ConsentDefinitionCommandDeps {
  readonly membership: Pick<
    SalesChannelMembershipPort,
    'listChannelsForEntity' | 'replaceChannelsForEntity' | 'clearChannelsForEntity'
  >;
  /** The platform default language, whose text every definition holds. */
  readonly defaultLanguage: string;
  /** Every language the platform knows; a text in any other is refused. */
  readonly knownLanguages: readonly string[];
}

export interface CreateConsentDefinitionInput {
  readonly id: string;
  readonly code: string;
  readonly type: NewsletterConsentType;
  readonly texts: NewsletterConsentTexts;
  readonly required: boolean;
  readonly active: boolean;
  readonly salesChannelIds: readonly string[];
}

export interface UpdateConsentDefinitionInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly type?: NewsletterConsentType | undefined;
  readonly texts?: NewsletterConsentTexts | undefined;
  readonly required?: boolean | undefined;
  readonly active?: boolean | undefined;
  readonly salesChannelIds?: readonly string[] | undefined;
}

const OBJECT_TYPE = 'newsletter_consent_definition';

export function makeCreateConsentDefinitionCommand(
  input: CreateConsentDefinitionInput,
  deps: ConsentDefinitionCommandDeps,
): Command<NewsletterConsentDefinition> {
  return {
    action: 'newsletter_consent_definition.create',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async (ctx) => {
      const { em } = ctx;
      // `consentCode`, not `code`: the envelope reads `details.code` as the refusal token.
      if (await em.findOne(NewsletterConsentDefinition, { code: input.code })) {
        throw new HttpError(409, ERROR_CODES.NEWSLETTER_CONSENT_CODE_TAKEN, 'A consent with this code already exists.', {
          consentCode: input.code,
        });
      }
      const texts = normaliseTexts(input.texts, deps);
      const existing = await em.find(NewsletterConsentDefinition, {});
      const position = existing.reduce((max, row) => Math.max(max, row.position + 1), 0);
      const now = new Date();
      const definition = em.create(NewsletterConsentDefinition, {
        id: input.id,
        code: input.code,
        type: input.type,
        texts,
        required: input.required,
        active: input.active,
        position,
        reviewedAt: now,
        firstGrantedAt: null,
        version: 1,
        createdAt: now,
        updatedAt: now,
      });
      await em.flush();
      await writeChannels(ctx, deps, input.id, input.salesChannelIds, false);
      const { reviewed: _reviewed, ...after } = consentDefinitionSnapshot(definition, input.salesChannelIds);
      return { result: definition, before: null, after };
    },
  };
}

export function makeUpdateConsentDefinitionCommand(
  input: UpdateConsentDefinitionInput,
  deps: ConsentDefinitionCommandDeps,
): Command<NewsletterConsentDefinition> {
  return {
    action: 'newsletter_consent_definition.update',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async (ctx) => {
      const { em } = ctx;
      const definition = await loadDefinition(em, input.id);
      if (definition.version !== input.expectedVersion) {
        throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'The consent was modified.');
      }
      const channelsBefore = await channelIdsOf(deps, definition.id);
      const before = consentDefinitionSnapshot(definition, channelsBefore);
      const changed = new Set<string>();

      if (input.type !== undefined && input.type !== definition.type) {
        changed.add('type');
        definition.type = input.type;
      }
      if (input.required !== undefined && input.required !== definition.required) {
        changed.add('required');
        definition.required = input.required;
      }
      if (input.active !== undefined && input.active !== definition.active) {
        changed.add('active');
        definition.active = input.active;
      }
      if (input.texts !== undefined) {
        const texts = normaliseTexts(input.texts, deps);
        for (const language of new Set([...Object.keys(definition.texts), ...Object.keys(texts)])) {
          if (JSON.stringify(definition.texts[language] ?? null) !== JSON.stringify(texts[language] ?? null)) {
            changed.add(`texts.${language}`);
          }
        }
        definition.texts = texts;
      }
      let channelsAfter = channelsBefore;
      if (input.salesChannelIds !== undefined) {
        channelsAfter = [...new Set(input.salesChannelIds)];
        if (!sameSet(channelsBefore, channelsAfter)) changed.add('salesChannelIds');
      }
      definition.reviewedAt = new Date();
      definition.version += 1;
      await em.flush();
      if (input.salesChannelIds !== undefined && changed.has('salesChannelIds')) {
        await writeChannels(ctx, deps, definition.id, channelsAfter, true);
      }
      return {
        result: definition,
        before,
        after: { ...consentDefinitionSnapshot(definition, channelsAfter), changedFields: [...changed].sort() },
      };
    },
  };
}

export function makeMoveConsentDefinitionCommand(input: {
  readonly id: string;
  readonly position: number;
  readonly expectedVersion: number;
}): Command<NewsletterConsentDefinition> {
  return {
    action: 'newsletter_consent_definition.move',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const definition = await loadDefinition(em, input.id);
      if (definition.version !== input.expectedVersion) {
        throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'The consent was modified.');
      }
      const before = { code: definition.code, position: definition.position };
      const others = sortByPosition(await em.find(NewsletterConsentDefinition, {})).filter((row) => row.id !== definition.id);
      const target = Math.min(input.position, others.length);
      others.splice(target, 0, definition);
      renumber(others);
      definition.version += 1;
      await em.flush();
      return { result: definition, before, after: { code: definition.code, position: definition.position } };
    },
  };
}

export function makeDeleteConsentDefinitionCommand(
  input: { readonly id: string },
  deps: ConsentDefinitionCommandDeps,
): Command<NewsletterConsentDefinition> {
  return {
    action: 'newsletter_consent_definition.delete',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async (ctx) => {
      const { em } = ctx;
      const definition = await loadDefinition(em, input.id);
      // The platform hydrates a null column as `undefined` (`forceUndefined`), so truthiness, not `!== null`.
      if (definition.firstGrantedAt) {
        throw new HttpError(
          409,
          ERROR_CODES.NEWSLETTER_CONSENT_GRANTED,
          'This consent has been given and cannot be deleted. Deactivate it instead.',
          { consentCode: definition.code },
        );
      }
      const channels = await channelIdsOf(deps, definition.id);
      const before = consentDefinitionSnapshot(definition, channels);
      // Through the accessor first, so the membership removal is audited by it
      // (Principle XII); the bridge's cascade is only the backstop.
      if (channels.length > 0) {
        await deps.membership.clearChannelsForEntity(NEWSLETTER_CONSENT_MEMBER_TYPE, definition.id, mutation(ctx));
      }
      em.remove(definition);
      renumber(sortByPosition(await em.find(NewsletterConsentDefinition, {})).filter((row) => row.id !== definition.id));
      await em.flush();
      return { result: definition, before, after: null };
    },
  };
}

async function loadDefinition(em: EntityManager, id: string): Promise<NewsletterConsentDefinition> {
  const definition = isUuidShape(id) ? await em.findOne(NewsletterConsentDefinition, { id }) : null;
  if (!definition) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Consent not found.');
  return definition;
}

/**
 * Normalise every language's text; refuse a language the platform does not
 * know; drop a language whose text is empty (it becomes untranslated); and
 * refuse a map without the default language's text.
 */
function normaliseTexts(texts: NewsletterConsentTexts, deps: ConsentDefinitionCommandDeps): Record<string, InlineRichText> {
  const unknown = Object.keys(texts).filter((language) => !deps.knownLanguages.includes(language));
  if (unknown.length > 0) {
    throw new HttpError(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      'The consent text names a language the platform does not have.',
      unknown.map((language) => ({ path: `texts.${language}`, issue: 'unknown_language' })),
    );
  }
  const normalised: Record<string, InlineRichText> = {};
  for (const [language, document] of Object.entries(texts)) {
    const kept = normaliseConsentText(document);
    if (kept !== null) normalised[language] = kept;
  }
  if (normalised[deps.defaultLanguage] === undefined) {
    throw new HttpError(
      422,
      ERROR_CODES.NEWSLETTER_CONSENT_TEXT_MISSING,
      'The consent needs its text in the default language.',
      { language: deps.defaultLanguage },
    );
  }
  return normalised;
}

async function channelIdsOf(deps: ConsentDefinitionCommandDeps, definitionId: string): Promise<string[]> {
  return (await deps.membership.listChannelsForEntity(NEWSLETTER_CONSENT_MEMBER_TYPE, definitionId)).map((c) => c.id);
}

function mutation(ctx: CommandContext): { em: EntityManager; actorAdminUserId: string | null } {
  return { em: ctx.em, actorAdminUserId: ctx.actor.actorAdminUserId };
}

/** `[]` means every channel: cleared on update, nothing to write on create. */
async function writeChannels(
  ctx: CommandContext,
  deps: ConsentDefinitionCommandDeps,
  definitionId: string,
  salesChannelIds: readonly string[],
  existing: boolean,
): Promise<void> {
  const ids = [...new Set(salesChannelIds)];
  if (ids.length === 0) {
    if (existing) await deps.membership.clearChannelsForEntity(NEWSLETTER_CONSENT_MEMBER_TYPE, definitionId, mutation(ctx));
    return;
  }
  const [first, ...rest] = ids as [string, ...string[]];
  await deps.membership.replaceChannelsForEntity(NEWSLETTER_CONSENT_MEMBER_TYPE, definitionId, [first, ...rest], mutation(ctx));
}

function sortByPosition(rows: NewsletterConsentDefinition[]): NewsletterConsentDefinition[] {
  return [...rows].sort((a, b) => a.position - b.position || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

function renumber(ordered: readonly NewsletterConsentDefinition[]): void {
  ordered.forEach((row, index) => {
    if (row.position !== index) row.position = index;
  });
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

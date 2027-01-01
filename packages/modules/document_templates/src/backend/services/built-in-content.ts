import {
  DOCUMENT_TEMPLATE_LIMITS,
  ITEMS_TABLE_BLOCK_NAME,
  documentTemplateTreeSchema,
  itemsTablePropsSchema,
  type DocumentIncompleteLanguage,
  type DocumentTemplateContent,
  type DocumentTypeRegistration,
} from '@endora-commerce/contracts';
import { enabledTranslationLanguages, messageLanguageOf, rethrowIfModuleDisabled, type SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the registry holds types of different data shapes.
type AnyRegistration = DocumentTypeRegistration<any, any>;

/**
 * A document type's built-in layout with its wording from the type's bundle (issue #2520): every
 * enabled translation language and the wording set on the Translations screen reach a document
 * printed without a template.
 *
 * `defaultContent()` is the base and the last answer: for a type without `builtInContentIn`, for a
 * language that is not switched on or lacks some of the labels, for a wording too long for a layout,
 * and for a bundle that cannot be read. A switched-off owner is not absorbed. Stored templates never come through here: their labels print as they were typed.
 */
export async function builtInContentFor(
  registration: AnyRegistration,
  languages: readonly string[],
  salesChannelId: string | null,
): Promise<DocumentTemplateContent> {
  const content = registration.defaultContent();
  if (!registration.builtInContentIn) return content;
  const worded: Record<string, DocumentTemplateContent['languages'][string]> = {};
  for (const language of languages) {
    if (new Set([...Object.keys(content.languages), ...Object.keys(worded), language]).size > DOCUMENT_TEMPLATE_LIMITS.maxLanguages) break;
    if (registration.languages && !registration.languages.includes(language)) continue;
    if (messageLanguageOf(language) !== language.split('-')[0]?.toLowerCase()) continue;
    try {
      const tree = (await registration.builtInContentIn(language, { salesChannelId }))?.languages[language];
      if (tree && withinLimits(tree)) worded[language] = tree;
    } catch (error) {
      rethrowIfModuleDisabled(error);
      // The layout's own wording is the answer to an unreadable bundle.
    }
  }
  return { ...content, languages: { ...content.languages, ...worded } };
}

/** What a template is held to on a save, so one started from this layout can be saved as it is. */
function withinLimits(tree: DocumentTemplateContent['languages'][string]): boolean {
  return (
    documentTemplateTreeSchema.safeParse(tree).success &&
    tree.content.every((node) => node.type !== ITEMS_TABLE_BLOCK_NAME || itemsTablePropsSchema.safeParse(node.props).success)
  );
}

/**
 * The built-in layout in every language it has for a sales channel (issue #2520): those it is
 * delivered in, then the channel's own. `null` stands for all channels and takes the languages of
 * every active one.
 */
export async function builtInContentOfChannel(
  registration: AnyRegistration,
  salesChannels: Pick<SalesChannelResolutionPort, 'listAll'>,
  salesChannelId: string | null,
): Promise<DocumentTemplateContent> {
  const delivered = Object.keys(registration.defaultContent().languages);
  if (!registration.builtInContentIn) return builtInContentFor(registration, delivered, salesChannelId);
  const all = await salesChannels.listAll().catch((error: unknown) => {
    rethrowIfModuleDisabled(error);
    return []; // A document is printed in its delivered languages rather than not at all.
  });
  const channels = all.filter((channel) => (salesChannelId === null ? channel.active : channel.id === salesChannelId));
  const languages = new Set([...delivered, ...channels.flatMap((channel) => channel.languages)]);
  return builtInContentFor(registration, [...languages], salesChannelId);
}

/**
 * The switched-on translation languages the built-in layout lacks texts in, counted in the wording for
 * all channels, as the preview prints (issue #4011). A language that cannot be counted is not named.
 */
export async function incompleteLanguagesOf(registration: AnyRegistration): Promise<DocumentIncompleteLanguage[]> {
  if (!registration.missingBuiltInTextsIn) return [];
  const allowed = registration.languages && new Set(registration.languages.map((tag) => tag.split('-')[0]?.toLowerCase()));
  const incomplete: DocumentIncompleteLanguage[] = [];
  for (const language of enabledTranslationLanguages()) {
    if (allowed && !allowed.has(language)) continue;
    try {
      const missingTexts = await registration.missingBuiltInTextsIn(language, { salesChannelId: null });
      if (missingTexts > 0) incomplete.push({ language, missingTexts });
    } catch (error) {
      rethrowIfModuleDisabled(error);
    }
  }
  return incomplete;
}

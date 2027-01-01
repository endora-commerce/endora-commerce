import type { DocumentTemplateContent, DocumentTypeRegistration } from '@endora-commerce/contracts';
import { messageLanguageOf, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';

/**
 * A document type's built-in layout with its wording from the type's bundle (issue #2520): every
 * enabled translation language and the wording set on the Translations screen reach a document
 * printed without a template.
 *
 * `defaultContent()` is the base and the last answer: for a type without `builtInContentIn`, for a
 * language that is not switched on, and for a bundle that cannot be read. A switched-off owner is
 * not absorbed. Stored templates never come through here: their labels print as they were typed.
 */
export async function builtInContentFor(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the registry holds types of different data shapes.
  registration: DocumentTypeRegistration<any, any>,
  languages: readonly string[],
  salesChannelId: string | null,
): Promise<DocumentTemplateContent> {
  const content = registration.defaultContent();
  if (!registration.builtInContentIn) return content;
  const worded: Record<string, DocumentTemplateContent['languages'][string]> = {};
  for (const language of languages) {
    if (registration.languages && !registration.languages.includes(language)) continue;
    if (messageLanguageOf(language) !== language.split('-')[0]?.toLowerCase()) continue;
    try {
      const tree = (await registration.builtInContentIn(language, { salesChannelId })).languages[language];
      if (tree) worded[language] = tree;
    } catch (error) {
      rethrowIfModuleDisabled(error);
      // The layout's own wording is the answer to an unreadable bundle.
    }
  }
  return { ...content, languages: { ...content.languages, ...worded } };
}

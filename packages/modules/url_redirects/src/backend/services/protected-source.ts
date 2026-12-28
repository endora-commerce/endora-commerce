import { isProtectedPath, isProtectedStorefrontArea } from '@endora-commerce/contracts';
import { hopLanguages, type HopChannelLanguages } from './hop-language.js';

/**
 * Whether a rule can answer no request on a channel because its source lies in an area no rule may
 * answer in (issue #3689). A save refuses such a source; a rule stored before a release protected the
 * area keeps it. A language rule's source has no prefix; one without a language is the address as the
 * browser sends it, so the channel's prefixes are looked behind, as `matchRedirect` does.
 */
export function isProtectedSource(
  rule: { readonly sourcePath: string; readonly languageCode: string | null },
  languages: HopChannelLanguages,
): boolean {
  const segments = segmentsOf(rule.sourcePath);
  if (isProtectedStorefrontArea(segments)) return true;
  if (rule.languageCode !== null) return false;
  return isProtectedPath(segments) || hopLanguages(rule.sourcePath, languages).some((hop) => hop !== null && isProtectedStorefrontArea(segmentsOf(hop.logicalPath)));
}

const segmentsOf = (path: string): string[] => path.split('/').slice(1);

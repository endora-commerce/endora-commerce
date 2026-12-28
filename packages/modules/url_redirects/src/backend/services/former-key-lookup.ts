import { addressClassKey, joinSegments, normalizeRequestPath, storefrontPagePath, type UrlAddressSource } from '@endora-commerce/contracts';
import type { AddressSourceEntry } from './address-source-registry.js';
import { formerKeyId } from './rule.service.js';
import type { FormerKey, FormerKeyLookup, SimulateChannel } from './tester-simulate.js';

/**
 * The former keys products and blog keep themselves, as the redirect tester follows them (issue
 * #3219): which entity each address used to name, and the path the storefront sends an anonymous
 * visitor to. The owner answers both, and whether it redirects at all at present: products and blog
 * do only while `seo` is on (issue #3207).
 */

/** Whether an owner redirects its former keys now; one that does not say always does. */
export function redirectsFormerKeys(source: Pick<UrlAddressSource, 'redirectsFormerKeys'>): boolean {
  return source.redirectsFormerKeys?.() ?? true;
}

type Item = { readonly languageCode: string; readonly logicalPath: string };

export function createFormerKeyLookup(input: {
  /** The present owners' sources: an absent owner's former keys are not named. */
  readonly sources: () => readonly Pick<AddressSourceEntry, 'source'>[];
  readonly channel: SimulateChannel;
  /** Items asked of a source per call. */
  readonly chunk: number;
}): FormerKeyLookup {
  const { channel, chunk } = input;
  return async (items) => {
    const out = new Map<string, FormerKey>();
    for (const { source } of input.sources()) {
      for (let i = 0; i < items.length; i += chunk) {
        const part = items.slice(i, i + chunk);
        const classes = await source.classifyPaths(channel.id, part);
        const former = part.filter((item) => {
          const key = addressClassKey(item.languageCode, item.logicalPath);
          return classes.get(key) === 'former' && !out.has(key);
        });
        if (former.length === 0) continue;
        const locations = await locationsOf(source, channel, former);
        for (const item of former) {
          const key = addressClassKey(item.languageCode, item.logicalPath);
          out.set(key, { entityType: source.entityType, ...(locations.get(key) ?? { redirects: false, restricted: false }) });
        }
      }
    }
    return out;
  };
}

/** Per former address its owner redirects now: where to, or that only some signed-in visitors are redirected. */
async function locationsOf(source: UrlAddressSource, channel: SimulateChannel, items: readonly Item[]): Promise<Map<string, Omit<FormerKey, 'entityType'>>> {
  const out = new Map<string, Omit<FormerKey, 'entityType'>>();
  if (!redirectsFormerKeys(source) || source.formerKeyTargets === undefined) return out;
  const targets = await source.formerKeyTargets(channel.id, items);
  const addresses = await source.compileAddresses(channel.id, [...new Set(targets.values())]);
  for (const item of items) {
    const key = addressClassKey(item.languageCode, item.logicalPath);
    const entityId = targets.get(key);
    const entity = entityId === undefined ? undefined : addresses.get(entityId);
    const path = [...(entity?.paths ?? [])].find(([code]) => code.toLowerCase() === item.languageCode.toLowerCase());
    // No page in this language: the storefront answers not found instead of a redirect.
    if (entityId === undefined || entity === undefined || path === undefined) continue;
    if (entity.visibility === 'restricted') {
      out.set(key, { redirects: false, restricted: true });
      continue;
    }
    const hopId = formerKeyId({ entityType: source.entityType, entityId, salesChannelId: channel.id, languageCode: item.languageCode, logicalPath: item.logicalPath, createdAt: '' });
    out.set(key, { redirects: true, restricted: false, location: storefrontPagePath({ path: path[1], languageCode: path[0], channel }), hopId });
  }
  return out;
}

/** The pair an owner is asked about, or `null` for a path no request can have. */
export function formerKeyItem(language: { readonly code: string; readonly logicalPath: string }, caseSensitive: boolean): Item | null {
  const normalized = normalizeRequestPath(language.logicalPath, { caseSensitive });
  return normalized === null ? null : { languageCode: language.code, logicalPath: joinSegments(normalized.folded) };
}

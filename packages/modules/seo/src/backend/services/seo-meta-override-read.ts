import type { EntityManager } from '@mikro-orm/postgresql';
import type { SeoMetaOverrideReadPort, SeoProductMetaOwnValue, SeoProductOverrideRow } from '@endora-commerce/contracts';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import { seoMetaOverrideAuditState } from '../commands/seo-meta-override.commands.js';

/**
 * `seoMetaOverrideReadPort` (spec 216, `contracts/ports.md` §1) — the read side of the override
 * aggregate, for `catalog`'s products export.
 *
 * `listProductOverrides` pages every product row in (productId, channelId, languageCode) order, a
 * missing channel or language first, by keyset: the cursor is the last row's key, so a row written
 * while an export pages is neither listed twice nor shifts a later page. The key orders a missing
 * half as `''`, which sorts before every channel id and language code, and is the same expression
 * the index-free comparison uses, so the order and the keyset agree.
 *
 * The values are what {@link seoMetaOverrideAuditState} projects, address keys left out: a value the
 * projection gains later (spec 220's) is listed with no change here (FR-064). `NULL` is inherited and
 * absent, `''` an empty override.
 */

const ADDRESS_KEYS = new Set(['entityType', 'entityId', 'channelId', 'locale']);
const LIMIT_MAX = 1_000;

interface Key {
  readonly productId: string;
  readonly channel: string;
  readonly locale: string;
}

function encodeCursor(key: Key): string {
  return Buffer.from(JSON.stringify([key.productId, key.channel, key.locale]), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): Key {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(parsed) && parsed.length === 3 && parsed.every((part) => typeof part === 'string')) {
      const [productId, channel, locale] = parsed as [string, string, string];
      return { productId, channel, locale };
    }
  } catch {
    // Falls through to the refusal below.
  }
  throw new Error('seoMetaOverrideReadPort.listProductOverrides: the cursor was not written by this port');
}

function valuesOf(row: SeoMetaOverride): Record<string, SeoProductMetaOwnValue> {
  const values: Record<string, SeoProductMetaOwnValue> = {};
  for (const [key, value] of Object.entries(seoMetaOverrideAuditState(row))) {
    if (ADDRESS_KEYS.has(key) || value === null || value === undefined) continue;
    values[key] = value === '' ? { own: { empty: true } } : { own: String(value) };
  }
  return values;
}

export function createSeoMetaOverrideReadPort(emFactory: () => EntityManager): SeoMetaOverrideReadPort {
  return {
    async listProductOverrides(cursor, limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > LIMIT_MAX) {
        throw new Error(`seoMetaOverrideReadPort.listProductOverrides: limit must be 1 – ${LIMIT_MAX}, got ${limit}`);
      }
      const after = cursor === null ? null : decodeCursor(cursor);
      const em = emFactory();
      const keyset = after === null ? '' : `and (entity_id::text, coalesce(sales_channel_id::text, ''), coalesce(locale, '')) > (?, ?, ?)`;
      const keys = await em.execute<Array<{ id: string; entity_id: string; channel: string; locale: string }>>(
        `select id, entity_id::text as entity_id, coalesce(sales_channel_id::text, '') as channel, coalesce(locale, '') as locale
           from seo_meta_overrides
          where entity_type = 'product' ${keyset}
          order by entity_id::text, coalesce(sales_channel_id::text, ''), coalesce(locale, '')
          limit ?`,
        [...(after === null ? [] : [after.productId, after.channel, after.locale]), limit + 1],
      );
      const page = keys.slice(0, limit);
      const loaded = page.length === 0 ? [] : await em.find(SeoMetaOverride, { id: { $in: page.map((key) => key.id) } });
      const byId = new Map(loaded.map((entity) => [entity.id, entity]));
      const rows: SeoProductOverrideRow[] = [];
      for (const key of page) {
        const entity = byId.get(key.id);
        // Removed between the two statements: it is no longer stored, so it is not listed.
        if (!entity) continue;
        rows.push({
          productId: key.entity_id,
          channelId: key.channel === '' ? null : key.channel,
          languageCode: key.locale === '' ? null : key.locale,
          values: valuesOf(entity),
        });
      }
      const last = page.at(-1);
      const next = keys.length > limit && last ? encodeCursor({ productId: last.entity_id, channel: last.channel, locale: last.locale }) : null;
      return { rows, next };
    },
  };
}

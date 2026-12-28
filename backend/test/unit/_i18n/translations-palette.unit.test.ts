import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminI18nTranslatePort, SupportedAdminLanguage } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { AdminActionsService } from '../../../../packages/modules/admin_actions/src/backend/services/admin-actions-service.js';
import { manifest as i18nManifest } from '../../../../packages/modules/_i18n/src/manifest.js';
import enBundle from '../../../../packages/modules/_i18n/i18n/en.json' with { type: 'json' };
import plBundle from '../../../../packages/modules/_i18n/i18n/pl.json' with { type: 'json' };

/**
 * Spec 206 WP-4 (#2420), T044 — Settings → Translations is reachable under ⌘K
 * (Principle XVI, FR-026), and the palette never advertises it to an operator
 * the screen would refuse (FR-060).
 *
 * The server half, on the `sales-channels-palette` pattern: the rows
 * `module_actions` holds for `_i18n` are what its manifest declares, and the
 * service serves the action — labelled in the operator's language — to a
 * holder of `translations:read` and to nobody else. `translations:write` alone
 * does not open the screen: the codes are opaque strings.
 */

const BUNDLES: Record<string, Record<string, string>> = { en: enBundle, pl: plBundle };

function manifestRows(): unknown[] {
  return (i18nManifest.actions ?? []).map((action) => ({
    module_id: i18nManifest.id,
    action_id: action.id,
    label_key: action.labelKey,
    description_key: action.descriptionKey ?? null,
    icon: action.icon,
    target_route: action.targetRoute,
    required_permissions: action.requiredPermission === undefined ? null : [action.requiredPermission].flat(),
    keywords: [...(action.keywords ?? [])],
    weight: action.weight ?? 100,
    version: 1,
  }));
}

function emReturning(rows: unknown[]): () => EntityManager {
  return () => ({ execute: async (): Promise<unknown[]> => rows }) as unknown as EntityManager;
}

const i18n: AdminI18nTranslatePort = {
  translate: async (moduleId, key, language) => BUNDLES[language]?.[key] ?? `${moduleId}.${key}`,
  translatePlural: async () => {
    throw new Error('translatePlural is not used here');
  },
  translateRich: async () => {
    throw new Error('translateRich is not used here');
  },
};

async function served(
  granted: readonly string[],
  language: SupportedAdminLanguage,
): Promise<Array<{ actionId: string; label: string; targetRoute: string }>> {
  const service = new AdminActionsService({
    em: emReturning(manifestRows()),
    i18nService: i18n,
    permissionService: { listPermissions: async () => [...granted] },
  });
  try {
    const { actions } = await service.listVisibleForOperator({ language, adminUserId: 'admin-1' });
    return actions.map((a) => ({ actionId: a.actionId, label: a.label, targetRoute: a.targetRoute }));
  } finally {
    service.dispose();
  }
}

describe('palette — Settings → Translations is served by permission (spec 206 WP-4)', () => {
  it('serves the action, in English and in Polish, to a holder of translations:read', async () => {
    expect(await served(['translations:read'], 'en')).toEqual([
      { actionId: 'open-translations', label: 'Translations', targetRoute: '/settings/translations' },
    ]);
    expect(await served(['translations:read'], 'pl')).toEqual([
      { actionId: 'open-translations', label: 'Tłumaczenia', targetRoute: '/settings/translations' },
    ]);
  });

  it('serves nothing to an operator without translations:read', async () => {
    expect(await served(['translations:write', 'settings:read'], 'en')).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import type { ModuleManifest } from '@endora-commerce/contracts';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import {
  SettingPermissionDeclarations,
  assertSettingPermissionsKnown,
} from '../../../../packages/modules/settings/src/backend/services/setting-permissions.js';
import { manifest as assetsLibrary } from '../../../../packages/modules/assets_library/src/manifest.js';
import { manifest as cms } from '../../../../packages/modules/cms/src/manifest.js';
import { manifest as crm } from '../../../../packages/modules/crm/src/manifest.js';
import { manifest as forms } from '../../../../packages/modules/forms/src/manifest.js';
import { manifest as googleAnalytics } from '../../../../packages/modules/google_analytics/src/manifest.js';
import { manifest as invoiceLedger } from '../../../../packages/modules/invoice_ledger/src/manifest.js';
import { manifest as linkedinAds } from '../../../../packages/modules/linkedin_ads/src/manifest.js';
import { manifest as newsletter } from '../../../../packages/modules/newsletter/src/manifest.js';
import { manifest as organizations } from '../../../../packages/modules/organizations/src/manifest.js';
import { manifest as priceLists } from '../../../../packages/modules/price_lists/src/manifest.js';
import { manifest as promptActions } from '../../../../packages/modules/prompt_actions/src/manifest.js';
import { manifest as search } from '../../../../packages/modules/search/src/manifest.js';
import { manifest as tasks } from '../../../../packages/modules/tasks/src/manifest.js';
import { manifest as transactionalEmails } from '../../../../packages/modules/transactional_emails/src/manifest.js';

/**
 * The settings whose owning module declares, in its settings manifest, the
 * permission codes the generic Settings routes ask for on top of
 * `settings:read` / `settings:write`. Each code is one its owner already
 * enforces on its own surface for the same setting, so a role that holds it
 * keeps working there and gains nothing new on the generic screen.
 *
 * `null` is "not declared": that side stays on `settings:*` alone.
 */
const EXPECTED: ReadonlyArray<
  readonly [owner: ModuleManifest, code: string, read: string | null, write: string]
> = [
  [crm, 'crm.board_card_fields', 'crm:read', 'crm:configure'],
  [tasks, 'tasks.board_card_fields', 'tasks:read', 'tasks:configure'],
  [tasks, 'tasks.time_zone', 'tasks:read', 'tasks:configure'],
  [search, 'search.llm.enabled', null, 'search:write'],
  [search, 'search.llm.embedder_credentials', null, 'search:write'],
  [invoiceLedger, 'invoice_ledger.numbering.mode', 'invoice_ledger:read', 'invoice_ledger:write'],
  [invoiceLedger, 'invoice_ledger.ksef.routing', 'invoice_ledger:read', 'invoice_ledger:write'],
  [transactionalEmails, 'transactional_emails.logo_asset_id', 'transactional_emails:read', 'transactional_emails:write'],
  [transactionalEmails, 'transactional_emails.accent_color', 'transactional_emails:read', 'transactional_emails:write'],
  [transactionalEmails, 'transactional_emails.header_block_code', 'transactional_emails:read', 'transactional_emails:write'],
  [transactionalEmails, 'transactional_emails.footer_block_code', 'transactional_emails:read', 'transactional_emails:write'],
  [cms, 'cms.page_builder.color_palette', 'cms.read', 'cms.write'],
  [cms, 'cms.page_builder.translation.llm_credentials', 'cms.read', 'cms.write'],
  [priceLists, 'pricing.show_list_price', 'price_lists:read', 'price_lists:write'],
  [assetsLibrary, 'assets.s3.bucket', 'assets.read', 'assets.write'],
  [assetsLibrary, 'assets.s3.access_key_id', 'assets.read', 'assets.write'],
  [assetsLibrary, 'assets.s3.secret_access_key', 'assets.read', 'assets.write'],
  [assetsLibrary, 'assets.s3.endpoint', 'assets.read', 'assets.write'],
  [assetsLibrary, 'assets.gcs.bucket', 'assets.read', 'assets.write'],
  [assetsLibrary, 'assets.gcs.service_account_json', 'assets.read', 'assets.write'],
  [forms, 'forms.captcha_secret_key', 'forms:read', 'forms:write'],
  [googleAnalytics, 'google_analytics.server_side_api_secret', 'google_analytics:read', 'google_analytics:write'],
  [linkedinAds, 'linkedin_ads.access_token', 'linkedin_ads:read', 'linkedin_ads:write'],
  [newsletter, 'newsletter.email_credentials', 'newsletter:read', 'newsletter:write'],
  [organizations, 'organizations.registration.gus_credentials', 'customers:read', 'customers:manage'],
  [promptActions, 'prompt_actions.llm_credentials', 'prompt_actions:configure', 'prompt_actions:configure'],
];

describe("settings manifests declare their owning module's permissions", () => {
  it.each(EXPECTED.map(([owner, code, read, write]) => [owner.id, code, read, write, owner] as const))(
    '%s: %s carries read %s and write %s',
    (_id, code, read, write, owner) => {
      expect(new SettingPermissionDeclarations([{ manifest: owner }]).forCode(code)).toEqual({
        ...(read !== null ? { readPermission: read } : {}),
        writePermission: write,
      });
    },
  );

  it('each declared code is one its owner declares among its own permissions', () => {
    const foreign = EXPECTED.flatMap(([owner, code, read, write]) => {
      const own = new Set((owner.permissions ?? []).map((p) => p.code));
      return [read, write]
        .filter((permission): permission is string => permission !== null && !own.has(permission))
        .map((permission) => `${code}: ${permission}`);
    });
    expect(foreign).toEqual([]);
  });

  it('declares no permission on any other registered setting', () => {
    const annotated = new Set(EXPECTED.map(([, code]) => code));
    const unexpected = REGISTERED_MANIFESTS.flatMap(({ manifest }) => manifest.settings?.settings ?? [])
      .filter((s) => s.readPermission !== undefined || s.writePermission !== undefined)
      .map((s) => s.code)
      .filter((code) => !annotated.has(code));
    expect(unexpected).toEqual([]);
  });

  it('declares only codes the permission catalogue knows, so the boot check passes', () => {
    expect(() => assertSettingPermissionsKnown(REGISTERED_MANIFESTS)).not.toThrow();
  });
});

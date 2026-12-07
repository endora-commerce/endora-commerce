import { describe, expect, it } from 'vitest';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import {
  SettingPermissionDeclarations,
  assertSettingPermissionsKnown,
} from '../../../../packages/modules/settings/src/backend/services/setting-permissions.js';

/**
 * The settings whose owning module declares, in its settings manifest, the
 * permission codes the generic Settings routes ask for on top of
 * `settings:read` / `settings:write`. Each code is one its owner already
 * enforces on its own surface for the same setting, so a role that holds it
 * keeps working there and gains nothing new on the generic screen.
 *
 * `—` is "not declared": that side stays on `settings:*` alone.
 */
const EXPECTED: ReadonlyArray<readonly [code: string, read: string | null, write: string]> = [
  ['crm.board_card_fields', 'crm:read', 'crm:configure'],
  ['tasks.board_card_fields', 'tasks:read', 'tasks:configure'],
  ['tasks.time_zone', 'tasks:read', 'tasks:configure'],
  ['search.llm.enabled', null, 'search:write'],
  ['search.llm.embedder_credentials', null, 'search:write'],
  ['invoice_ledger.numbering.mode', 'invoice_ledger:read', 'invoice_ledger:write'],
  ['invoice_ledger.ksef.routing', 'invoice_ledger:read', 'invoice_ledger:write'],
  ['transactional_emails.logo_asset_id', 'transactional_emails:read', 'transactional_emails:write'],
  ['transactional_emails.accent_color', 'transactional_emails:read', 'transactional_emails:write'],
  ['transactional_emails.header_block_code', 'transactional_emails:read', 'transactional_emails:write'],
  ['transactional_emails.footer_block_code', 'transactional_emails:read', 'transactional_emails:write'],
  ['cms.page_builder.color_palette', 'cms.read', 'cms.write'],
  ['cms.page_builder.translation.llm_credentials', 'cms.read', 'cms.write'],
  ['pricing.show_list_price', 'price_lists:read', 'price_lists:write'],
  ['assets.s3.bucket', 'assets.read', 'assets.write'],
  ['assets.s3.access_key_id', 'assets.read', 'assets.write'],
  ['assets.s3.secret_access_key', 'assets.read', 'assets.write'],
  ['assets.s3.endpoint', 'assets.read', 'assets.write'],
  ['assets.gcs.bucket', 'assets.read', 'assets.write'],
  ['assets.gcs.service_account_json', 'assets.read', 'assets.write'],
  ['forms.captcha_secret_key', 'forms:read', 'forms:write'],
  ['google_analytics.server_side_api_secret', 'google_analytics:read', 'google_analytics:write'],
  ['linkedin_ads.access_token', 'linkedin_ads:read', 'linkedin_ads:write'],
  ['newsletter.email_credentials', 'newsletter:read', 'newsletter:write'],
];

describe("settings manifests declare their owning module's permissions", () => {
  const declarations = new SettingPermissionDeclarations(REGISTERED_MANIFESTS);

  it.each(EXPECTED)('%s carries read %s and write %s', (code, read, write) => {
    expect(declarations.forCode(code)).toEqual({
      ...(read !== null ? { readPermission: read } : {}),
      writePermission: write,
    });
  });

  it('declares no permission on any other setting', () => {
    const annotated = new Set(EXPECTED.map(([code]) => code));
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

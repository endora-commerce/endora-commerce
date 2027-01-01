import { defineModuleManifest, defineModuleSettingsManifest } from '@endora-commerce/contracts';
import { DEFAULT_HEADER_BLOCK_CODE } from '@endora-commerce/email-components/defaults/default-header';
import { DEFAULT_FOOTER_BLOCK_CODE } from '@endora-commerce/email-components/defaults/default-footer';

/**
 * Transactional Emails module (feature 047). Owns the editable email
 * definitions, reusable email-safe blocks/templates, and branding (logo +
 * look), and provides the TransactionalEmailSender port other modules use to
 * send. Branding is modeled as per-channel-scopable settings (research R5).
 */
export const TRANSACTIONAL_EMAILS_SETTING_CODES = {
  LOGO_ASSET_ID: 'transactional_emails.logo_asset_id',
  ACCENT_COLOR: 'transactional_emails.accent_color',
  HEADER_BLOCK_CODE: 'transactional_emails.header_block_code',
  FOOTER_BLOCK_CODE: 'transactional_emails.footer_block_code',
} as const;

export const transactionalEmailsSettingsManifest = defineModuleSettingsManifest({
  moduleCode: 'transactional_emails',
  groups: [{ code: 'transactional_emails', name: 'Transactional emails' }],
  settings: [
    {
      code: TRANSACTIONAL_EMAILS_SETTING_CODES.LOGO_ASSET_ID,
      // The branding screen's codes, required by the generic Settings routes on top
      // of `settings:read` / `settings:write`.
      readPermission: 'transactional_emails:read',
      writePermission: 'transactional_emails:write',
      name: 'Email header logo',
      description: 'Asset used as the header logo in transactional emails.',
      groupCode: 'transactional_emails',
      valueType: 'string',
      defaultValue: '',
    },
    {
      code: TRANSACTIONAL_EMAILS_SETTING_CODES.ACCENT_COLOR,
      readPermission: 'transactional_emails:read',
      writePermission: 'transactional_emails:write',
      name: 'Email accent color',
      description: 'Accent color applied by default email components (hex).',
      groupCode: 'transactional_emails',
      valueType: 'string',
      defaultValue: '#1f2937',
    },
    {
      code: TRANSACTIONAL_EMAILS_SETTING_CODES.HEADER_BLOCK_CODE,
      readPermission: 'transactional_emails:read',
      writePermission: 'transactional_emails:write',
      name: 'Default header block',
      description: 'Email block auto-inserted as the header of new emails.',
      groupCode: 'transactional_emails',
      valueType: 'string',
      defaultValue: DEFAULT_HEADER_BLOCK_CODE,
    },
    {
      code: TRANSACTIONAL_EMAILS_SETTING_CODES.FOOTER_BLOCK_CODE,
      readPermission: 'transactional_emails:read',
      writePermission: 'transactional_emails:write',
      name: 'Default footer block',
      description: 'Email block auto-inserted as the footer of new emails.',
      groupCode: 'transactional_emails',
      valueType: 'string',
      defaultValue: DEFAULT_FOOTER_BLOCK_CODE,
    },
  ],
});

export const manifest = defineModuleManifest({
  id: 'transactional_emails',
  name: 'Transactional emails',
  description:
    'Admin-editable transactional email content and look (global + per sales channel), email-safe blocks/templates, variables, and preview.',
  version: '1.0.0',
  // `_i18n` owns `adminI18nService`, through which a template variable's
  // `sampleValueKey` is read in the language being edited (issue #560); it
  // cannot be switched off, so the edge costs no operator an activation control.
  dependencies: ['_i18n', 'assets_library', 'catalog', 'email', 'sales_channels', 'settings'],
  // Feature 074 (Constitution XVII), test C2 — functional base. The second
  // half of the old ground was that `organizations` declares this module, so
  // the flip failed closed onto the tenancy root; ruling 2 withdraws that, and
  // the first half stands on its own. This module is the platform's only
  // acknowledgement path to a buyer and to an operator — order confirmation,
  // document delivery, account mail. The granularity a business actually wants
  // is the individual email, and that control exists: see
  // `commands/email-activation.commands.ts` and
  // `services/email-defaults-registry.ts` (issue #89).
  activation: {
    nonDeactivatable: true,
    reason:
      'The platform\'s only acknowledgement path to buyer and operator — order confirmation, ' +
      'document delivery, account mail. Switch off an individual email instead.',
  },
  settings: transactionalEmailsSettingsManifest,
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  /**
   * `TRANSACTIONAL_EMAIL_NOT_DEACTIVATABLE` — D-129's remaining sweep, Tier A
   * (`specs/090-module-owned-error-codes/d129-sweep.md` §5.2, Appendix A;
   * MR 3).
   *
   * Declared by `_i18n` until this merge request, not because anybody judged
   * it the platform's but because the deleted prefix chain had no rule for it
   * and its last line was `return 'core'`. **D-121 T1 puts it here**: the noun
   * is one transactional email, and this module owns the email, its content,
   * its per-channel customization and the registry that says which emails a
   * business may switch off.
   *
   * **The word `NOT_DEACTIVATABLE` is not the platform's here**, which is the
   * one thing about this code worth reading twice. It sounds like the module
   * lifecycle's `MODULE_NOT_DEACTIVATABLE`, and it is a different refusal at a
   * different granularity: the platform's is about a *module* an operator may
   * not switch off, this one is about a single **email** — `order_confirmation`
   * and its like — that the registry marks always-on with a reason. Issue #89
   * introduced the per-email control precisely because the module's own
   * activation is `nonDeactivatable`; the two codes are the two ends of that
   * decision and only one of them belongs to the lifecycle.
   *
   * **No sentence moved with it**: it had none in either language anywhere in
   * the tree, and until issue #569 none could have been read. The raise put
   * the email's registry code in `details.code`, which the envelope reads as a
   * refusal token (`packages/platform/src/http/error-envelope.ts`), so it
   * looked up `errors.TRANSACTIONAL_EMAIL_NOT_DEACTIVATABLE.<email code>` — a
   * key per email, over an open set every module contributing an email
   * extends — and the operator read the registry's English
   * `nonDeactivatableReasonOf(code)` prose in every language.
   *
   * Issue #569 moved the value to `details.emailCode`, so the error carries no
   * token, declares none, and the one base sentence names the email through
   * its `{emailCode}` placeholder. The registry's reason still travels as
   * `details.reason` and as the thrower's message, which is what a client
   * reads where no bundle answers.
   */
  errorCodes: [
    { code: 'TRANSACTIONAL_EMAIL_NOT_DEACTIVATABLE' },
    /**
     * Issue #638 (#86) — deleting a system block or a system template, which
     * was `409 VALIDATION_FAILED` with an English sentence the envelope never
     * replaces. Two codes rather than one with tokens: the nouns differ, and
     * each guard protects one write. The row's code travels as `blockCode` /
     * `templateCode`, never as `details.code`.
     */
    { code: 'TRANSACTIONAL_EMAIL_SYSTEM_BLOCK' },
    { code: 'TRANSACTIONAL_EMAIL_SYSTEM_TEMPLATE' },
  ],
  permissions: [
    { code: 'transactional_emails:read', label: 'View transactional emails' },
    {
      code: 'transactional_emails:write',
      label: 'Manage transactional emails, blocks, templates, and branding',
      // Issue #177 (advisory, D-175) — the branding logo and the e-mail
      // builder's image field choose from the assets library.
      requires: ['assets.read'],
    },
  ],
  actions: [
    {
      id: 'open-transactional-emails',
      labelKey: 'actions.openTransactionalEmails.label',
      descriptionKey: 'actions.openTransactionalEmails.description',
      icon: 'Inbox',
      targetRoute: '/transactional-emails',
      requiredPermission: 'transactional_emails:read',
      keywords: ['email', 'transactional', 'notifications', 'templates'],
      weight: 240,
    },
    {
      id: 'open-email-templates',
      labelKey: 'actions.openEmailTemplates.label',
      descriptionKey: 'actions.openEmailTemplates.description',
      icon: 'FileText',
      targetRoute: '/transactional-emails/templates',
      requiredPermission: 'transactional_emails:read',
      keywords: ['email', 'templates', 'layout', 'transactional'],
      weight: 241,
    },
    /**
     * The one `AppShell.tsx` `PALETTE_ITEMS` row feature 091's batch 11
     * deletes, arriving as a declaration (Principle XVI) — same destination,
     * same code, same keywords. Its two siblings were declared already, so
     * this is the row that would otherwise have gone silently.
     *
     * This module is `nonDeactivatable`, so the row it replaces never
     * advertised an absent module; what the declaration buys here is the other
     * axis, the one a lock leaves — the server resolves the operator's
     * permission before the entry reaches the palette, and a hand-written row
     * carried its own copy of that answer.
     */
    {
      id: 'open-email-blocks',
      labelKey: 'actions.openEmailBlocks.label',
      descriptionKey: 'actions.openEmailBlocks.description',
      icon: 'Inbox',
      targetRoute: '/transactional-emails/blocks',
      requiredPermission: 'transactional_emails:read',
      keywords: ['email', 'blocks', 'fragments'],
      keywordsKey: 'actions.openEmailBlocks.keywords',
      weight: 242,
    },
    /**
     * Issue #1466 — the branding screen, a sidebar destination and so a
     * palette one (Principle XVI). The read code is the one its `GET
     * /branding` enforces; the Save inside it asks for `:write`.
     */
    {
      id: 'open-email-branding',
      labelKey: 'actions.openEmailBranding.label',
      descriptionKey: 'actions.openEmailBranding.description',
      icon: 'Inbox',
      targetRoute: '/transactional-emails/branding',
      requiredPermission: 'transactional_emails:read',
      entryApiRoute: '/api/v1/admin/transactional-emails/branding',
      keywords: ['email', 'branding', 'logo', 'accent', 'color'],
      keywordsKey: 'actions.openEmailBranding.keywords',
      weight: 243,
    },
  ],
  /**
   * The 17 e-mail Page Builder blocks this module owns, and the four e-mail
   * palette sections its own blocks populate (feature 096, §7.2 and §2.1).
   *
   * They are not today's four. `order` moves to `orders`, which owns all eight
   * blocks in it. `internal` is **new**: the e-mail palette has no hidden
   * drawer today, which is exactly why `EmailColumn` sits in `components` and
   * in no category and lands in Puck's *Other* group, insertable outside a row
   * where it renders wrong. Putting it in a `visible: false` section is a
   * deliberate behaviour change and the operator loses an *Other*-drawer entry
   * that only ever worked inside a row. `EmailInsertTemplate` gains `embeds`:
   * it has a renderer and a persisted name and appears in no palette at all.
   *
   * `contexts: ['email']` rather than `['email', 'newsletter']`: the newsletter
   * palette is served by `filterConfigByContext`, which admits an `email` block
   * into the `newsletter` context, and no newsletter section exists for a
   * category declaration to name.
   */
  blocks: [
    {
      name: 'transactional_emails.EmailHeading',
      labelKey: 'blocks.emailHeading.label',
      descriptionKey: 'blocks.emailHeading.description',
      category: 'content',
      contexts: ['email'],
      fields: {},
      weight: 10,
    },
    {
      name: 'transactional_emails.EmailText',
      labelKey: 'blocks.emailText.label',
      descriptionKey: 'blocks.emailText.description',
      category: 'content',
      contexts: ['email'],
      fields: {},
      weight: 20,
    },
    {
      name: 'transactional_emails.EmailRichText',
      labelKey: 'blocks.emailRichText.label',
      descriptionKey: 'blocks.emailRichText.description',
      category: 'content',
      contexts: ['email'],
      fields: {},
      weight: 30,
    },
    {
      name: 'transactional_emails.EmailButton',
      labelKey: 'blocks.emailButton.label',
      descriptionKey: 'blocks.emailButton.description',
      category: 'content',
      contexts: ['email'],
      fields: {},
      weight: 40,
    },
    {
      name: 'transactional_emails.EmailImage',
      labelKey: 'blocks.emailImage.label',
      descriptionKey: 'blocks.emailImage.description',
      category: 'content',
      contexts: ['email'],
      fields: {},
      weight: 50,
    },
    {
      name: 'transactional_emails.EmailLogo',
      labelKey: 'blocks.emailLogo.label',
      descriptionKey: 'blocks.emailLogo.description',
      category: 'content',
      contexts: ['email'],
      fields: {},
      weight: 60,
    },
    {
      name: 'transactional_emails.EmailSocial',
      labelKey: 'blocks.emailSocial.label',
      descriptionKey: 'blocks.emailSocial.description',
      category: 'content',
      contexts: ['email'],
      fields: {},
      weight: 100,
    },
    {
      name: 'transactional_emails.EmailCallout',
      labelKey: 'blocks.emailCallout.label',
      descriptionKey: 'blocks.emailCallout.description',
      category: 'content',
      contexts: ['email'],
      fields: {},
      weight: 110,
    },
    {
      name: 'transactional_emails.EmailFooterLegal',
      labelKey: 'blocks.emailFooterLegal.label',
      descriptionKey: 'blocks.emailFooterLegal.description',
      category: 'content',
      contexts: ['email'],
      fields: {},
      weight: 120,
    },
    {
      name: 'transactional_emails.EmailSection',
      labelKey: 'blocks.emailSection.label',
      descriptionKey: 'blocks.emailSection.description',
      category: 'layout',
      contexts: ['email'],
      fields: {},
      weight: 10,
    },
    {
      name: 'transactional_emails.EmailRow',
      labelKey: 'blocks.emailRow.label',
      descriptionKey: 'blocks.emailRow.description',
      category: 'layout',
      contexts: ['email'],
      fields: {},
      weight: 20,
    },
    {
      name: 'transactional_emails.EmailTable',
      labelKey: 'blocks.emailTable.label',
      descriptionKey: 'blocks.emailTable.description',
      category: 'layout',
      contexts: ['email'],
      fields: {},
      weight: 30,
    },
    {
      name: 'transactional_emails.EmailDivider',
      labelKey: 'blocks.emailDivider.label',
      descriptionKey: 'blocks.emailDivider.description',
      category: 'layout',
      contexts: ['email'],
      fields: {},
      weight: 40,
    },
    {
      name: 'transactional_emails.EmailSpacer',
      labelKey: 'blocks.emailSpacer.label',
      descriptionKey: 'blocks.emailSpacer.description',
      category: 'layout',
      contexts: ['email'],
      fields: {},
      weight: 50,
    },
    {
      name: 'transactional_emails.EmailInsertBlock',
      labelKey: 'blocks.emailInsertBlock.label',
      descriptionKey: 'blocks.emailInsertBlock.description',
      category: 'embeds',
      contexts: ['email'],
      fields: {},
      weight: 10,
    },
    {
      name: 'transactional_emails.EmailInsertTemplate',
      labelKey: 'blocks.emailInsertTemplate.label',
      descriptionKey: 'blocks.emailInsertTemplate.description',
      category: 'embeds',
      contexts: ['email'],
      fields: {},
      weight: 20,
    },
    {
      name: 'transactional_emails.EmailColumn',
      labelKey: 'blocks.emailColumn.label',
      descriptionKey: 'blocks.emailColumn.description',
      category: 'internal',
      contexts: ['email'],
      fields: {},
      weight: 10,
    },
  ],
  blockCategories: [
    { key: 'content', titleKey: 'blocks.category.content', contexts: ['email'], weight: 10 },
    { key: 'layout', titleKey: 'blocks.category.layout', contexts: ['email'], weight: 30 },
    { key: 'embeds', titleKey: 'blocks.category.embeds', contexts: ['email'], weight: 40 },
    {
      key: 'internal',
      titleKey: 'blocks.category.internal',
      contexts: ['email'],
      weight: 50,
      visible: false,
    },
  ],
});

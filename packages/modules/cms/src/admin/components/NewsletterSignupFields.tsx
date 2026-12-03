'use client';

import type { ReactElement } from 'react';
import type { ComponentConfig } from '@puckeditor/core';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import type { InlineRichText } from '@endora-commerce/page-builder-core';
import {
  NewsletterLegacyConsentLabelPuckControl,
  createNewsletterConsentCodeField,
  createNewsletterCustomFieldField,
  createNewsletterRequiredConsentsNoticeField,
  createNewsletterTagCodeField,
} from '@endora-commerce/page-builder-admin';

/**
 * `specs/169-page-builder-contact-form/` US7, FR-024, FR-025, research R-11 —
 * the admin's fields of `newsletter.Signup` (declared by `newsletter`,
 * rendered from `cms-components`): a topic's tag is picked from the
 * newsletter's tags, an attribute's custom field from its custom fields. The
 * custom-field picker writes the attribute's key, type and label together, so
 * the package's own type select leaves the item; every other field, and the
 * order of the fields, is the block's own.
 *
 * `specs/196-newsletter-consents/` FR-014, FR-015, FR-021, research R-15 — a
 * consent's code is picked from the newsletter's consent definitions, a notice
 * after the consents names the required definitions the block does not select
 * (shown anyway), and a stored legacy consent label is shown read-only with an
 * action that opens the Consents editor prefilled with it. `cms` reaches the
 * newsletter only over HTTP and the admin's routes; it gains no dependency.
 *
 * Without `newsletter:read`, or with the module off, the pickers are the text
 * boxes of before (and a type select), so a stored block opens as it was.
 */

/** The block this file gives its pickers to. */
export const NEWSLETTER_SIGNUP_FIELDS_BLOCK = 'newsletter.Signup';

/** The newsletter's Consents editor for a new definition, which reads `state.prefillText` (FR-021). */
export const NEWSLETTER_CONSENT_CREATE_PATH = '/newsletter/consents/new';

// Stable: a field recreated on every merge loses its input focus.
const TAG_CODE_FIELD = createNewsletterTagCodeField('Newsletter tag code');
const CUSTOM_FIELD_FIELD = createNewsletterCustomFieldField('Custom field');
const CONSENT_CODE_FIELD = createNewsletterConsentCodeField('Consent');
const CONSENTS_NOTICE_FIELD = createNewsletterRequiredConsentsNoticeField();

function LegacyConsentLabelWithNavigation({ label }: { label: string }): ReactElement | null {
  const navigate = useNavigate();
  const onCreate = (text: InlineRichText): void => {
    void navigate(NEWSLETTER_CONSENT_CREATE_PATH, { state: { prefillText: text } });
  };
  return <NewsletterLegacyConsentLabelPuckControl label={label} onCreate={onCreate} />;
}

/**
 * Outside a router (an embedded editor) the label is still shown, without the action. The field's
 * label is the block's translated one (`blocks.signup.fields.legacyConsentLabel.label`), else core's.
 */
function LegacyConsentLabel({ label }: { label: string | undefined }): ReactElement | null {
  const t = useTranslation('core');
  const shown = label ?? t('pageBuilder.newsletterConsent.legacyLabel');
  return useInRouterContext() ? (
    <LegacyConsentLabelWithNavigation label={shown} />
  ) : (
    <NewsletterLegacyConsentLabelPuckControl label={shown} />
  );
}

const LEGACY_CONSENT_LABEL_FIELD = {
  type: 'custom' as const,
  render: ({ field }: { field: { label?: string } }): ReactElement => <LegacyConsentLabel label={field.label} />,
};

type FieldMap = Record<string, unknown>;
type Composite = { type?: string; arrayFields?: FieldMap };

function withItemFields(fields: FieldMap, name: string, apply: (arrayFields: FieldMap) => FieldMap): FieldMap {
  const list = fields[name] as Composite | undefined;
  if (list?.type !== 'array' || !list.arrayFields) return fields;
  return { ...fields, [name]: { ...list, arrayFields: apply(list.arrayFields) } };
}

/** `fields` with `extra` inserted right after `after`. */
function insertAfter(fields: FieldMap, after: string, extra: FieldMap): FieldMap {
  const out: FieldMap = {};
  for (const [key, field] of Object.entries(fields)) {
    out[key] = field;
    if (key === after) Object.assign(out, extra);
  }
  return out;
}

/**
 * `config` with the newsletter pickers in `topics[].tagCode`, `attributes[].key` and
 * `consents[].code`, the required-consents notice after `consents`, and the admin's
 * legacy-label field (the block's `resolveFields` shows it only while a label is stored).
 */
export function withAdminNewsletterSignupFields(config: ComponentConfig): ComponentConfig {
  let fields: FieldMap = { ...(config.fields ?? {}) };
  fields = withItemFields(fields, 'topics', (item) => ('tagCode' in item ? { ...item, tagCode: TAG_CODE_FIELD } : item));
  fields = withItemFields(fields, 'attributes', (item) => {
    if (!('key' in item)) return item;
    const { type: _type, ...rest } = item;
    return Object.fromEntries(Object.entries(rest).map(([key, field]) => [key, key === 'key' ? CUSTOM_FIELD_FIELD : field]));
  });
  fields = withItemFields(fields, 'consents', (item) => ('code' in item ? { ...item, code: CONSENT_CODE_FIELD } : item));
  if ('consents' in fields) {
    fields = insertAfter(fields, 'consents', { consentsNotice: CONSENTS_NOTICE_FIELD, legacyConsentLabel: LEGACY_CONSENT_LABEL_FIELD });
  }
  return { ...config, fields } as ComponentConfig;
}

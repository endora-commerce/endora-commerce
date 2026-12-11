import { z } from 'zod';
import {
  isCredentialEndpointField,
  type ConfigurationFieldDto,
  type ConfigurationTypeDescriptor,
  type FieldDefinition,
  type ProviderVariant,
} from '@endora-commerce/contracts';
import { assertOutboundDestination, assertOutboundHost } from '@endora-commerce/platform/http';
import { ConfigurationTypeUnknown } from './configuration-type-registry.js';
import { encryptSecretValue, secretValueIsSet } from './secret-value-codec.js';

/** Sentinel a masked secret is echoed back as; submitting it preserves the stored envelope. */
export const SECRET_MASK = '[redacted]';

export interface FieldError {
  field: string;
  message: string;
}

/** A stored secret the update must re-enter, because an endpoint it is sent to changed. */
export interface SecretToReenter {
  /** The secret field's key. */
  field: string;
  /** The secret field's label, for the refusal sentence. */
  label: string;
  /** Labels of the endpoint fields whose change requires it. */
  endpoints: string[];
}

export interface BuildValuesResult {
  values: Record<string, unknown>;
  errors: FieldError[];
  /**
   * Stored secrets that were not re-entered although an endpoint field changed.
   * They are left out of `values`; a caller persisting `values` while this is
   * non-empty would drop them, so it refuses instead.
   */
  secretsToReenter: SecretToReenter[];
}

/** An endpoint value as compared: absent, `null` and blank are one value. */
function endpointValue(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim();
}

/**
 * Field validation + secret masking derived from a configuration-type
 * descriptor (feature 058, research §R2). The credentials core stays
 * type-agnostic (Principle XIV): the write-validator is built purely from the
 * selected provider's `FieldDefinition[]` — the same technique custom-fields
 * uses to derive a validator from a stored definition.
 */

/** Resolve a provider variant within a type descriptor, or throw. */
export function providerVariantFor(
  descriptor: ConfigurationTypeDescriptor,
  providerCode: string,
): ProviderVariant {
  const variant = descriptor.providers.find((p) => p.code === providerCode);
  if (!variant) {
    throw new ConfigurationTypeUnknown(`${descriptor.code}/${providerCode}`);
  }
  return variant;
}

function baseSchemaForField(field: FieldDefinition): z.ZodTypeAny {
  switch (field.kind) {
    case 'number':
      return z.number();
    case 'boolean':
      return z.boolean();
    case 'select': {
      const allowed = (field.options ?? []).map((o) => o.value);
      return z
        .string()
        .refine((v) => allowed.includes(v), { message: `must be one of: ${allowed.join(', ')}` });
    }
    case 'string':
    default:
      return z.string();
  }
}

/**
 * Build a Zod object schema validating a values bag against the provider
 * variant's field definitions. Required fields must be present; required
 * string/select fields must be non-empty. Unknown keys are stripped.
 *
 * Note: write-only secret semantics (a blank/`[redacted]` secret on update
 * preserving the stored envelope) are applied by the update command BEFORE
 * validation, not here — this validator sees the effective values to persist.
 */
export function buildFieldValidator(
  descriptor: ConfigurationTypeDescriptor,
  providerCode: string,
): z.ZodType<Record<string, unknown>> {
  const variant = providerVariantFor(descriptor, providerCode);
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const field of variant.fields) {
    let schema = baseSchemaForField(field);
    if (field.required) {
      if (field.kind === 'string' || field.kind === 'select') {
        schema = (schema as z.ZodString).min(1, { message: 'is required' });
      }
    } else {
      schema = schema.optional();
    }
    shape[field.key] = schema;
  }
  return z.object(shape).strip() as z.ZodType<Record<string, unknown>>;
}

/**
 * Compute the effective values bag to persist, validating each field against the
 * provider descriptor and applying write-only secret semantics (FR-015):
 *
 *  - a secret field submitted blank / omitted / equal to the `[redacted]` mask
 *    keeps the existing envelope; a non-empty secret is encrypted for
 *    `configurationId` and its own field key;
 *  - a non-secret field absent from `submitted` keeps its existing value (so a
 *    partial update need not resend every field);
 *  - required fields must be present and non-empty (per-field error otherwise);
 *  - a stored secret is **not** kept when an endpoint field (see
 *    `isCredentialEndpointField`) changes: it is reported in `secretsToReenter`
 *    and left out of `values`, so the secret is only ever sent where it was
 *    entered for.
 *
 * `existing` is `{}` on create. Errors are collected per field (never throws for
 * a validation problem) so the caller can surface a `CREDENTIAL_VALIDATION_FAILED`
 * envelope carrying every offending field at once.
 */
export function buildPersistableValues(opts: {
  fields: FieldDefinition[];
  submitted: Record<string, unknown>;
  existing: Record<string, unknown>;
  /** The id of the row the values are stored in, which a new secret is sealed for. */
  configurationId: string;
  secretEncryptionKey: string | undefined;
}): BuildValuesResult {
  const { fields, submitted, existing, configurationId, secretEncryptionKey } = opts;
  const values: Record<string, unknown> = {};
  const errors: FieldError[] = [];
  const secretsToReenter: SecretToReenter[] = [];

  // The endpoints this write moves: compared on the effective value, so a
  // field left out of `submitted` keeps its stored value and moves nothing.
  const movedEndpoints = fields
    .filter((field) => !field.secret && isCredentialEndpointField(field))
    .filter((field) => {
      const next = Object.prototype.hasOwnProperty.call(submitted, field.key)
        ? submitted[field.key]
        : existing[field.key];
      return endpointValue(next) !== endpointValue(existing[field.key]);
    })
    .map((field) => field.label);

  for (const field of fields) {
    if (field.secret) {
      const raw = submitted[field.key];
      const providesNew = typeof raw === 'string' && raw.length > 0 && raw !== SECRET_MASK;
      if (providesNew) {
        values[field.key] = encryptSecretValue(
          raw,
          { configurationId, field: field.key },
          secretEncryptionKey,
        );
      } else if (secretValueIsSet(existing[field.key])) {
        if (movedEndpoints.length > 0) {
          secretsToReenter.push({ field: field.key, label: field.label, endpoints: movedEndpoints });
          continue;
        }
        values[field.key] = existing[field.key];
      }
      if (field.required && !(field.key in values)) {
        errors.push({ field: field.key, message: 'is required' });
      }
      continue;
    }

    const hasSubmitted = Object.prototype.hasOwnProperty.call(submitted, field.key);
    const candidate = hasSubmitted ? submitted[field.key] : existing[field.key];

    if (candidate === undefined || candidate === null) {
      if (field.required) errors.push({ field: field.key, message: 'is required' });
      continue;
    }

    const typeError = validateNonSecretValue(field, candidate);
    if (typeError) {
      errors.push({ field: field.key, message: typeError });
      continue;
    }
    values[field.key] = candidate;
  }

  return { values, errors, secretsToReenter };
}

/**
 * An endpoint is where the record's secrets are sent, so it must be a public
 * address (or one the deployment allow-lists): a `url` endpoint is judged as a
 * URL, any other text endpoint as a bare host. Only an endpoint the write sets
 * or changes is judged — a stored one stays editable around it, and every
 * consumer checks it again before connecting. Refuses with the platform's
 * `422 OUTBOUND_DESTINATION_NOT_ALLOWED`, naming the field's key.
 */
export async function assertEndpointDestinations(opts: {
  fields: FieldDefinition[];
  values: Record<string, unknown>;
  existing: Record<string, unknown>;
}): Promise<void> {
  for (const field of opts.fields) {
    if (field.secret || field.kind !== 'string' || !isCredentialEndpointField(field)) continue;
    const value = opts.values[field.key];
    if (typeof value !== 'string' || value.trim() === '') continue;
    if (endpointValue(value) === endpointValue(opts.existing[field.key])) continue;
    if (field.format === 'url') await assertOutboundDestination(value.trim(), { field: field.key });
    else await assertOutboundHost(value, { field: field.key });
  }
}

function validateNonSecretValue(field: FieldDefinition, value: unknown): string | null {
  switch (field.kind) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a number';
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be a boolean';
    case 'select': {
      if (typeof value !== 'string') return 'must be a string';
      const allowed = (field.options ?? []).map((o) => o.value);
      return allowed.includes(value) ? null : `must be one of: ${allowed.join(', ')}`;
    }
    case 'string':
    default:
      if (typeof value !== 'string') return 'must be a string';
      if (field.required && value.trim().length === 0) return 'is required';
      if (field.format === 'url' && value.trim().length > 0 && !isHttpUrl(value.trim())) {
        return 'must be an absolute http or https URL';
      }
      return null;
  }
}

/**
 * Feature 151 (research R21) — the `url` format: an absolute `http:` or
 * `https:` URL. The same rule `@endora-commerce/llm-client` applies before a
 * call, so a value stored here is one a consumer will accept.
 */
function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Redact secret field values for an audit snapshot: a set secret becomes the
 * `[redacted]` mask, non-secret values pass through (FR-014). Never emits a
 * plaintext or an envelope.
 */
export function redactSecretsForAudit(
  values: Record<string, unknown>,
  fields: FieldDefinition[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.secret) {
      out[field.key] = secretValueIsSet(values[field.key]) ? SECRET_MASK : null;
    } else if (Object.prototype.hasOwnProperty.call(values, field.key)) {
      out[field.key] = values[field.key];
    }
  }
  return out;
}

/**
 * Mask a stored values bag for a read DTO: secret fields expose only an `isSet`
 * boolean (never a value); non-secret fields expose their plain value. Returned
 * in descriptor field order. A `maskSecrets` guarantee: a secret value is never
 * emitted (SC-003 / FR-005).
 */
export function maskSecrets(
  values: Record<string, unknown>,
  fields: FieldDefinition[],
): ConfigurationFieldDto[] {
  return fields.map((field) => {
    if (field.secret) {
      return { key: field.key, secret: true, isSet: secretValueIsSet(values[field.key]) };
    }
    return { key: field.key, secret: false, value: values[field.key] };
  });
}

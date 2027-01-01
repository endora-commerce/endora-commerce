import { domainToASCII } from 'node:url';
import { ERROR_CODES, isIpLiteral, type SettingWriteValidator } from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';

/** The settings of `url_redirects` a write validator answers for (research R-17). */
export const URL_REDIRECT_SETTING_CODES = {
  ENABLED: 'url_redirects.enabled',
  CASE_SENSITIVE: 'url_redirects.case_sensitive',
  AUTOMATIC_ENABLED: 'url_redirects.automatic_enabled',
  ALLOWED_EXTERNAL_HOSTS: 'url_redirects.allowed_external_hosts',
  NOT_FOUND_LOG_ENABLED: 'url_redirects.not_found_log_enabled',
  NOT_FOUND_RETENTION_DAYS: 'url_redirects.not_found_retention_days',
  TESTER_ALLOWED_HOSTS: 'url_redirects.tester_allowed_hosts',
  TESTER_BASIC_AUTH: 'url_redirects.tester_basic_auth',
} as const;

const HOST_LIST_CODES: readonly string[] = [
  URL_REDIRECT_SETTING_CODES.ALLOWED_EXTERNAL_HOSTS,
  URL_REDIRECT_SETTING_CODES.TESTER_ALLOWED_HOSTS,
];

const RETENTION = { min: 7, max: 365 } as const;

export type HostListParse =
  | { readonly ok: true; readonly hosts: string[] }
  | { readonly ok: false; readonly host: string; readonly reason: 'wildcard' | 'ip' | 'not_a_host' };

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Parses a host-list setting (research R-6): host names one per line or comma-separated, each an
 * **exact** host — no wildcard, no IP literal, no scheme, path, port or user-info — folded to its
 * IDNA ASCII spelling, so a homograph spelling can never equal an allowed host. A host needs at
 * least two labels: a bare name such as `localhost` is not a public storefront.
 */
export function parseHostList(value: string): HostListParse {
  const hosts: string[] = [];
  for (const piece of value.split(/[\s,]+/)) {
    const raw = piece.trim();
    if (raw === '') continue;
    if (raw.includes('*')) return { ok: false, host: raw, reason: 'wildcard' };
    if (raw.startsWith('[')) return { ok: false, host: raw, reason: 'ip' };
    if (/[/:@?#\\]/.test(raw)) return { ok: false, host: raw, reason: 'not_a_host' };
    if (isIpLiteral(raw)) return { ok: false, host: raw, reason: 'ip' };
    const ascii = domainToASCII(raw.toLowerCase());
    if (ascii === '' || isIpLiteral(ascii)) return { ok: false, host: raw, reason: ascii === '' ? 'not_a_host' : 'ip' };
    const labels = ascii.split('.');
    if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) {
      return { ok: false, host: raw, reason: 'not_a_host' };
    }
    if (!hosts.includes(ascii)) hosts.push(ascii);
  }
  return { ok: true, hosts };
}

const HOST_SENTENCES: Record<'wildcard' | 'ip' | 'not_a_host', string> = {
  wildcard: 'is a wildcard; list each host exactly',
  ip: 'is an IP address; list host names only',
  not_a_host: 'is not a host name; write only the host, without scheme, path or port',
};

const HOST_KEYS: Record<keyof typeof HOST_SENTENCES, string> = {
  wildcard: 'settingRefusals.host.wildcard',
  ip: 'settingRefusals.host.ip',
  not_a_host: 'settingRefusals.host.notAHost',
};

/**
 * The write rules of `url_redirects`' settings, contributed to the `settings` module's validator
 * registry (research R-17, the `seo` crawler-text precedent): the two host lists hold exact host
 * names, and the not-found retention is a whole number of days from 7 to 365. Pure: no I/O.
 */
export function createUrlRedirectSettingsValidator(): SettingWriteValidator {
  return {
    contributorModuleId: 'url_redirects',
    codes: [...HOST_LIST_CODES, URL_REDIRECT_SETTING_CODES.NOT_FOUND_RETENTION_DAYS],
    async validate({ code, proposedValue }) {
      if (code === URL_REDIRECT_SETTING_CODES.NOT_FOUND_RETENTION_DAYS) {
        if (
          typeof proposedValue !== 'number' ||
          !Number.isInteger(proposedValue) ||
          proposedValue < RETENTION.min ||
          proposedValue > RETENTION.max
        ) {
          throw localizableError(
            new HttpError(
              422,
              ERROR_CODES.VALIDATION_FAILED,
              `The not-found log retention must be a whole number of days from ${RETENTION.min} to ${RETENTION.max}.`,
              { settingCode: code, min: RETENTION.min, max: RETENTION.max },
            ),
            { moduleId: 'url_redirects', key: 'settingRefusals.notFoundRetention', params: { min: RETENTION.min, max: RETENTION.max } },
          );
        }
        return;
      }
      // The settings store has already parsed the value against its declared `string` type.
      if (typeof proposedValue !== 'string') return;
      const parsed = parseHostList(proposedValue);
      if (parsed.ok) return;
      throw localizableError(
        new HttpError(
          422,
          ERROR_CODES.VALIDATION_FAILED,
          `"${parsed.host}" ${HOST_SENTENCES[parsed.reason]}.`,
          { settingCode: code, host: parsed.host, reason: parsed.reason },
        ),
        { moduleId: 'url_redirects', key: HOST_KEYS[parsed.reason], params: { host: parsed.host } },
      );
    },
  };
}

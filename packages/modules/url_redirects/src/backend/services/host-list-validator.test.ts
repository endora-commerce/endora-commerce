import { describe, expect, it } from 'vitest';
import { createUrlRedirectSettingsValidator, parseHostList } from './host-list-validator.js';

/**
 * `specs/213-url-redirects/` T029 — the host-list settings (`allowed_external_hosts`,
 * `tester_allowed_hosts`: exact host names, IDNA ASCII, no wildcard, no IP literal) and the
 * not-found retention range (7–365 days), contributed to `settingWriteValidatorRegistry`.
 */

describe('parseHostList (213 T029)', () => {
  it('accepts exact host names, one per line or comma-separated, and folds them to IDNA ASCII', () => {
    expect(parseHostList('partner.example\nShop.Example.com, blog.example ')).toEqual({
      ok: true,
      hosts: ['partner.example', 'shop.example.com', 'blog.example'],
    });
    expect(parseHostList('żółw.example')).toEqual({ ok: true, hosts: ['xn--w-uga1v8h.example'] });
    expect(parseHostList('')).toEqual({ ok: true, hosts: [] });
  });

  it.each([
    ['*.example.com', 'wildcard'],
    ['192.168.0.1', 'ip'],
    ['[::1]', 'ip'],
    ['https://shop.example', 'not_a_host'],
    ['shop.example/path', 'not_a_host'],
    ['user@shop.example', 'not_a_host'],
    ['shop.example:8443', 'not_a_host'],
    ['localhost', 'not_a_host'],
    ['bad_host.example', 'not_a_host'],
  ])('refuses %s (%s)', (value, reason) => {
    const parsed = parseHostList(value);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.reason).toBe(reason);
  });
});

describe('createUrlRedirectSettingsValidator (213 T029)', () => {
  const validator = createUrlRedirectSettingsValidator();
  const input = (code: string, proposedValue: unknown) => ({
    code,
    ownerModuleId: 'url_redirects',
    proposedValue,
    projection: [],
    targetedChannelIds: [],
  });

  it('answers for the two host lists and the retention setting of this module', () => {
    expect(validator.contributorModuleId).toBe('url_redirects');
    expect([...validator.codes].sort()).toEqual([
      'url_redirects.allowed_external_hosts',
      'url_redirects.not_found_retention_days',
      'url_redirects.tester_allowed_hosts',
    ]);
  });

  it('refuses a wildcard or an IP literal with a 422 naming the setting', async () => {
    for (const code of ['url_redirects.allowed_external_hosts', 'url_redirects.tester_allowed_hosts']) {
      await expect(validator.validate(input(code, '*.example.com'))).rejects.toMatchObject({
        statusCode: 422,
        details: { settingCode: code },
      });
      await expect(validator.validate(input(code, '10.0.0.1'))).rejects.toMatchObject({ statusCode: 422 });
      await expect(validator.validate(input(code, 'partner.example'))).resolves.toBeUndefined();
    }
  });

  it('holds the retention to 7–365 whole days', async () => {
    const code = 'url_redirects.not_found_retention_days';
    for (const value of [7, 90, 365]) {
      await expect(validator.validate(input(code, value))).resolves.toBeUndefined();
    }
    for (const value of [6, 366, 30.5, '90']) {
      await expect(validator.validate(input(code, value))).rejects.toMatchObject({ statusCode: 422 });
    }
  });
});

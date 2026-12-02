import { describe, expect, it, vi } from 'vitest';
import { ORGANIZATIONS_JOIN_REQUESTS_DEFAULT_TIME_ZONE, ORGANIZATIONS_SETTING_CODES } from '../../manifest.js';
import { createJoinRequestTimeZoneValidator, joinRequestTimeZoneOf } from './join-request-time-zone.js';

/**
 * `specs/191-membership-join-requests/` research R-15, FR-081 — the store day of
 * the daily limit starts at midnight in `organizations.join_requests.time_zone`,
 * a platform-wide setting (the `related_payers.time_zone` pattern, a
 * module-local copy). A zone the runtime does not know reads as the default.
 */
describe('the join requests’ store time zone', () => {
  it('reads organizations.join_requests.time_zone', async () => {
    const read = vi.fn(async () => 'America/New_York');
    expect(await joinRequestTimeZoneOf(read)()).toBe('America/New_York');
    expect(read).toHaveBeenCalledWith(ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_TIME_ZONE);
  });

  it('falls back to Europe/Warsaw for a zone the runtime does not know, or no value', async () => {
    expect(ORGANIZATIONS_JOIN_REQUESTS_DEFAULT_TIME_ZONE).toBe('Europe/Warsaw');
    expect(await joinRequestTimeZoneOf(async () => 'Mars/Olympus_Mons')()).toBe('Europe/Warsaw');
    expect(await joinRequestTimeZoneOf(async () => null)()).toBe('Europe/Warsaw');
  });

  it('refuses a write of a zone the runtime does not know with 422 VALIDATION_FAILED, and admits an IANA zone', async () => {
    const validator = createJoinRequestTimeZoneValidator();
    expect(validator).toMatchObject({ contributorModuleId: 'organizations', codes: [ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_TIME_ZONE] });
    const input = (proposedValue: unknown) =>
      ({ code: ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_TIME_ZONE, proposedValue }) as Parameters<typeof validator.validate>[0];
    await expect(validator.validate(input('Mars/Olympus_Mons'))).rejects.toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
    await expect(validator.validate(input('Europe/Warsaw'))).resolves.toBeUndefined();
    await expect(validator.validate(input('UTC'))).resolves.toBeUndefined();
  });
});

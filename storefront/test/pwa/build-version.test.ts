import { describe, expect, it } from 'vitest';
import { storefrontBuildVersion } from '../../lib/pwa/build-version';

/** Issue #4017 — the version the service worker is registered under. */
describe('the build version of the service worker', () => {
  const file = (content: string) => () => content;
  const missing = () => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  };

  it('takes the value set in NEXT_PUBLIC_BUILD_ID first', () => {
    expect(storefrontBuildVersion({ NEXT_PUBLIC_BUILD_ID: ' release-42 ' }, file('abc123\n'))).toBe('release-42');
  });

  it("takes Next's build id, the one every server of this build reads, without one", () => {
    expect(storefrontBuildVersion({}, file('abc123\n'))).toBe('abc123');
    expect(storefrontBuildVersion({ NEXT_PUBLIC_BUILD_ID: '  ' }, file('abc123\n'))).toBe('abc123');
  });

  it('falls back to v1 where there is no build, as in development', () => {
    expect(storefrontBuildVersion({}, missing)).toBe('v1');
    expect(storefrontBuildVersion({}, file('  '))).toBe('v1');
  });
});

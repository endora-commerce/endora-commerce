import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  ModulePresenceProvider,
  isSurfaceVisible,
  satisfiesSurfaceSetting,
  useModulePresence,
  useModulePresenceRefresh,
  useSurfaceVisibility,
  type GatedSurface,
} from '@endora-commerce/admin-kit/lib';
import { selectZoneContributions } from '@endora-commerce/admin-kit/zones';
import { zoneComponent } from '@endora-commerce/admin-kit/contributions';
import { adminSession, modulePresence, withSession } from '../helpers/render-with-session';

/**
 * `whenSetting` in the one predicate (`specs/209-quote-led-crm/` R-11, contracts/admin-surfaces.md
 * §1 and §4): a surface conditioned on a surface flag is visible only while the flag has the value
 * it asks for. A flag the session lacks — no `surfaceFlags` in the payload, presence not loaded yet
 * or failed — reads as its declared default, `false` (maintainer review, 2026-12-12): an
 * `equals: false` surface is shown as before the flag existed, an `equals: true` one stays hidden.
 * A surface with no condition is judged exactly as before.
 */

const MODE = 'crm.quote_led_mode';
const deps = (flags: Record<string, boolean> | undefined) => ({
  hasPermission: () => true,
  isModulePresent: () => true,
  ...(flags === undefined
    ? {}
    : { surfaceFlag: (code: string) => (Object.prototype.hasOwnProperty.call(flags, code) ? flags[code] : undefined) }),
});

afterEach(cleanup);

describe('isSurfaceVisible — whenSetting', () => {
  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
    [false, false, true],
  ])('flag %s, condition equals %s → visible %s', (flag, equals, visible) => {
    expect(isSurfaceVisible({ module: 'crm', whenSetting: { code: MODE, equals } }, deps({ [MODE]: flag }))).toBe(visible);
  });

  it.each([
    [true, false],
    [false, true],
  ])('judges a missing flag by its default, false: equals %s → visible %s', (equals, visible) => {
    expect(isSurfaceVisible({ whenSetting: { code: MODE, equals } }, deps({}))).toBe(visible);
    expect(isSurfaceVisible({ whenSetting: { code: MODE, equals } }, deps(undefined))).toBe(visible);
  });

  it('judges a surface with no condition as before, flags or not (off state)', () => {
    expect(isSurfaceVisible({ module: 'crm' }, deps(undefined))).toBe(true);
    expect(isSurfaceVisible({ module: 'crm' }, deps({}))).toBe(true);
    expect(isSurfaceVisible({ module: 'crm' }, { ...deps({ [MODE]: true }), isModulePresent: () => false })).toBe(false);
  });

  it('decides permission and presence first: a met condition does not reveal a refused surface', () => {
    const flags = deps({ [MODE]: true });
    expect(
      isSurfaceVisible({ requiredPermission: 'crm:read', whenSetting: { code: MODE, equals: true } }, {
        ...flags,
        hasPermission: () => false,
      }),
    ).toBe(false);
  });

  it('does not read an Object.prototype member as a flag', () => {
    expect(satisfiesSurfaceSetting({ code: 'constructor', equals: true }, deps({}).surfaceFlag)).toBe(false);
    expect(satisfiesSurfaceSetting({ code: 'constructor', equals: false }, deps({}).surfaceFlag)).toBe(true);
  });
});

function Probe({ surfaces }: { surfaces: Record<string, GatedSurface> }): ReactNode {
  const isVisible = useSurfaceVisibility();
  return (
    <ul>
      {Object.entries(surfaces)
        .filter(([, surface]) => isVisible(surface))
        .map(([name]) => (
          <li key={name}>{name}</li>
        ))}
    </ul>
  );
}

const SURFACES: Record<string, GatedSurface> = {
  plain: { module: 'crm' },
  inMode: { module: 'crm', whenSetting: { code: MODE, equals: true } },
  outOfMode: { module: 'crm', whenSetting: { code: MODE, equals: false } },
};

const UNOWNED: Record<string, GatedSurface> = {
  plain: {},
  inMode: { whenSetting: { code: MODE, equals: true } },
  outOfMode: { whenSetting: { code: MODE, equals: false } },
};

function mount(surfaceFlags?: Record<string, boolean>): string[] {
  render(
    withSession(<Probe surfaces={SURFACES} />, {
      session: adminSession({ permissions: ['*'] }),
      presence: modulePresence({ present: ['crm'], ...(surfaceFlags === undefined ? {} : { surfaceFlags }) }),
    }),
  );
  return screen.queryAllByRole('listitem').map((item) => item.textContent ?? '');
}

describe('useSurfaceVisibility — the session’s surface flags', () => {
  it('shows the in-mode surface while the flag is true', () => {
    expect(mount({ [MODE]: true })).toEqual(['plain', 'inMode']);
  });

  it('shows the out-of-mode surface while the flag is false', () => {
    expect(mount({ [MODE]: false })).toEqual(['plain', 'outOfMode']);
  });

  it('shows the out-of-mode surface, not the in-mode one, when the payload carries no flags (an older backend)', () => {
    expect(mount()).toEqual(['plain', 'outOfMode']);
    cleanup();
    expect(mount({})).toEqual(['plain', 'outOfMode']);
  });

  it('shows the out-of-mode surface while presence is loading and after its fetch failed', async () => {
    function Status(): ReactNode {
      const { isLoading, error } = useModulePresence();
      return <output>{isLoading ? 'loading' : error !== null ? 'failed' : 'loaded'}</output>;
    }
    // No `initial`: the provider fetches for itself, and the test setup refuses every request
    // but the i18n bundle — the failed presence read.
    render(
      withSession(
        <ModulePresenceProvider>
          <Status />
          {/* No owning module: presence answers `false` for every module until its first reply,
              so only the flag is judged while loading. */}
          <Probe surfaces={UNOWNED} />
        </ModulePresenceProvider>,
        { session: adminSession({ permissions: ['*'] }) },
      ),
    );
    const listed = () => screen.queryAllByRole('listitem').map((item) => item.textContent ?? '');
    expect(screen.getByRole('status').textContent).toBe('loading');
    expect(listed()).toContain('outOfMode');
    expect(listed()).not.toContain('inMode');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('failed'));
    expect(listed()).toEqual(['plain', 'outOfMode']);
  });
});

describe('selectZoneContributions — whenSetting is threaded through', () => {
  const contribution = (equals: boolean) => ({
    ...zoneComponent('opportunity.detail.sidebar', () => Promise.resolve({ default: () => null }), {
      whenSetting: { code: MODE, equals },
    }),
    module: 'crm',
  });

  it('keeps only the contribution whose condition holds, and the equals-false one when the flag is missing', () => {
    const both = [contribution(true), contribution(false)];
    const visible = (flags: Record<string, boolean> | undefined) =>
      selectZoneContributions(both, 'opportunity.detail.sidebar', {}, (surface) => isSurfaceVisible(surface, deps(flags))).map(
        (entry) => entry.whenSetting?.equals,
      );
    expect(visible({ [MODE]: true })).toEqual([true]);
    expect(visible({ [MODE]: false })).toEqual([false]);
    expect(visible({})).toEqual([false]);
    expect(visible(undefined)).toEqual([false]);
  });
});

describe('useModulePresenceRefresh', () => {
  function Refresher(): ReactNode {
    const refresh = useModulePresenceRefresh();
    return <span>{typeof refresh}</span>;
  }

  it('answers a no-op outside a presence provider, so a screen rendered alone can still save', async () => {
    render(<Refresher />);
    expect(screen.getByText('function')).toBeTruthy();
  });
});

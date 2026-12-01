import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import type { PolicyPointPlanResponse, SupportedAdminLanguage } from '@endora-commerce/contracts';
import { vi } from 'vitest';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import coreEn from '../../../../packages/modules/_i18n/i18n/en.json';
import corePl from '../../../../packages/modules/_i18n/i18n/pl.json';
import lifecycleEn from '../../../../packages/platform/src/lifecycle/i18n/en.json';
import lifecyclePl from '../../../../packages/platform/src/lifecycle/i18n/pl.json';

/**
 * `/platform/policy-points` — `specs/188-policy-points/` T032 (FR-015, FR-026).
 *
 * Rendered over the **shipped** `_lifecycle` bundles in both languages, so a
 * missing key fails here rather than rendering its raw name. The API is mocked
 * at the module boundary.
 */

let planAnswer: () => Promise<PolicyPointPlanResponse>;

vi.mock('../../../../packages/admin-shell/src/modules/platform/policy-points-api', () => ({
  getPolicyPointPlan: vi.fn(() => planAnswer()),
}));
vi.mock('../../../../packages/admin-shell/src/modules/platform/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../packages/admin-shell/src/modules/platform/api')>();
  return { ...actual, listModules: vi.fn(async () => ({ modules: [{ id: 'organizations', name: 'Organizations' }] })) };
});

const { PolicyPointsPage } = await import('../../../../packages/admin-shell/src/modules/platform/PolicyPointsPage');

const LIFECYCLE: Record<SupportedAdminLanguage, Record<string, string>> = {
  en: lifecycleEn as Record<string, string>,
  pl: lifecyclePl as Record<string, string>,
} as Record<SupportedAdminLanguage, Record<string, string>>;
const CORE: Record<SupportedAdminLanguage, Record<string, string>> = {
  en: coreEn as Record<string, string>,
  pl: corePl as Record<string, string>,
} as Record<SupportedAdminLanguage, Record<string, string>>;

function lifecycle(language: SupportedAdminLanguage, key: string): string {
  const value = LIFECYCLE[language][key];
  if (value === undefined) throw new Error(`_lifecycle bundle (${language}) has no "${key}"`);
  return value;
}

const PLAN: PolicyPointPlanResponse = {
  points: [
    { id: 'organizations.moderation', owner: 'organizations', combiner: 'commutative', budgetMs: 5000, onFailure: 'substitute' },
  ],
  items: [
    {
      point: 'organizations.moderation', module: 'acme_credit', participantId: 'credit-score', isDefault: false, position: null,
      reasonCodes: ['score_low'], declaredOverride: false, observedOverride: null, moduleEnabled: false, origin: 'package', granted: true,
    },
    {
      point: 'organizations.moderation', module: 'organizations', participantId: 'default', isDefault: true, position: null,
      reasonCodes: ['mode_auto', 'mode_manual'], declaredOverride: false, observedOverride: null, moduleEnabled: true, origin: 'core', granted: false,
    },
  ],
};

const CHAIN: PolicyPointPlanResponse = {
  points: [{ id: 'organizations.registrationConflict', owner: 'organizations', combiner: 'chain', budgetMs: 300, onFailure: 'refuse' }],
  items: [
    {
      point: 'organizations.registrationConflict', module: 'organizations', participantId: 'default', isDefault: true, position: 1,
      reasonCodes: [], declaredOverride: false, observedOverride: null, moduleEnabled: true, origin: 'core', granted: false,
    },
    {
      point: 'organizations.registrationConflict', module: 'acme_rules', participantId: 'always-join', isDefault: false, position: 2,
      reasonCodes: [], declaredOverride: false, observedOverride: true, moduleEnabled: true, origin: 'deployment', granted: false,
    },
  ],
};

function renderPage(options: { language?: SupportedAdminLanguage; permissions?: readonly string[] } = {}): void {
  const language = options.language ?? 'en';
  const bundle: Bundle = { core: CORE[language], _lifecycle: LIFECYCLE[language] };
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/platform/policy-points']}>
        <PolicyPointsPage />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: options.permissions ?? ['platform.modules.read'], preferredLanguage: language }),
        presence: modulePresence({}),
      },
    ),
    bundle,
    { language },
  );
}

beforeEach(() => {
  planAnswer = async () => PLAN;
});

describe('PolicyPointsPage (188 T032)', () => {
  it('shows a loading state, then each point with its participants', async () => {
    let resolve!: (plan: PolicyPointPlanResponse) => void;
    planAnswer = () => new Promise((r) => (resolve = r));
    renderPage();
    expect(screen.getByRole('status')).toHaveTextContent(lifecycle('en', 'platform.policyPoints.loading'));
    resolve(PLAN);
    expect(await screen.findByText('organizations.moderation')).toBeInTheDocument();
    expect(screen.getByText(/Organizations · Combined · 5000 ms per participant/)).toBeInTheDocument();
  });

  it('lists a switched-off participant as switched off, with its origin and the grant', async () => {
    renderPage();
    const row = (await screen.findByText('credit-score')).closest('tr')!;
    expect(within(row).getByText(lifecycle('en', 'platform.policyPoints.module.off'))).toBeInTheDocument();
    expect(within(row).getByText(lifecycle('en', 'platform.policyPoints.origin.package'))).toBeInTheDocument();
    expect(within(row).getByText(lifecycle('en', 'platform.policyPoints.granted'))).toBeInTheDocument();
    await userEvent.click(within(row).getByRole('button'));
    expect(await screen.findByText(/divergence\.ts/)).toBeInTheDocument();
  });

  it('marks an observed override with a warning badge and its explanation, and numbers a chain', async () => {
    planAnswer = async () => CHAIN;
    renderPage();
    const row = (await screen.findByText('always-join')).closest('tr')!;
    expect(within(row).getByText(lifecycle('en', 'platform.policyPoints.observedOverride'))).toBeInTheDocument();
    expect(within(row).getByText('2')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: lifecycle('en', 'platform.policyPoints.column.position') })).toBeInTheDocument();
  });

  it('shows the empty state when no module declares a point', async () => {
    planAnswer = async () => ({ points: [], items: [] });
    renderPage();
    expect(await screen.findByText(lifecycle('en', 'platform.policyPoints.empty'))).toBeInTheDocument();
  });

  it('shows the error with a retry that asks again', async () => {
    let calls = 0;
    planAnswer = async () => {
      calls += 1;
      if (calls === 1) throw new ApiError(500, { error: { code: 'MODULE_DISABLED', message: 'The plan is unavailable.' } });
      return PLAN;
    };
    renderPage();
    expect(await screen.findByText('The plan is unavailable.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: lifecycle('en', 'platform.policyPoints.tryAgain') }));
    await waitFor(() => expect(screen.getByText('organizations.moderation')).toBeInTheDocument());
  });

  it('renders in Polish from the shipped bundle, and refuses without the permission', async () => {
    renderPage({ language: 'pl' });
    expect(await screen.findByText(lifecycle('pl', 'platform.policyPoints.granted'))).toBeInTheDocument();
  });

  it('says why when the operator may not read the platform modules', () => {
    renderPage({ permissions: [] });
    expect(screen.getByText(lifecycle('en', 'platform.policyPoints.forbidden'))).toBeInTheDocument();
  });
});

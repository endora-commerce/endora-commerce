import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * Issue #3238 — an operator holding `transactional_emails:read` without
 * `transactional_emails:write` opens an e-mail, a block or a template: the
 * screen says it is read-only, and the canvas is opened read-only, so nothing
 * on it can be changed. With the write code, neither.
 */

let granted = new Set<string>();
const paneProps: Array<Record<string, unknown>> = [];

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    useAuth: () => ({ hasPermission: (code: string) => granted.has(code) }),
  };
});

vi.mock(
  '../../../../packages/modules/transactional_emails/src/admin/components/EmailEditorPane',
  () => ({
    EmailEditorPane: (props: Record<string, unknown>): ReactElement => {
      paneProps.push(props);
      return <div data-testid="canvas-stub">canvas</div>;
    },
  }),
);

const { EmailEditor } = await import(
  '../../../../packages/modules/transactional_emails/src/admin/pages/EmailEditor'
);
const { EmailFragmentEditor } = await import(
  '../../../../packages/modules/transactional_emails/src/admin/pages/EmailFragmentEditor'
);

function bundleOf(pkg: string): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/${pkg}/i18n/en.json`), 'utf8'),
  ) as Record<string, string>;
}
const en = bundleOf('transactional_emails');
const core = bundleOf('_i18n');
function copy(key: string): string {
  const value = en[key];
  if (!value) throw new Error(`transactional_emails/i18n/en.json carries no "${key}"`);
  return value;
}

const content = { root: { props: {} }, content: [] };
const detail = {
  code: 'order_confirmation',
  name: 'Order confirmation',
  ownerModule: 'orders',
  group: 'orders',
  description: null,
  active: true,
  languages: ['en-US'],
  editableLanguages: ['en-US'],
  variables: [],
  scope: { salesChannelId: null, language: 'en-US' },
  contentLanguages: ['en-US'],
  effective: { subject: 'Your order', content, source: 'default', language: 'en-US' },
  default: { subject: 'Your order', content },
  hasGlobalOverride: false,
  hasChannelOverride: false,
  deactivatable: true,
  nonDeactivatableReason: null,
};
const fragment = { id: 'fragment-1', code: 'footer', name: 'Shop footer', languages: ['en-US'], content: { 'en-US': content }, version: 2 };

function renderAt(path: string, routePath: string, element: ReactElement): void {
  renderWithI18n(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={routePath} element={element} />
      </Routes>
    </MemoryRouter>,
    { transactional_emails: en, core },
  );
}

beforeEach(() => {
  paneProps.length = 0;
  vi.spyOn(apiClient, 'get').mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/admin/sales-channels')) {
      return Promise.resolve({ items: [], page: 1, pageSize: 100, total: 0 } as never);
    }
    if (path.startsWith('/api/v1/admin/transactional-emails/order_confirmation')) {
      return Promise.resolve({ data: detail } as never);
    }
    if (/\/transactional-emails\/(blocks|templates)\/fragment-1$/.test(path)) {
      return Promise.resolve({ data: fragment } as never);
    }
    return Promise.resolve({ data: { items: [] } } as never);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const SCREENS: ReadonlyArray<[string, () => void]> = [
  ['the e-mail editor', () => renderAt('/transactional-emails/order_confirmation', '/transactional-emails/:code', <EmailEditor />)],
  [
    'the block editor',
    () =>
      renderAt(
        '/transactional-emails/blocks/fragment-1',
        '/transactional-emails/blocks/:id',
        <EmailFragmentEditor kind="block" />,
      ),
  ],
];

describe.each(SCREENS)('%s for a read-only operator (issue #3238)', (_name, open) => {
  it('says the e-mail is read-only and opens the canvas read-only', async () => {
    granted = new Set(['transactional_emails:read']);
    open();
    expect(await screen.findByText(copy('editor.readOnly'))).toBeInTheDocument();
    await screen.findByTestId('canvas-stub');
    expect(paneProps.length).toBeGreaterThan(0);
    expect(paneProps.every((props) => props['readOnly'] === true)).toBe(true);
  });

  it('says nothing of the kind with the write code, and the canvas is editable', async () => {
    granted = new Set(['transactional_emails:read', 'transactional_emails:write']);
    open();
    await screen.findByTestId('canvas-stub');
    expect(screen.queryByText(copy('editor.readOnly'))).toBeNull();
    expect(paneProps.some((props) => props['readOnly'] === true)).toBe(false);
  });
});

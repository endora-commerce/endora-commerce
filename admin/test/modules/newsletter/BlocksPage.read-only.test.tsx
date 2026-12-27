import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * Issue #3238 — a role holding `newsletter:read` without `newsletter:write`
 * reads the e-mail blocks: the list offers no New block, Edit or Delete, and
 * each row has a View action that opens the block read-only — a read-only
 * canvas, a read-only name, an active box that cannot be changed, no Save, and
 * a way back to the list. With the write code the list and the editor are as
 * before.
 */

let granted = new Set<string>();
const paneProps: Array<Record<string, unknown>> = [];

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, useAuth: () => ({ hasPermission: (code: string) => granted.has(code) }) };
});

vi.mock('@endora-commerce/page-builder-admin/email', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/page-builder-admin/email')>(
    '@endora-commerce/page-builder-admin/email',
  );
  return {
    ...actual,
    EmailEditorPane: (props: Record<string, unknown>): ReactElement => {
      paneProps.push(props);
      return <div data-testid="canvas-stub" />;
    },
  };
});

const { newsletterClient } = await import('../../../../packages/modules/newsletter/src/admin/api/newsletter-client');
const { BlocksPage } = await import('../../../../packages/modules/newsletter/src/admin/pages/BlocksPage');

function bundleOf(pkg: string, language = 'en'): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(__dirname, `../../../../packages/modules/${pkg}/i18n/${language}.json`), 'utf8'),
  ) as Record<string, string>;
}
const core = bundleOf('_i18n');
const newsletter = bundleOf('newsletter');
const newsletterPl = bundleOf('newsletter', 'pl');

function copy(key: string): string {
  const value = newsletter[key];
  if (!value) throw new Error(`newsletter/i18n/en.json carries no "${key}"`);
  return value;
}

const block = {
  id: 'block-1',
  code: 'promo_footer',
  name: 'Promo footer',
  active: true,
  isSystem: false,
  version: 4,
  content: { root: { props: {} }, content: [] },
};

beforeEach(() => {
  paneProps.length = 0;
  vi.spyOn(newsletterClient, 'listCustomFields').mockResolvedValue({ items: [] } as never);
  vi.spyOn(newsletterClient, 'listBlocks').mockResolvedValue({
    items: [{ id: block.id, code: block.code, name: block.name, active: true, isSystem: false }],
  } as never);
  vi.spyOn(newsletterClient, 'getBlock').mockResolvedValue(block as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage(): void {
  renderWithI18n(<BlocksPage />, { core, newsletter });
}

describe('BlocksPage for a role without newsletter:write (issue #3238)', () => {
  beforeEach(() => {
    granted = new Set(['newsletter:read']);
  });

  it('lists the blocks with a View action and no New block, Edit or Delete', async () => {
    renderPage();
    await screen.findByText('Promo footer');
    expect(screen.getByRole('button', { name: copy('emailBlocks.action.view') })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: copy('emailBlocks.new.title') })).toBeNull();
    expect(screen.queryByRole('button', { name: core['common.action.edit']! })).toBeNull();
    expect(screen.queryByRole('button', { name: core['common.action.delete']! })).toBeNull();
  });

  it('ships the View label in Polish too', () => {
    expect(newsletterPl['emailBlocks.action.view']).toBeDefined();
    expect(newsletterPl['emailBlocks.action.view']).not.toBe(newsletter['emailBlocks.action.view']);
  });

  it('View opens the block read-only, with no Save, and Back returns to the list', async () => {
    renderPage();
    await screen.findByText('Promo footer');
    fireEvent.click(screen.getByRole('button', { name: copy('emailBlocks.action.view') }));

    const name = (await screen.findByDisplayValue('Promo footer')) as HTMLInputElement;
    expect(screen.getByText(copy('common.readOnly'))).toBeInTheDocument();
    expect(name).toHaveAttribute('readonly');
    expect(screen.getByRole('checkbox', { name: copy('emailBlocks.field.active') })).toBeDisabled();
    expect(paneProps.length).toBeGreaterThan(0);
    expect(paneProps.every((props) => props['readOnly'] === true)).toBe(true);
    expect(screen.queryByRole('button', { name: copy('emailBlocks.saveChanges') })).toBeNull();

    fireEvent.change(name, { target: { value: 'Changed' } });
    expect(name.value).toBe('Promo footer');

    fireEvent.click(screen.getByRole('button', { name: core['common.action.back']! }));
    expect(await screen.findByRole('button', { name: copy('emailBlocks.action.view') })).toBeInTheDocument();
  });
});

describe('BlocksPage with newsletter:write', () => {
  beforeEach(() => {
    granted = new Set(['newsletter:read', 'newsletter:write']);
  });

  it('offers Edit and Delete, no View, and Edit opens an editable block', async () => {
    renderPage();
    await screen.findByText('Promo footer');
    expect(screen.queryByRole('button', { name: copy('emailBlocks.action.view') })).toBeNull();
    expect(screen.getByRole('button', { name: core['common.action.delete']! })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: core['common.action.edit']! }));

    const name = (await screen.findByDisplayValue('Promo footer')) as HTMLInputElement;
    expect(name).not.toHaveAttribute('readonly');
    expect(screen.queryByText(copy('common.readOnly'))).toBeNull();
    expect(paneProps.some((props) => props['readOnly'] === true)).toBe(false);
    expect(screen.getByRole('button', { name: copy('emailBlocks.saveChanges') })).toBeInTheDocument();
  });
});

import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import {
  DefaultAdminDeliveryMethodRenderer,
} from '../../../../packages/modules/delivery_methods/src/admin/renderers/registry';
import type { AdminDeliveryMethod } from '../../../../packages/modules/delivery_methods/src/admin/api/delivery-methods-client';

/**
 * Issue #2602 — the default list renderer names a delivery method in the admin's
 * language, which is any enabled language, rather than English first.
 */
function renderName(name: Record<string, string>, language: string): void {
  const method = { id: 'm-1', code: 'm-code', adapter: 'manual', name } as unknown as AdminDeliveryMethod;
  render(
    <TranslationProvider language={language} initialBundle={{}} initialFallbackBundle={{}}>
      {DefaultAdminDeliveryMethodRenderer(method)}
    </TranslationProvider>,
  );
}

describe('DefaultAdminDeliveryMethodRenderer — admin language (#2602)', () => {
  it('names the method in German for a German admin', () => {
    renderName({ 'en-US': 'Standard', 'de-DE': 'Normal' }, 'de');
    expect(screen.getByText('Normal', { exact: false })).toBeInTheDocument();
    expect(screen.queryByText('Standard', { exact: false })).toBeNull();
  });

  it('keeps the stored default before English for an admin language with no name', () => {
    renderName({ 'en-US': 'Standard', default: 'Standardowa' }, 'de');
    expect(screen.getByText('Standardowa', { exact: false })).toBeInTheDocument();
  });

  it('falls back to the code when no name is stored', () => {
    renderName({}, 'de');
    expect(screen.getByText('m-code', { exact: false })).toBeInTheDocument();
  });
});

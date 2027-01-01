import { expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/** Issue #4014 — *New promotion* with a code that exists overwrote the promotion that has it. */

const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: {
    get: () => Promise.resolve({ data: [] }),
    post: (...args: unknown[]) => postSpy(...args),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

const { PromotionEditPage } = await import('../../../../packages/modules/promotions/src/admin/pages/PromotionEditPage');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const CORE = read('../packages/modules/_i18n/i18n/en.json');
const TEXT = read('../packages/modules/promotions/i18n/en.json');

it('shows a taken code at the code field, keeps what was typed, and saves with another code', async () => {
  const user = userEvent.setup();
  const message = TEXT['errors.PROMOTION_CODE_TAKEN']!.replace('{promotionCode}', 'SUMMER');
  postSpy.mockRejectedValueOnce(
    new ApiError(409, { error: { code: 'PROMOTION_CODE_TAKEN', message, details: { promotionCode: 'SUMMER' } } }),
  );
  postSpy.mockResolvedValueOnce({ data: {} });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/promotions/new']}>
        <Routes>
          <Route path="/promotions/new" element={<PromotionEditPage />} />
          <Route path="/promotions" element={<p>the list</p>} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['promotions'] }), contributions: [] },
    ),
    { core: CORE, promotions: TEXT },
  );
  const name = await screen.findByLabelText(CORE['promotions.field.name']!);
  const code = screen.getByLabelText(CORE['promotions.field.code']!);
  await user.type(name, 'Winter sale');
  await user.type(code, 'SUMMER');
  const save = (): Promise<void> => user.click(screen.getByRole('button', { name: CORE['promotions.edit.save']! }));
  await save();

  await waitFor(() => expect(code).toHaveFocus());
  expect(code).toBeInvalid();
  expect(code).toHaveAccessibleDescription(message);
  expect(name).toHaveValue('Winter sale');

  await user.type(code, '-2');
  expect(code).toBeValid();
  await save();
  expect(await screen.findByText('the list')).toBeInTheDocument();
  expect(postSpy.mock.calls.map(([, body]) => (body as { code: string }).code)).toEqual(['SUMMER', 'SUMMER-2']);
});

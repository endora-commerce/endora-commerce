import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Data } from '@puckeditor/core';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import {
  fieldsPanel,
  mountPageBuilderEditor,
  outlineButtons,
  selectOutlineItem,
  stubEditorApi,
} from '../modules/cms/page-builder-editor-harness';
import { NESTED_PAGES } from './nested-pages';

/**
 * Issue #2327 — a stored page opens and saves unchanged, whichever version of Puck is installed: the
 * editor reports nothing when a page is opened and its blocks are selected, and an edit of one block
 * leaves every other value as it was stored. `compare-versions.tsx` beside this file compares two
 * versions of Puck over many more documents.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { get: vi.fn(() => Promise.resolve({ data: [] })), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

afterEach(() => cleanup());

const open = async (page: Data) => {
  stubEditorApi(vi.mocked(apiClient) as never);
  return mountPageBuilderEditor(structuredClone(page));
};

describe('a stored page of nested blocks (#2327)', () => {
  it.each(Object.entries(NESTED_PAGES))('is not changed by opening it and selecting its blocks: %s', async (_name, page) => {
    const editor = await open(page);
    const count = outlineButtons().length;
    expect(count).toBeGreaterThanOrEqual(page.content.length);
    for (let index = 0; index < count; index += 1) await selectOutlineItem(index);
    expect(editor.latest()).toBeNull();
  });

  it('keeps every other value when one nested block is edited', async () => {
    const page = NESTED_PAGES.sections!;
    const editor = await open(page);
    const index = outlineButtons().findIndex((button) => /^\W*Section$/.test(button.textContent ?? ''));
    await selectOutlineItem(index);
    const anchor = fieldsPanel()!.querySelector<HTMLInputElement>('[data-pb-field="anchor"] input')!;
    expect(anchor.value).toBe('offer');
    await act(async () => {
      fireEvent.change(anchor, { target: { value: 'our-offer' } });
      await new Promise((settle) => setTimeout(settle, 400));
    });
    const expected = JSON.parse(JSON.stringify(page).replace('"anchor":"offer"', '"anchor":"our-offer"')) as Data;
    expect(editor.latest()).toEqual(expected);
  });
});

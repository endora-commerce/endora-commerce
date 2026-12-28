import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

vi.mock('@endora-commerce/admin-kit/lib', async (original) => {
  const actual = await original<typeof import('@endora-commerce/admin-kit/lib')>();
  return { ...actual, apiClient: { ...actual.apiClient, get: vi.fn() } };
});

import { apiClient } from '@endora-commerce/admin-kit/lib';
import { mountPageBuilderEditor, selectOutlineItem, stubEditorApi } from './page-builder-editor-harness';

/** Issue #3135 — the page builder of a Polish admin, as it is mounted. */
describe('the page builder in Polish', () => {
  beforeEach(() => stubEditorApi(apiClient as never));
  afterEach(cleanup);

  const words = (): string[] => {
    const found: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) found.push(walker.currentNode.textContent?.trim() ?? '');
    return found.filter(Boolean);
  };

  it('shows none of the English words and ids Puck falls back to', async () => {
    await mountPageBuilderEditor(
      { root: { props: {} }, content: [{ type: 'cms.Heading', props: { id: 'h1', text: 'Witaj' } }] } as never,
      { language: 'pl' },
    );
    for (const word of ['legacy-side-bar', 'Components', 'Outline', 'Page', 'title']) {
      expect(words(), word).not.toContain(word);
    }
    expect(words()).toEqual(expect.arrayContaining(['Bloki', 'Struktura', 'Nazwa w edytorze']));
    expect(document.querySelector('[aria-label="Przenieś wyżej"]')).not.toBeNull();

    await selectOutlineItem(0);
    const tabs = [...document.querySelectorAll('[role="tablist"] [role="tab"]')].map((tab) => tab.textContent);
    expect(tabs[0]).toBe('Ogólne');
  });
});

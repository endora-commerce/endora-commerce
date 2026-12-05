import { describe, expect, it } from 'vitest';
import type { AppState, ComponentData, Config, Permissions } from '@puckeditor/core';
import { defaultPageBuilderConfig } from '../index.js';

/**
 * `specs/199-page-builder-instance-batch/` US1 — a `cms.Column` may be
 * duplicated, dragged and inserted beside wherever its `cms.Row` stands,
 * including a row inside a tab's or an accordion item's panel (`items[].panel`),
 * and nowhere else.
 */

const config = defaultPageBuilderConfig as Config;
const resolve = config.components['cms.Column']!.resolvePermissions!;
const ALL: Partial<Permissions> = { drag: true, duplicate: true, delete: true, edit: true, insert: true };

const column = (id: string): ComponentData => ({ type: 'cms.Column', props: { id, content: [] } }) as ComponentData;
const row = (id: string, columns: ComponentData[]): ComponentData =>
  ({ type: 'cms.Row', props: { id, columns } }) as unknown as ComponentData;

function stateOf(content: unknown[]): AppState {
  return { data: { root: { props: {} }, content, zones: {} }, ui: {} } as unknown as AppState;
}

async function permissionsOf(item: ComponentData, content: unknown[], parent: ComponentData | null = null) {
  return resolve(item as never, {
    changed: {},
    lastPermissions: {},
    permissions: ALL,
    appState: stateOf(content),
    lastData: null,
    parent,
  } as never);
}

describe('cms.Column permissions', () => {
  it('a column in a row inside a tab panel can be duplicated, dragged and inserted beside (instance bug)', async () => {
    const target = column('col-2');
    const tabs = {
      type: 'cms.Tabs',
      props: { id: 'tabs-1', items: [{ label: 'Sprzedaż', panel: [row('row-1', [column('col-1'), target])] }] },
    };
    const result = await permissionsOf(target, [tabs]);
    expect(result).toMatchObject({ duplicate: true, drag: true, insert: true });
  });

  it('the same in an accordion item panel inside a section', async () => {
    const target = column('col-9');
    const accordion = { type: 'cms.Accordion', props: { id: 'acc-1', items: [{ title: 'Q', panel: [row('row-9', [target])] }] } };
    const section = { type: 'cms.Section', props: { id: 'sec-1', content: [accordion] } };
    expect(await permissionsOf(target, [section])).toMatchObject({ duplicate: true, drag: true, insert: true });
  });

  it("reads Puck's own parent when it is given", async () => {
    const target = column('col-3');
    expect(await permissionsOf(target, [], row('row-3', [target]))).toMatchObject({ duplicate: true });
    expect(await permissionsOf(target, [], { type: 'cms.Section', props: { id: 's' } } as ComponentData)).toMatchObject({
      duplicate: false,
      drag: false,
      insert: false,
    });
  });

  it('a column outside a row keeps no duplicate, drag or insert', async () => {
    const target = column('col-4');
    expect(await permissionsOf(target, [target])).toMatchObject({ duplicate: false, drag: false, insert: false });
  });
});

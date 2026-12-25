import { useMemo, type MutableRefObject, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { Puck, usePuck, type Config, type Data } from '@puckeditor/core';
import { useLoadCompletionFilter, type LoadCompletionFilter } from '@endora-commerce/page-builder-admin';

/**
 * Issue #3034 — the filter that tells the canvas completing a document on load
 * from an operator's edit, on the **real** Puck: its store, reducer, history and
 * resolver runs. Each edit is the first action after opening, with nothing
 * selected, dispatched the way Puck's own UI dispatches it (the drawer's
 * `insert`, the outline's `move` / `reorder` / `remove`, the history's `set`,
 * the fields panel's `replaceRoot`, a text edited on the canvas as a `replace`
 * after its resolver ran or of a block with none). Every one of them must reach
 * `onChange`; only the completion on load may not.
 */

type UsePuck = ReturnType<typeof usePuck>;

let releaseLogo: (() => void) | null = null;
let holdLogo = false;

const CONFIG: Config = {
  root: { fields: { title: { type: 'text' } } },
  components: {
    Logo: {
      fields: { src: { type: 'text' } },
      resolveData: async ({ props }, { trigger }) => {
        if (holdLogo) await new Promise<void>((done) => (releaseLogo = done));
        return trigger === 'load' && !props.src ? { props: { src: '{{var branding.logoUrl}}' } } : { props };
      },
      render: ({ src }) => <img alt="" src={String(src ?? '')} />,
    },
    Text: {
      fields: { text: { type: 'text' } },
      render: ({ text }) => <p>{String(text ?? '')}</p>,
    },
  },
};

// Puck keeps the last resolver result per block id for the whole module, so a block
// reloaded under the same id is not completed again: every test opens its own ids.
let run = 0;
let L1 = 'l1';
let T1 = 't1';
let T2 = 't2';
function stored(): Data {
  run += 1;
  L1 = `l1-${run}`;
  T1 = `t1-${run}`;
  T2 = `t2-${run}`;
  return {
    root: { props: { title: 'Stored' } },
    content: [
      { type: 'Logo', props: { id: L1 } },
      { type: 'Text', props: { id: T1, text: 'a' } },
      { type: 'Text', props: { id: T2, text: 'b' } },
    ],
  };
}

const ZONE = 'root:default-zone';

function Probe({ into }: { into: MutableRefObject<UsePuck | null> }): null {
  into.current = usePuck();
  return null;
}

function Harness(props: {
  onChange: (data: Data) => void;
  onLoad: (data: Data) => void;
  puck: MutableRefObject<UsePuck | null>;
  filter: MutableRefObject<{ filter: LoadCompletionFilter; config: Config } | null>;
  data: Data;
}): ReactElement {
  const filter = useLoadCompletionFilter('canvas');
  const config = useMemo(() => filter.wrapConfig(CONFIG), [filter]);
  props.filter.current = { filter, config };
  return (
    <Puck
      config={config}
      data={props.data}
      onChange={(data) => (filter.isLoadCompletion() ? props.onLoad(data) : props.onChange(data))}
      onAction={filter.noteAction}
      iframe={{ enabled: false }}
      overrides={{ headerActions: () => <Probe into={props.puck} /> }}
    />
  );
}

async function open(options: { waitForLoad?: boolean } = {}) {
  const onChange = vi.fn<(data: Data) => void>();
  const onLoad = vi.fn<(data: Data) => void>();
  const puck: MutableRefObject<UsePuck | null> = { current: null };
  const filter: MutableRefObject<{ filter: LoadCompletionFilter; config: Config } | null> = { current: null };
  render(<Harness onChange={onChange} onLoad={onLoad} puck={puck} filter={filter} data={stored()} />);
  await waitFor(() => expect(puck.current).not.toBeNull());
  if (options.waitForLoad !== false) await waitFor(() => expect(onLoad).toHaveBeenCalled());
  const data = (): Data => puck.current!.appState.data;
  return { onChange, onLoad, puck, filter, data };
}

const lastReport = (onChange: ReturnType<typeof vi.fn>): Data | undefined => onChange.mock.calls.at(-1)?.[0] as Data | undefined;

afterEach(() => {
  cleanup();
  holdLogo = false;
  releaseLogo = null;
});

describe('the canvas completing its load is told from an edit (#3034)', () => {
  it('hands the completion to the load handler, and reports no edit', async () => {
    const { onChange, onLoad, data } = await open();
    expect(onChange).not.toHaveBeenCalled();
    expect(onLoad.mock.calls.at(-1)?.[0].content[0]?.props).toMatchObject({ src: '{{var branding.logoUrl}}' });
    expect(data().content[0]?.props).toMatchObject({ src: '{{var branding.logoUrl}}' });
  });

  it('reports undo as the first action (it takes the completion back), and redo after it', async () => {
    const { onChange, puck, data } = await open();
    // Puck records history a moment after the change.
    await waitFor(() => expect(puck.current!.history.hasPast).toBe(true));
    act(() => puck.current!.history.back());
    expect(data().content[0]?.props).not.toHaveProperty('src');
    expect(lastReport(onChange)).toEqual(data());
    act(() => puck.current!.history.forward());
    expect(data().content[0]?.props).toMatchObject({ src: '{{var branding.logoUrl}}' });
    expect(lastReport(onChange)).toEqual(data());
  });

  it('reports undo and redo of a first edit', async () => {
    const { onChange, puck, data } = await open();
    act(() => puck.current!.dispatch({ type: 'remove', index: 2, zone: ZONE, recordHistory: true }));
    // Puck records history a moment after the change.
    await waitFor(() => expect(puck.current!.history.hasPast).toBe(true));
    act(() => puck.current!.history.back());
    expect(data().content).toHaveLength(3);
    expect(lastReport(onChange)).toEqual(data());
    act(() => puck.current!.history.forward());
    expect(data().content).toHaveLength(2);
    expect(lastReport(onChange)).toEqual(data());
  });

  it('reports a block dragged in from the drawer', async () => {
    const { onChange, puck, data } = await open();
    act(() =>
      puck.current!.dispatch({ type: 'insert', componentType: 'Text', destinationIndex: 0, destinationZone: ZONE, id: 'new-1', recordHistory: true }),
    );
    expect(data().content).toHaveLength(4);
    expect(lastReport(onChange)).toEqual(data());
  });

  it('reports a block moved and a block reordered in the outline', async () => {
    const { onChange, puck, data } = await open();
    act(() => puck.current!.dispatch({ type: 'reorder', sourceIndex: 1, destinationIndex: 2, destinationZone: ZONE }));
    expect(data().content.map((n) => n.props.id)).toEqual([L1, T2, T1]);
    expect(lastReport(onChange)).toEqual(data());
    act(() =>
      puck.current!.dispatch({ type: 'move', sourceIndex: 0, sourceZone: ZONE, destinationIndex: 2, destinationZone: ZONE }),
    );
    expect(lastReport(onChange)).toEqual(data());
  });

  it('reports a block removed in the outline', async () => {
    const { onChange, puck, data } = await open();
    act(() => puck.current!.dispatch({ type: 'remove', index: 2, zone: ZONE }));
    expect(data().content).toHaveLength(2);
    expect(lastReport(onChange)).toEqual(data());
  });

  it("reports a change of the page's own fields", async () => {
    const { onChange, puck, data } = await open();
    act(() => puck.current!.dispatch({ type: 'replaceRoot', root: { props: { title: 'Changed' } }, recordHistory: true }));
    expect(lastReport(onChange)?.root.props).toMatchObject({ title: 'Changed' });
    expect(lastReport(onChange)).toEqual(data());
  });

  it('reports a text edited on the canvas with nothing selected, in a block with no resolver', async () => {
    const { onChange, puck, data } = await open();
    expect(puck.current!.appState.ui.itemSelector ?? null).toBeNull();
    act(() =>
      puck.current!.dispatch({ type: 'replace', data: { type: 'Text', props: { id: T1, text: 'typed' } }, destinationIndex: 1, destinationZone: ZONE }),
    );
    expect(lastReport(onChange)?.content[1]?.props).toMatchObject({ text: 'typed' });
    expect(lastReport(onChange)).toEqual(data());
  });

  it('reports a text edited on the canvas with nothing selected, in a block whose resolver runs for it', async () => {
    const { onChange, puck, filter } = await open();
    const edited = { type: 'Logo', props: { id: L1, src: 'https://cdn.example/typed.png' } };
    await act(async () => {
      const resolve = filter.current!.config.components['Logo']!.resolveData!;
      const { props } = await resolve(edited as never, { trigger: 'replace' } as never);
      puck.current!.dispatch({ type: 'replace', data: { ...edited, props: { ...edited.props, ...props } }, destinationIndex: 0, destinationZone: ZONE });
    });
    expect(lastReport(onChange)?.content[0]?.props).toMatchObject({ src: 'https://cdn.example/typed.png' });
  });

  it('a completion that lands after the first edit counts as a change, never the other way round', async () => {
    holdLogo = true;
    const { onChange, onLoad, puck, data } = await open({ waitForLoad: false });
    await waitFor(() => expect(releaseLogo).not.toBeNull());
    act(() => puck.current!.dispatch({ type: 'remove', index: 2, zone: ZONE }));
    expect(lastReport(onChange)).toEqual(data());
    await act(async () => {
      releaseLogo!();
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(onLoad).not.toHaveBeenCalled();
    expect(lastReport(onChange)?.content[0]?.props).toMatchObject({ src: '{{var branding.logoUrl}}' });
    expect(lastReport(onChange)?.content).toHaveLength(2);
  });
});

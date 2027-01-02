import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import { Puck, Render, migrate, useGetPuck, type Config, type Data, type PuckAction } from '@puckeditor/core';
import { beforeEach, expect, it, vi } from 'vitest';
import { defaultPageBuilderConfig } from '@endora-commerce/cms-components';
import { INLINE_RICH_TEXT_FIELD_TRANSFORMS } from '@endora-commerce/cms-components/editor/inline-rich-text-canvas';
import { defaultEmailBuilderConfig } from '@endora-commerce/email-components';
import { PUCK_LEGACY_DND, withPuckLegacySideBar } from '@endora-commerce/page-builder-core/editor';
import { NESTED_PAGES } from './nested-pages';

/**
 * Compares what two versions of Puck make of the same stored documents (issue #2327). Not part of any
 * suite; run it from the repository root before and after a change of `@puckeditor/core`:
 *
 *   pnpm --filter admin run puck:record     on the version in use
 *   pnpm --filter admin run puck:compare    after installing the other version and building the packages
 *
 * The documents are the nested pages beside this file and every block of the page builder and of the
 * e-mail builder with its default settings. `PUCK_DOCUMENTS=<file>` adds stored ones, as a JSON list of
 * `{ "kind": "cms" | "email", "name": "...", "data": <one language's tree> }`. `PUCK_RECORD=<file>`
 * says where the record is kept; without it, in the system's temporary directory.
 *
 * For each document: the data after `<Puck>` has loaded it, the data after each top-level block was
 * selected, the actions Puck dispatched by itself, the result of `migrate`, and the HTML of `<Render>`.
 * jsdom does not lay out, so dragging and typing on the canvas still have to be tried in a browser.
 */

type Kind = 'cms' | 'email';
interface StoredDocument {
  kind: Kind;
  name: string;
  data: Data;
}
interface Outcome {
  loaded: unknown;
  selected: unknown;
  actions: string[];
  migrated: unknown;
  html: string;
}
interface VersionRecord {
  version: string;
  documents: Record<string, Outcome>;
}

const CONFIGS: Record<Kind, Config> = {
  cms: defaultPageBuilderConfig as Config,
  email: defaultEmailBuilderConfig as Config,
};
const RECORD_FILE = process.env.PUCK_RECORD ?? join(tmpdir(), 'endora-puck-record.json');
const comparing = process.env.PUCK_MODE === 'compare';

const puckVersion = (): string => {
  const entry = createRequire(import.meta.url).resolve('@puckeditor/core');
  const manifest = JSON.parse(readFileSync(join(dirname(entry), '..', 'package.json'), 'utf8')) as { version: string };
  return manifest.version;
};

function documents(): StoredDocument[] {
  const nested = Object.entries(NESTED_PAGES).map(([name, data]): StoredDocument => ({ kind: 'cms', name: `page ${name}`, data }));
  const defaults = (Object.keys(CONFIGS) as Kind[]).flatMap((kind) =>
    Object.entries(CONFIGS[kind].components).map(
      ([type, component]): StoredDocument => ({
        kind,
        name: `block ${type}`,
        data: {
          root: { props: {} },
          zones: {},
          content: [{ type, props: { ...(structuredClone(component.defaultProps ?? {}) as object), id: 'block-1' } }],
        },
      }),
    ),
  );
  const file = process.env.PUCK_DOCUMENTS;
  const stored = file ? (JSON.parse(readFileSync(file, 'utf8')) as StoredDocument[]) : [];
  return [...nested, ...defaults, ...stored];
}

const settle = (ms: number): Promise<void> => act(async () => new Promise<void>((done) => setTimeout(done, ms)));
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

async function outcomeOf({ kind, data }: StoredDocument): Promise<Outcome> {
  count = 0;
  const config = CONFIGS[kind];
  const actions: string[] = [];
  let puck: ReturnType<typeof useGetPuck> | undefined;
  const Grab = ({ children }: { children: React.ReactNode }): React.ReactElement => {
    puck = useGetPuck();
    return <>{children}</>;
  };
  render(
    <Puck
      config={config}
      data={structuredClone(data)}
      iframe={{ enabled: false }}
      dnd={PUCK_LEGACY_DND}
      plugins={withPuckLegacySideBar([], 'Blocks')}
      {...(kind === 'cms' ? { fieldTransforms: INLINE_RICH_TEXT_FIELD_TRANSFORMS } : {})}
      overrides={{ headerActions: Grab }}
      onAction={(action: PuckAction): void => {
        if (!['setUi', 'registerZone', 'unregisterZone'].includes(action.type)) actions.push(action.type);
      }}
    />,
  );
  await settle(60);
  if (!puck) throw new Error('Puck did not mount');
  const getPuck = puck;
  const loaded = plain(getPuck().appState.data);
  for (let index = 0; index < data.content.length; index += 1) {
    act(() => getPuck().dispatch({ type: 'setUi', ui: { itemSelector: { index } } }));
    await settle(20);
  }
  const selected = plain(getPuck().appState.data);
  cleanup();
  const { container } = render(<Render config={config} data={structuredClone(data)} />);
  const html = container.innerHTML;
  cleanup();
  return { loaded, selected, actions, migrated: plain(migrate(structuredClone(data), config)), html };
}

const record: VersionRecord = { version: puckVersion(), documents: {} };

// A block may give a new child an id; each document gets the same ids in both runs.
let count = 0;
beforeEach(() => {
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-${String((count += 1)).padStart(12, '0')}`);
});

if (comparing) {
  if (!existsSync(RECORD_FILE)) throw new Error(`no record at ${RECORD_FILE}: run puck:record on the other version first`);
  const before = JSON.parse(readFileSync(RECORD_FILE, 'utf8')) as VersionRecord;
  it(`compares two versions: ${before.version} and ${record.version}`, () => {
    expect(record.version).not.toBe(before.version);
    expect(documents().map(({ kind, name }) => `${kind} ${name}`)).toEqual(Object.keys(before.documents));
  });
  it.each(documents())('$kind $name', async (document) => {
    expect(await outcomeOf(document)).toEqual(before.documents[`${document.kind} ${document.name}`]);
  });
} else {
  it(`records ${record.version} in ${RECORD_FILE}`, async () => {
    for (const document of documents()) record.documents[`${document.kind} ${document.name}`] = await outcomeOf(document);
    writeFileSync(RECORD_FILE, JSON.stringify(record));
  });
}

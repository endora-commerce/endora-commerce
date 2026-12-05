import { describe, expect, it } from 'vitest';
import { columnsOfComposedModules } from './composed-column-extensions.js';

type Columns = { readonly module: string; readonly host: string; readonly readPermission?: string };

const core: Columns = { module: 'organizations_extra', host: 'organizations', readPermission: 'organizations_extra:read' };
const overlay: Columns = { module: 'overlay_notes_fixture', host: 'organizations', readPermission: 'overlay_notes_fixture:read' };

describe('columnsOfComposedModules', () => {
  it('keeps only the declarations of modules this composition composes', () => {
    // The ORM is configured once per process, from the process's DEPLOYMENT, while
    // one composition in that process may compose bare core (overlay T-D). A column
    // of a module the composition did not compose is not this composition's to judge.
    const read = columnsOfComposedModules(() => [core, overlay], ['organizations_extra']);
    expect(read()).toEqual([core]);
  });

  it('keeps every declaration when every declaring module is composed', () => {
    const read = columnsOfComposedModules(() => [core, overlay], ['organizations_extra', 'overlay_notes_fixture']);
    expect(read()).toEqual([core, overlay]);
  });

  it('reads the declarations when asked, not when built, and lets the reader refuse', () => {
    let calls = 0;
    const read = columnsOfComposedModules(() => {
      calls += 1;
      throw new Error('read before any ORM configuration recorded them');
    }, ['organizations_extra']);
    expect(calls).toBe(0);
    expect(() => read()).toThrow(/before any ORM configuration/);
  });
});

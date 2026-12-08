import { describe, expectTypeOf, it } from 'vitest';
import type { ProjectReadPort, ProjectRecordKind } from './projects.js';

/**
 * `specs/203-quote-led-crm/` T008, contracts/events-and-ports.md §9 — `projectReadPort` gains
 * `findLinkByRecord`, the link holding a record, so a module that linked one (CRM following a
 * quote's Project, research R-08) can unlink it. Additive; no method is optional
 * (`check:port-shape`).
 */
describe('ProjectReadPort.findLinkByRecord (203 R-08)', () => {
  it('takes a record kind and id and answers the Project and the link, or null', () => {
    expectTypeOf<ProjectReadPort['findLinkByRecord']>().toEqualTypeOf<
      (kind: ProjectRecordKind, id: string) => Promise<{ projectId: string; linkId: string } | null>
    >();
  });
});

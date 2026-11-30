import { createContext, useCallback, useContext } from 'react';
import type { ProjectDetail, UpdateProjectBody } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { projectsApi } from '../api.js';
import { errorMessage } from './labels.js';

/**
 * The slot values the Project page reads (`specs/193-admin-form-extensions/`
 * D-300.1, `field-slots.md` §4), shared by the page and its *Overview* tab:
 *
 * - `modules` — the modules whose slot fields the declared form `project.edit`
 *   renders, comma-separated; every read, every save and its `409` re-read ask
 *   for their values, so the screen takes fresh slot values from the answer.
 *   `''` — no slot — leaves every request as it was;
 * - `failed` — the read that carries them failed (T136): the slots say so and
 *   offer no Edit;
 * - `onModules` — the form tells the page which modules it renders, once it
 *   knows them, and the page reads the Project again with them.
 *
 * With no page around the tab, nothing is read with slot values.
 */
export interface ProjectExtensionReads {
  readonly modules: string;
  readonly failed: boolean;
  readonly onModules: (modules: string) => void;
}

export const ProjectExtensionsContext = createContext<ProjectExtensionReads>({
  modules: '',
  failed: false,
  onModules: () => undefined,
});

/** The edit a `PATCH` sends besides the `version`, which the hook adds. */
export type ProjectEdit = Omit<UpdateProjectBody, 'version'>;

function isProjectChanged(failure: unknown): boolean {
  return failure instanceof ApiError && failure.status === 409 && failure.envelope.error.code === 'PROJECT_CHANGED';
}

/**
 * One fact of the Project saved where it is shown: one `PATCH` naming that
 * fact — or, for a slot field, its one value as `extensions` — and the
 * `version` on screen, with `?extensions=` for the rendered modules, whose
 * answer is put on screen.
 *
 * **Somebody else saved first** (409 `PROJECT_CHANGED`): the Project is read
 * again, with the rendered modules' values, and put on screen, and the save is
 * refused with the sentence that says so. The draft stays in the field, so a
 * second *Save* is a deliberate choice made against the newer version — never
 * a silent overwrite of it, and never a page reload to get past the conflict
 * (`specs/193-admin-form-extensions/` R-31.4). Should that read fail too, the
 * server's own sentence stands: nothing newer is on screen.
 *
 * Any other refusal is the server's own sentence — or, with `keepRefusal`,
 * the refusal itself, for a caller that maps its `details[]` onto a field (an
 * inline slot field, D-300.59).
 */
export function useProjectUpdate(
  project: ProjectDetail,
  onChange: (next: ProjectDetail) => void,
  options: { readonly keepRefusal?: boolean } = {},
): (body: ProjectEdit, fallback: string) => Promise<void> {
  const t = useTranslation('projects');
  const { modules } = useContext(ProjectExtensionsContext);
  const { id, version } = project;
  const keepRefusal = options.keepRefusal === true;
  return useCallback(
    async (body: ProjectEdit, fallback: string): Promise<void> => {
      let next: ProjectDetail;
      try {
        next = await projectsApi.updateProject(id, { ...body, version }, modules);
      } catch (failure) {
        if (isProjectChanged(failure)) {
          let reread: ProjectDetail;
          try {
            reread = await projectsApi.getProject(id, modules);
          } catch {
            throw new Error(errorMessage(failure, fallback));
          }
          onChange(reread);
          throw new Error(t('inlineEdit.conflict'));
        }
        if (keepRefusal && failure instanceof ApiError) throw failure;
        throw new Error(errorMessage(failure, fallback));
      }
      onChange(next);
    },
    [id, version, modules, onChange, t, keepRefusal],
  );
}

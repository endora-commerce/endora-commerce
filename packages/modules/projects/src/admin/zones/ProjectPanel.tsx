import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { ProjectPanelRecordKind, ProjectSummary } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { EditorSection } from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { projectsApi } from '../api.js';
import { StageDot } from '../components/StageDot.js';
import { StateBadge } from '../components/StateBadge.js';
import { calendarDateLabel } from '../lib/labels.js';

/**
 * The Project a record is in, on that record's own screen
 * (`specs/163-projects-and-tasks/`, User Story 6; `contracts/admin-surfaces.md`
 * §3; spec FR-022): the Project's number — a link to it — its title, and its
 * current Stage with the Stage's deadline.
 *
 * The zone renderer has already decided that `projects` is present and that
 * the reader holds `projects:read` before this chunk is fetched; the record's
 * screen belongs to another module and hands over an id and nothing else.
 *
 * **Nothing at all** while the answer is awaited and when there is none — the
 * record is in no Project, or in one the reader may not see (`null`, US5 sc.5),
 * or the reader may not read records of its kind (403): the screen is then the
 * one without the panel. Only a failure of another kind is said, in the
 * panel's own card.
 */
export interface ProjectPanelProps {
  kind: ProjectPanelRecordKind;
  recordId: string;
  /**
   * `specs/219-quote-base-document/` (research R-10) — a quote's base quote, of the same kind. When
   * the record is in no Project and the base is in one the reader may see, the panel names that
   * Project and says the link was not copied; otherwise it stays silent, as for no Project.
   */
  baseRecordId?: string;
}

type State =
  | { phase: 'loading' }
  | { phase: 'none' }
  | { phase: 'failed' }
  | { phase: 'ready'; project: ProjectSummary }
  | { phase: 'baseOnly'; project: ProjectSummary };

/** The refusals that mean "no Project to show", not "something went wrong". */
const NO_PROJECT = new Set([403, 503]);

/** The Project of a record, `null` when there is none to show to this reader. */
async function shownProject(kind: ProjectPanelRecordKind, recordId: string): Promise<ProjectSummary | null> {
  try {
    return await projectsApi.projectOfRecord(kind, recordId);
  } catch (failure) {
    if (failure instanceof ApiError && NO_PROJECT.has(failure.status)) return null;
    throw failure;
  }
}

export function ProjectPanel({ kind, recordId, baseRecordId }: ProjectPanelProps): ReactNode {
  const t = useTranslation('projects');
  const { language } = useAppLanguage();
  const [state, setState] = useState<State>({ phase: 'loading' });

  useEffect(() => {
    let alive = true;
    setState({ phase: 'loading' });
    const read = async (): Promise<State> => {
      const project = await shownProject(kind, recordId);
      if (project !== null) return { phase: 'ready', project };
      if (baseRecordId === undefined) return { phase: 'none' };
      // The base's Project, read as the reader; whatever fails there stays silent.
      const base = await shownProject(kind, baseRecordId).catch(() => null);
      return base === null ? { phase: 'none' } : { phase: 'baseOnly', project: base };
    };
    void read()
      .catch((): State => ({ phase: 'failed' }))
      .then((next) => {
        if (alive) setState(next);
      });
    return (): void => {
      alive = false;
    };
  }, [kind, recordId, baseRecordId]);

  if (state.phase === 'loading' || state.phase === 'none') return null;

  if (state.phase === 'baseOnly') {
    return (
      <EditorSection title={t('panel.title')} className="mt-4" contentClassName="space-y-2 text-sm">
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <Link to={`/projects/${state.project.id}`} className="font-medium text-primary underline-offset-4 hover:underline">
            {state.project.number}
          </Link>
          <span className="min-w-0 [overflow-wrap:anywhere]">{state.project.title}</span>
        </p>
        <p className="text-muted-foreground">{t('panel.baseNotLinked')}</p>
      </EditorSection>
    );
  }

  return (
    <EditorSection
      title={t('panel.title')}
      className="mt-4"
      contentClassName="space-y-3 text-sm"
    >
      {state.phase === 'failed' ? (
        <p role="alert" className="text-destructive">
          {t('panel.error')}
        </p>
      ) : (
        <>
          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <Link
              to={`/projects/${state.project.id}`}
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              {state.project.number}
            </Link>
            <span className="min-w-0 [overflow-wrap:anywhere]">{state.project.title}</span>
            <StateBadge state={state.project.state} />
          </p>
          <dl>
            <dt className="text-muted-foreground">{t('panel.stage')}</dt>
            <dd className="flex flex-wrap items-center gap-x-2">
              {state.project.currentStage ? (
                <>
                  <StageDot color={state.project.currentStage.color} />
                  <span>{state.project.currentStage.name}</span>
                  {state.project.currentStage.deadlineOn ? (
                    <span
                      className={
                        state.project.currentStage.overdue ? 'font-medium text-destructive' : 'text-muted-foreground'
                      }
                    >
                      {t('panel.deadline', { date: calendarDateLabel(state.project.currentStage.deadlineOn, language) })}
                      {state.project.currentStage.overdue ? ` · ${t('list.overdue')}` : null}
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="text-muted-foreground">{t('panel.closed')}</span>
              )}
            </dd>
          </dl>
        </>
      )}
    </EditorSection>
  );
}

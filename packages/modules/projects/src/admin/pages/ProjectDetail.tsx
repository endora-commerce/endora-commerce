import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { GitMerge, Trash2 } from 'lucide-react';
import type { ProjectDetail as ProjectDetailData } from '@endora-commerce/contracts';
import { cn, useSurfaceVisibility } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  PageHeader,
  RecordTabs,
} from '@endora-commerce/admin-kit/ui';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { AdminZone, useAdminZone } from '@endora-commerce/admin-kit/zones';
import { projectsApi } from '../api.js';
import { DeleteProjectDialog } from '../components/DeleteProjectDialog.js';
import { StageBar } from '../components/StageBar.js';
import { StateBadge } from '../components/StateBadge.js';
import { MergedBanner } from '../merge/MergedBanner.js';
import { ProjectMergeFlow } from '../merge/ProjectMergeFlow.js';
import { MergedFromSection, ProjectMergeNotices, useProjectMerges } from '../merge/ProjectMergesSection.js';
import { errorMessage, valueLabel } from '../lib/labels.js';
import { ProjectExtensionsContext } from '../lib/use-project-update.js';
import { offeredTabs, searchForTab, tabFromSearch } from './project-detail/tabs.js';

const LIST_PATH = '/projects';

/** A quiet "·" between two parts of the header's meta line. */
function MetaSeparator(): ReactNode {
  return (
    <span aria-hidden="true" className="px-1.5">
      ·
    </span>
  );
}

/**
 * One Project (`specs/163-projects-and-tasks/`, User Story 1;
 * `contracts/admin-surfaces.md` §2).
 *
 * Top to bottom: **the header** — number, title, state, value and
 * Organizations (or "Internal project"); **the Stage bar** — where the Project
 * is and what it may do next; **the tabs**, declared as data in
 * `project-detail/tabs.ts`.
 *
 * **The selected tab is in the address** (`?tab=<id>`), so it survives a reload
 * and can be linked to; the default tab is the bare address. A tab another
 * module's presence decides — *Tasks* — is offered only while that module is
 * present and readable; its address otherwise opens the default tab.
 *
 * **Other modules add to the screen through two zones** (issue #1905), and
 * this file names none of them: `project.detail.sidebar`, a card beside the
 * tabs drawn only while something fills it, and `project.detail.after`, the
 * stack of cards the screen ends with. With nothing contributed — the
 * contributor switched off, or a reader without its permission — the screen is
 * exactly the one without them.
 *
 * **Deleting the Project** is offered to a writer, behind a confirmation; a
 * refusal (409 `PROJECT_HAS_LINKS`) is shown in the dialog, in the server's
 * words, and a deleted Project leaves its screen for the list.
 *
 * A Project the operator may not see answers exactly as one that does not
 * exist (404 `PROJECT_NOT_FOUND`), and the screen says what the server said.
 */
export function ProjectDetail(): ReactNode {
  const { id = '' } = useParams<{ id: string }>();
  const t = useTranslation('projects');
  const tCore = useTranslation('core');
  const [project, setProject] = useState<ProjectDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [deleting, setDeleting] = useState(false);
  const [merging, setMerging] = useState(false);
  const navigate = useNavigate();
  const isVisible = useSurfaceVisibility();
  const sequence = useRef(0);
  // Issue #1905 — the sidebar column is drawn only while something fills it: with every
  // contributor off, or refused, the screen is the single column it was.
  const sidebarShown = useAdminZone('project.detail.sidebar', { projectId: id }).length > 0;

  const tabs = offeredTabs(isVisible);
  // `specs/192-organization-merge/` US6, FR-080 — *Merge a duplicate into this
  // project* and the merges this Project takes part in, under the merge's code.
  const canMerge = isVisible({ module: 'projects', requiredPermission: 'projects:merge' });
  const archived = project?.mergedIntoProjectId != null;
  const merges = useProjectMerges(id, canMerge && project !== null && !archived, project?.version ?? 0);
  const activeTab = tabFromSearch(searchParams, tabs);

  const selectTab = useCallback(
    (tabId: string): void => {
      // The tab is a view of the same page: it replaces the entry instead of adding one.
      setSearchParams((previous) => searchForTab(previous, tabId), { replace: true });
    },
    [setSearchParams],
  );

  /**
   * `specs/193-admin-form-extensions/` D-300.1, T143 — the slot fields' values
   * come with the Project, from exactly the modules whose slots the declared
   * form `project.edit` renders (`?extensions=`); with none, the read is the
   * one it always was. Set by the form once it knows them.
   */
  const extensionModules = useRef('');
  /** The same modules, for every save's `?extensions=` (`ProjectExtensionsContext`). */
  const [renderedModules, setRenderedModules] = useState('');
  /**
   * The read that carries the slot values failed: the slots say so, offer no
   * Edit, and the banner offers to read again — never an empty value an Edit
   * could overwrite a stored one with (T136).
   */
  const [extensionsFailed, setExtensionsFailed] = useState(false);

  const reload = useCallback(async (): Promise<void> => {
    const current = ++sequence.current;
    const withExtensions = extensionModules.current !== '';
    setError(null);
    try {
      const loaded = await projectsApi.getProject(id, extensionModules.current);
      if (current === sequence.current) {
        setProject(loaded);
        if (withExtensions) setExtensionsFailed(false);
      }
    } catch (failure) {
      if (current === sequence.current) {
        setError(errorMessage(failure, t('detail.error')));
        if (withExtensions) setExtensionsFailed(true);
      }
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [id, t]);

  /**
   * An answer of a write takes its slot values with it: the Project's `PATCH`
   * answers the rendered modules' `extensions` (`field-slots.md` §4). An answer
   * that carries none — a Stage move, a Member, a custom field, which write no
   * slot field — leaves the values on screen until the next read.
   */
  const accept = useCallback((next: ProjectDetailData): void => {
    setProject((previous) =>
      next.extensions === undefined && previous?.extensions !== undefined && previous.id === next.id
        ? { ...next, extensions: previous.extensions }
        : next,
    );
  }, []);

  /** A slot module that became present (or left) after the read: read again with the modules the form renders now. */
  const onExtensionModules = useCallback(
    (modules: string): void => {
      if (extensionModules.current === modules) return;
      extensionModules.current = modules;
      setRenderedModules(modules);
      void reload();
    },
    [reload],
  );
  const extensionReads = useMemo(
    () => ({ modules: renderedModules, failed: extensionsFailed, onModules: onExtensionModules }),
    [renderedModules, extensionsFailed, onExtensionModules],
  );

  useEffect(() => {
    setProject(null);
    setLoading(true);
    void reload();
  }, [reload]);

  const back = { label: t('detail.back'), to: LIST_PATH };

  if (project === null) {
    return (
      <>
        <PageHeader title={t('list.title')} back={back} />
        {loading ? (
          <>
            <p role="status" className="text-sm text-muted-foreground">
              {t('detail.loading')}
            </p>
            <div aria-hidden="true" className="mt-4 space-y-6">
              <div className="h-28 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" />
              <div className="h-72 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" />
            </div>
          </>
        ) : (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{error ?? t('detail.error')}</span>
              <span className="flex gap-2">
                <Button className="min-h-11 sm:min-h-8" variant="outline" size="sm" onClick={(): void => void reload()}>
                  {tCore('common.action.retry')}
                </Button>
                <Button className="min-h-11 sm:min-h-8" asChild variant="ghost" size="sm">
                  <Link to={LIST_PATH}>{t('detail.back')}</Link>
                </Button>
              </span>
            </AlertDescription>
          </Alert>
        )}
      </>
    );
  }

  const tab = tabs.find((candidate) => candidate.id === activeTab) ?? tabs[0];
  const label = `${project.number} ${project.title}`;
  const TabComponent = tab?.component;

  return (
    // `specs/193-admin-form-extensions/` T143 — the Overview's facts are the
    // declared form `project.edit`; its slot values are read and saved here.
    <ProjectExtensionsContext.Provider value={extensionReads}>
      <PageHeader
        className="[&>div:first-child]:min-w-0 [&_h1]:flex-wrap"
        title={
          <span className="flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
            <span>{project.title}</span>
            <StateBadge state={project.state} />
            {archived ? <Badge variant="outline">{t('merge.banner.archivedBadge')}</Badge> : null}
          </span>
        }
        description={
          <>
            <span>{project.number}</span>
            <MetaSeparator />
            <span className="[overflow-wrap:anywhere]">
              {project.organizations.length === 0
                ? t('detail.internal')
                : project.organizations.map((organization) => organization.name).join(', ')}
            </span>
            <MetaSeparator />
            <span className="tabular-nums">{project.value ? valueLabel(project.value) : t('detail.noValue')}</span>
          </>
        }
        back={back}
        actions={
          project.permissions.canWrite || (canMerge && !archived) ? (
            <span className="flex flex-wrap gap-2">
              {/* `specs/192-organization-merge/` FR-080 — rare and irreversible: an outline action, away from no Save. */}
              {canMerge && !archived && project.permissions.canWrite ? (
                <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" onClick={(): void => setMerging(true)}>
                  <GitMerge aria-hidden="true" />
                  {t('merge.action.open')}
                </Button>
              ) : null}
              {project.permissions.canWrite ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 text-destructive hover:text-destructive sm:min-h-9"
                  onClick={(): void => setDeleting(true)}
                >
                  <Trash2 aria-hidden="true" />
                  {t('detail.delete')}
                </Button>
              ) : null}
            </span>
          ) : undefined
        }
      />

      {/* FR-051, FR-052 — an archived (merged) Project is read-only and leads to its survivor. */}
      {archived ? (
        <MergedBanner survivorId={project.mergedIntoProjectId!} mergeId={project.mergeId ?? null} mergedAt={project.mergedAt ?? null} />
      ) : (
        <ProjectMergeNotices merges={merges} projectId={project.id} />
      )}

      {merging ? (
        <ModalDialog
          title={t('merge.flow.title')}
          onClose={(): void => setMerging(false)}
          widthClassName="max-w-3xl"
          dismissOnScrim={false}
        >
          <ProjectMergeFlow
            survivorId={project.id}
            survivorName={label}
            onCancel={(): void => setMerging(false)}
            onStarted={(merge): void => {
              setMerging(false);
              void navigate(`/projects/merges/${merge.id}`);
            }}
          />
        </ModalDialog>
      ) : null}

      {deleting ? (
        <DeleteProjectDialog
          project={project}
          onClose={(): void => setDeleting(false)}
          onDeleted={(): void => void navigate(LIST_PATH)}
        />
      ) : null}

      {/* A later read that failed leaves the last good one on screen. */}
      {error ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{error}</span>
            <Button className="min-h-11 sm:min-h-8" variant="outline" size="sm" onClick={(): void => void reload()}>
              {tCore('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-6">
        <Card className="min-w-0">
          <CardContent>
            <StageBar key={project.id} project={project} onChange={accept} reload={reload} />
          </CardContent>
        </Card>

        {!archived ? <MergedFromSection merges={merges} projectId={project.id} /> : null}

        <DetailSidebarLayout
          sidebar={
            sidebarShown ? (
              // What other modules say about the Project, as sections of one card at a
              // sidebar's width; never a card in a card.
              <aside aria-label={t('detail.sidebar.label')} className="min-w-0 lg:col-start-2 lg:row-start-1">
                <Card>
                  <CardContent className="space-y-(--section-gap)">
                    <AdminZone name="project.detail.sidebar" props={{ projectId: project.id }} chrome="section" />
                  </CardContent>
                </Card>
              </aside>
            ) : null
          }
        >
          <RecordTabs
            className={cn('min-w-0 overflow-hidden', sidebarShown && 'lg:col-start-1')}
            // A count is read from the Project the page holds; zero draws nothing,
            // and a counted tab says what it counts ("Messages, unread: 2").
            items={tabs.map((candidate) => {
              const label = t(candidate.labelKey);
              const count = candidate.count?.(project) ?? 0;
              return {
                value: candidate.id,
                label,
                count,
                ...(candidate.countLabelKey ? { countLabel: t(candidate.countLabelKey, { label, count }) } : {}),
              };
            })}
            value={tab?.id ?? ''}
            onValueChange={selectTab}
            idBase="project"
            aria-label={t('tabs.label')}
          >
            <Suspense
              fallback={
                <p role="status" className="text-sm text-muted-foreground">
                  {tCore('common.state.loading')}
                </p>
              }
            >
              {TabComponent ? (
                <TabComponent key={project.id} project={project} onChange={accept} reload={reload} />
              ) : null}
            </Suspense>
          </RecordTabs>
        </DetailSidebarLayout>

        {/* Panels other modules add to this screen. The host knows none of them; with
            nobody contributing this renders nothing at all. Each is a card of its own. */}
        <AdminZone name="project.detail.after" props={{ projectId: project.id }} chrome="card" />
      </div>
    </ProjectExtensionsContext.Provider>
  );
}

/**
 * The tabs alone, or the tabs and a sidebar beside them (issue #1905) — the
 * grid of the order and quote request screens. With no sidebar it adds no
 * element, so the screen is the single column it was. In DOM order the sidebar
 * follows the tabs, so the main content comes first on a narrow screen.
 */
function DetailSidebarLayout({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }): ReactNode {
  if (sidebar === null) return children;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      {children}
      {sidebar}
    </div>
  );
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default ProjectDetail;

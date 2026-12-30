import { useContext, useEffect, type ReactNode } from 'react';
import {
  PROJECT_DESCRIPTION_MAX,
  PROJECT_FIELD_SET,
  PROJECT_FORMS,
  type ProjectDetail,
  type ProjectMember,
} from '@endora-commerce/contracts';
import {
  DeclaredFormNotices,
  DeclaredFormProvider,
  DeclaredFormSection,
  InlineEdit,
  ReferenceField,
  ReferenceText,
  useDeclaredForm,
} from '@endora-commerce/admin-kit/components';
import { DateInput } from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import {
  VisibilityControl,
  VisibilityEffect,
  visibilityBody,
  type VisibilityValue,
} from '../../../components/VisibilityControl.js';
import { ProjectCustomFields } from '../../../components/ProjectCustomFields.js';
import { ProjectOrganizations } from '../../../components/ProjectOrganizations.js';
import { calendarDateLabel } from '../../../lib/labels.js';
import { useProjectReferences } from '../../../lib/references.js';
import { ProjectExtensionsContext, useProjectUpdate } from '../../../lib/use-project-update.js';
import type { ProjectTabProps } from '../tabs.js';

interface RoleGroup {
  key: string;
  title: string;
  members: ProjectMember[];
}

/**
 * Members grouped by the Project Roles they hold, in the order the Roles first
 * appear, then the Members holding none. A Member with two Roles is in both
 * groups — that is what "by Role" answers.
 */
function groupByRole(members: readonly ProjectMember[], archived: (name: string) => string, noRole: string): RoleGroup[] {
  const groups = new Map<string, RoleGroup>();
  const without: ProjectMember[] = [];
  for (const member of members) {
    if (member.roles.length === 0) without.push(member);
    for (const role of member.roles) {
      const group = groups.get(role.id) ?? {
        key: role.id,
        title: role.archived ? archived(role.name) : role.name,
        members: [],
      };
      group.members.push(member);
      groups.set(role.id, group);
    }
  }
  return [...groups.values(), ...(without.length > 0 ? [{ key: 'none', title: noRole, members: without }] : [])];
}

function valueOf(project: ProjectDetail): VisibilityValue {
  return { visibility: project.visibility, viewers: project.viewers.map((viewer) => ({ ...viewer })) };
}

function sameValue(a: VisibilityValue, b: VisibilityValue): boolean {
  const left = visibilityBody(a);
  const right = visibilityBody(b);
  return (
    left.visibility === right.visibility &&
    left.viewerIds.length === right.viewerIds.length &&
    left.viewerIds.every((id) => right.viewerIds.includes(id))
  );
}

/** What every editable fact of the Overview is drawn with. */
interface FactProps extends Pick<ProjectTabProps, 'project' | 'onChange'> {
  /** The operator may write the Project, and no override locks the fact. */
  readonly canEdit: boolean;
  /** An override's label, in place of the tab's own. */
  readonly label?: string | undefined;
  /** An override's help: behind a help tip beside the fact, describing its *Edit* button and its control. */
  readonly help?: string | undefined;
}

/**
 * Who sees the Project (User Story 5), as a fact edited in place: the choice,
 * what it means now and who is listed; a writer's pencil opens the three
 * choices with *Save* and *Cancel* (issue #1525, WORK-03).
 */
function VisibilityFact({ project, onChange, canEdit, label, help }: FactProps): ReactNode {
  const t = useTranslation('projects');
  const update = useProjectUpdate(project, onChange);
  return (
    <InlineEdit<VisibilityValue>
      label={label ?? t('visibility.section')}
      group
      canEdit={canEdit}
      {...(help === undefined ? {} : { help })}
      display={
        <div className="space-y-1">
          <p>{t(`visibility.option.${project.visibility}`)}</p>
          <VisibilityEffect visibility={project.visibility} />
          {project.viewers.length > 0 ? (
            <ul aria-label={t('visibility.listed.label')} className="space-y-0.5">
              {project.viewers.map((viewer) => (
                <li key={viewer.id} className="[overflow-wrap:anywhere]">
                  {viewer.name}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      }
      initial={(): VisibilityValue => valueOf(project)}
      unchanged={(draft): boolean => sameValue(draft, valueOf(project))}
      save={(draft): Promise<void> => update(visibilityBody(draft), t('visibility.error'))}
      editor={({ id, labelId, draft, setDraft, busy, describedBy }): ReactNode => (
        <VisibilityControl
          id={id}
          labelledBy={labelId}
          value={draft}
          disabled={busy}
          onChange={setDraft}
          {...(describedBy === undefined ? {} : { describedBy })}
        />
      )}
    />
  );
}

/**
 * The description (User Story 7, FR-026): drawn with its references as chips —
 * a person, an Order, a Quote Request, a Task, a Product — and, for a writer,
 * edited in place in the kit's reference field (`@` a person, `@@` a
 * document, `@@@` a Product; Ctrl/Cmd + Enter saves). A person newly
 * mentioned is told by the server.
 */
function DescriptionFact({ project, onChange, canEdit, label, help }: FactProps): ReactNode {
  const t = useTranslation('projects');
  const update = useProjectUpdate(project, onChange);
  const { kinds, lookups } = useProjectReferences({
    projectId: project.id,
    hasOrganizations: project.organizations.length > 0,
  });
  return (
    <InlineEdit<string>
      label={label ?? t('overview.description')}
      canEdit={canEdit}
      {...(help === undefined ? {} : { help })}
      display={
        project.description.trim() ? (
          <ReferenceText text={project.description} references={project.references} />
        ) : (
          <span className="text-muted-foreground">{t('overview.noDescription')}</span>
        )
      }
      initial={(): string => project.description}
      unchanged={(draft): boolean => draft === project.description}
      save={(draft): Promise<void> => update({ description: draft }, t('overview.descriptionError'))}
      editor={({ id, draft, setDraft, busy, errorId, describedBy, submit }): ReactNode => (
        <ReferenceField
          id={id}
          value={draft}
          onValueChange={setDraft}
          kinds={kinds}
          lookups={lookups}
          references={project.references}
          maxLength={PROJECT_DESCRIPTION_MAX}
          disabled={busy}
          rows={5}
          autoFocus
          {...(errorId ? { 'aria-invalid': true } : {})}
          {...(describedBy ? { 'aria-describedby': describedBy } : {})}
          onSubmitShortcut={submit}
        />
      )}
    />
  );
}

/** The start date, edited in place; a Project always has one, so it cannot be cleared. */
function StartDateFact({ project, onChange, canEdit, label, help }: FactProps): ReactNode {
  const t = useTranslation('projects');
  const { language } = useAppLanguage();
  const update = useProjectUpdate(project, onChange);
  return (
    <InlineEdit<string>
      label={label ?? t('overview.startOn')}
      canEdit={canEdit}
      {...(help === undefined ? {} : { help })}
      display={calendarDateLabel(project.startOn, language)}
      initial={(): string => project.startOn}
      validate={(draft): string | null => (draft === '' ? t('overview.startOnRequired') : null)}
      unchanged={(draft): boolean => draft === project.startOn}
      save={(draft): Promise<void> => update({ startOn: draft }, t('overview.startOnError'))}
      editor={({ id, draft, setDraft, busy, errorId, describedBy }): ReactNode => (
        <DateInput
          id={id}
          required
          value={draft}
          disabled={busy}
          aria-invalid={errorId !== undefined}
          aria-describedby={describedBy}
          onChange={(picked): void => setDraft(picked)}
        />
      )}
    />
  );
}

/**
 * The Overview's facts as the declared form `project.edit`
 * (`specs/193-admin-form-extensions/` T143; FR-016, FR-080, D-300.64,
 * D-300.67).
 *
 * The tab edits each fact **where it is shown, on its own** (issue #1525,
 * WORK-03): there is no form and no one Save. The declared form lays the
 * facts out with the effective overrides — a relabelled, explained, moved,
 * hidden or locked fact — and the slot fields of present modules at their
 * anchors, and each fact keeps its own `InlineEdit` and its own `PATCH`, as
 * before. With no override and no slot, every fact is the one it was.
 *
 * Each slot field is edited like a fact too (D-300.59, the kit's inline mode,
 * `field-slots.md` §3.1): its own *Save* sends its one value as the `PATCH`'s
 * `extensions` (`projects.project.update` with no field of the Project
 * changed, D-300.65) under the `version` on screen, and the answer, read with
 * the rendered modules (`?extensions=`), is put on screen. A refusal is the
 * slot's inline error; a conflict reads the Project again and keeps the draft.
 */
function OverviewFacts({ project, onChange }: Pick<ProjectTabProps, 'project' | 'onChange'>): ReactNode {
  const tCore = useTranslation('core');
  const { failed, onModules } = useContext(ProjectExtensionsContext);
  const canWrite = project.permissions.canWrite;
  // `useProjectUpdate`'s 409 handling — the Project read again, the conflict
  // sentence, the draft kept — with any other refusal kept whole, so the kit
  // says it at the slot field its `details[]` names.
  const update = useProjectUpdate(project, onChange, { keepRefusal: true });
  const stored = { description: project.description, startOn: project.startOn, visibility: project.visibility };
  const declared = useDeclaredForm({
    form: PROJECT_FORMS.edit,
    fieldSet: PROJECT_FIELD_SET,
    recordId: project.id,
    values: stored,
    initialValues: stored,
    // Each fact saves itself; nothing is staged in the form.
    onChange: () => undefined,
    extensions: project.extensions ?? null,
    ...(failed ? { extensionsFailed: true } : {}),
    readOnly: !canWrite,
    slotSave: {
      mode: 'inline',
      save: (moduleId, key, value) =>
        update({ extensions: { [moduleId]: { [key]: value } } }, tCore('common.inlineEdit.error')),
    },
    render: {
      description: {
        field: (p) => (
          <DescriptionFact
            project={project}
            onChange={onChange}
            canEdit={canWrite && !p.readOnly}
            label={p.labelOverride}
            help={p.helpOverride}
          />
        ),
      },
      startOn: {
        field: (p) => (
          <StartDateFact
            project={project}
            onChange={onChange}
            canEdit={canWrite && !p.readOnly}
            label={p.labelOverride}
            help={p.helpOverride}
          />
        ),
      },
      visibility: {
        field: (p) => (
          <VisibilityFact
            project={project}
            onChange={onChange}
            canEdit={canWrite && !p.readOnly}
            label={p.labelOverride}
            help={p.helpOverride}
          />
        ),
      },
    },
  });

  // The modules whose slots the form renders: the page reads the Project with them.
  const modules = declared.extensionModules.join(',');
  useEffect(() => {
    onModules(modules);
  }, [modules, onModules]);

  return (
    <DeclaredFormProvider form={PROJECT_FORMS.edit} declared={declared}>
      <div className="space-y-4">
        {/* A slot change discarded with its module, said outside the slot that left. */}
        <DeclaredFormNotices />
        {/* Each fact edited where it is shown, as on an Opportunity and a Task (issue #1525, WORK-03). */}
        <DeclaredFormSection section="overview" />
      </div>
    </DeclaredFormProvider>
  );
}

/**
 * A Project's *Overview* tab (`contracts/admin-surfaces.md` §2): the
 * description, the start date, who sees the Project — the declared form
 * `project.edit`, with the slot fields of present modules — the Organizations
 * with their roles, the Members by Role and the custom fields (User Story 9) —
 * for somebody who may read their definitions, editable by a writer.
 */
export function OverviewTab({ project, onChange }: ProjectTabProps): ReactNode {
  const t = useTranslation('projects');
  const groups = groupByRole(project.members, (role) => t('overview.archivedRole', { role }), t('overview.noRole'));

  return (
    <div className="space-y-6">
      <div className="grid gap-6 md:grid-cols-2">
        <OverviewFacts project={project} onChange={onChange} />
        <div className="min-w-0 space-y-6">
          {/* `specs/223-project-value-and-parties/` FR-028, FR-030 — outside the declared form: one Save for the set. */}
          <ProjectOrganizations project={project} onChange={onChange} />
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">{t('overview.members')}</h3>
            {groups.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('overview.noMembers')}</p>
            ) : (
              groups.map((group) => (
                <div key={group.key} className="space-y-1">
                  <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{group.title}</h4>
                  <ul className="space-y-0.5 text-sm">
                    {group.members.map((member) => (
                      <li key={member.id} className="[overflow-wrap:anywhere]">
                        <span>{member.adminUser.name}</span>
                        {member.adminUser.active ? null : (
                          <span className="text-muted-foreground"> ({t('overview.inactive')})</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </section>
        </div>
      </div>
      <ProjectCustomFields project={project} onChange={onChange} />
    </div>
  );
}

export default OverviewTab;

import { useEffect, useId, useState, type ReactNode } from 'react';
import type { CustomFieldDefinitionDto, ProjectDetail } from '@endora-commerce/contracts';
import { CustomFieldValuesPanel, WebAddressLink } from '@endora-commerce/admin-kit/components';
import { ApiError, apiClient, useAuth } from '@endora-commerce/admin-kit/lib';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { projectsApi } from '../api.js';
import { NO_VALUE } from '../lib/labels.js';

/**
 * Operator-defined fields on a Project (User Story 9, FR-036).
 *
 * The fields are the kit's `CustomFieldValuesPanel` for the `project` host
 * type — the component Orders, Quote Requests and Opportunities use. The
 * values are the Project's own column, so this module owns the write: the
 * Project's `PATCH` naming the version on screen here, the create request on
 * the create form.
 *
 * A field marked as a web address shows its value as a link to readers and
 * editors alike — drawn by the kit's `WebAddressLink`, never here (feature 223).
 *
 * **Reading the definitions is `custom_fields`' permission.** The panel asks
 * `custom_fields`' admin API for them, which is gated `custom_fields:read`, so
 * every component below renders nothing — and asks nothing — for somebody who
 * does not hold it; the server likewise leaves the values out of the history
 * for that reader.
 */
const CUSTOM_FIELDS_READ = 'custom_fields:read';
const DEFINITIONS_URL = '/api/v1/admin/custom-fields/definitions?entityType=project';

/**
 * The per-field issues of a refused write, keyed by field key — or `null` when
 * the failure is anything other than `CUSTOM_FIELD_VALUE_INVALID`.
 */
export function customFieldIssues(failure: unknown): Record<string, string> | null {
  if (!(failure instanceof ApiError)) return null;
  const { code, details } = failure.envelope.error as { code: string; details?: unknown };
  if (code !== 'CUSTOM_FIELD_VALUE_INVALID' || !Array.isArray(details)) return null;
  const issues: Record<string, string> = {};
  for (const entry of details as Array<{ path?: unknown; issue?: unknown }>) {
    if (typeof entry.path === 'string' && typeof entry.issue === 'string') issues[entry.path] = entry.issue;
  }
  return issues;
}

/** Whether the person on this screen may be shown the fields at all. */
export function useCanSeeCustomFields(): boolean {
  return useAuth().hasPermission(CUSTOM_FIELDS_READ);
}

/**
 * The definitions of the Project's fields — `custom_fields`' own admin API,
 * the one the kit's panel asks. Nothing is asked while `enabled` is false, and
 * a failed read answers no definitions.
 */
export function useProjectFieldDefinitions(enabled: boolean): { definitions: CustomFieldDefinitionDto[]; failed: boolean } {
  const [definitions, setDefinitions] = useState<CustomFieldDefinitionDto[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    apiClient
      .get<{ data: CustomFieldDefinitionDto[] }>(DEFINITIONS_URL)
      .then((response) => {
        if (alive) setDefinitions(response.data);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return (): void => {
      alive = false;
    };
  }, [enabled]);
  return { definitions, failed };
}

/**
 * A value as a reader sees it: a choice by its option's label, a yes/no in
 * words, several choices as a list. Without the definition — one removed since
 * — the stored value is shown as it is.
 */
export function customFieldValueLabel(
  definition: CustomFieldDefinitionDto | undefined,
  value: unknown,
  language: string,
  words: { yes: string; no: string },
): string {
  const optionLabel = (stored: string): string => {
    const option = definition?.options.find((candidate) => candidate.value === stored);
    return option ? (option.label[language] ?? option.labelDefault) : stored;
  };
  if (value === undefined || value === null || value === '') return NO_VALUE;
  if (typeof value === 'boolean') return value ? words.yes : words.no;
  if (Array.isArray(value)) return value.length === 0 ? NO_VALUE : value.map((entry) => optionLabel(String(entry))).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return !definition || definition.valueType === 'select' ? optionLabel(String(value)) : String(value);
}

/** The fields on the Project's Overview: editable for a writer, a list for a reader. */
export function ProjectCustomFields(props: { project: ProjectDetail; onChange: (next: ProjectDetail) => void }): ReactNode {
  const { project, onChange } = props;
  const { language } = useAppLanguage();
  const visible = useCanSeeCustomFields();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  if (!visible) return null;
  if (!project.permissions.canWrite) return <CustomFieldValuesList values={project.customFieldValues} language={language} />;

  const save = async (values: Record<string, unknown>): Promise<void> => {
    setFieldErrors({});
    try {
      onChange(
        await projectsApi.updateProject(project.id, {
          // The panel's bag as it is: the changed keys only, a cleared one as `null` (issue #1007).
          customFieldValues: values,
          version: project.version,
        }),
      );
    } catch (failure) {
      setFieldErrors(customFieldIssues(failure) ?? {});
      // The panel shows the refusal's sentence; the fields show which.
      throw failure;
    }
  };

  return (
    <CustomFieldValuesPanel
      entityType="project"
      values={project.customFieldValues}
      save={save}
      fieldErrors={fieldErrors}
      language={language}
    />
  );
}

/** The fields inside the create form: no button of their own — the form's submit sends them with the Project. */
export function NewProjectCustomFields(props: {
  onChange: (values: Record<string, unknown>) => void;
  fieldErrors: Readonly<Record<string, string>>;
}): ReactNode {
  const { language } = useAppLanguage();
  if (!useCanSeeCustomFields()) return null;
  return (
    // Between the create form's cards, not inside one: a card of its own (issue #1437).
    <CustomFieldValuesPanel
      chrome="card"
      entityType="project"
      values={EMPTY}
      onChange={props.onChange}
      fieldErrors={props.fieldErrors}
      language={language}
    />
  );
}

const EMPTY: Record<string, unknown> = {};

/** The values as a reader sees them: every defined field, in the reader's language. */
function CustomFieldValuesList(props: { values: Record<string, unknown>; language: string }): ReactNode {
  const { values, language } = props;
  const t = useTranslation('projects');
  const headingId = useId();
  const { definitions, failed } = useProjectFieldDefinitions(true);

  if (failed) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {t('customFields.loadFailed')}
      </p>
    );
  }
  // No field is defined for Projects: no heading, no empty section.
  if (definitions.length === 0) return null;

  const words = { yes: t('history.value.yes'), no: t('history.value.no') };
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h3 id={headingId} className="text-sm font-semibold">
        {t('customFields.heading')}
      </h3>
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        {definitions.map((definition) => (
          <div key={definition.id}>
            <dt className="text-muted-foreground">{definition.label[language] ?? definition.labelDefault}</dt>
            <dd className="[overflow-wrap:anywhere]">
              {definition.webAddress === true ? (
                // Feature 223 — the kit's one renderer: a link only while the value is a web address.
                <WebAddressLink
                  value={values[definition.key]}
                  fallback={customFieldValueLabel(definition, values[definition.key], language, words)}
                />
              ) : (
                customFieldValueLabel(definition, values[definition.key], language, words)
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

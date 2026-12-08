import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Puzzle } from 'lucide-react';
import type {
  FieldOverrideKind,
  FormExtensionsField,
  FormExtensionsForm,
  FormExtensionsOverride,
  FormExtensionsResponse,
  ModuleOrigin,
} from '@endora-commerce/contracts';
import { ApiError, cn, defineEnumLabels, useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  HelpTip,
  PageHeader,
  Skeleton,
} from '@endora-commerce/admin-kit/ui';
import { ResponsiveTable, type ResponsiveColumn } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { useAdminFormContributions, type OwnedFieldContribution } from '@endora-commerce/admin-kit/zones';
import { getFormExtensions } from './form-extensions-api.js';

/**
 * `/platform/form-extensions` — what every module and the deployment declare
 * about each admin form, and which of those modules are switched off
 * (`specs/193-admin-form-extensions/` FR-072, US7, D-300.68,
 * `contracts/form-extensions-screen.md` §4).
 *
 * A declaration report, not a render: it never shows the effective position,
 * label or merged rule, nor the operator layer — the Form layout screen does.
 * Kernel-served and read-only, like `/platform/command-hooks`: a form spans its
 * owner and every module that overrides it, so no one module's presence may
 * decide whether the screen is there.
 *
 * **Switched off is shown, never hidden** (US7 scenarios 2 – 4). The code
 * overrides and the forms' modules come from the server read with each
 * module's live `moduleEnabled`; slot fields are admin contributions the server
 * has no record of, so they come from the bundled contributions, each with its
 * module's state from the presence projection. A slot module the projection
 * does not list is not part of this deployment and is not shown — unless the
 * projection could not be read at all, when every slot field is kept and a note
 * says their switched-off marks may be missing (issue #2113).
 */

const LAYOUT_READ = 'custom_fields:read';
const LAYOUT_PATH = '/custom-fields/forms';

/** Long ids and keys wrap inside their cell rather than widening the table. */
const WRAP = '[overflow-wrap:anywhere]';

type Translate = (key: string, params?: Record<string, string | number>) => string;

const originLabels = defineEnumLabels<ModuleOrigin>({
  core: 'platform.formExtensions.origin.core',
  deployment: 'platform.formExtensions.origin.deployment',
  package: 'platform.formExtensions.origin.package',
});

const kindLabels = defineEnumLabels<FieldOverrideKind>({
  label: 'platform.formExtensions.kind.label',
  help: 'platform.formExtensions.kind.help',
  placeholder: 'platform.formExtensions.kind.placeholder',
  position: 'platform.formExtensions.kind.position',
  default: 'platform.formExtensions.kind.default',
  readOnly: 'platform.formExtensions.kind.readOnly',
  hidden: 'platform.formExtensions.kind.hidden',
  control: 'platform.formExtensions.kind.control',
  behaviour: 'platform.formExtensions.kind.behaviour',
  visibleWhen: 'platform.formExtensions.kind.visibleWhen',
  validation: 'platform.formExtensions.kind.validation',
  requiredWhen: 'platform.formExtensions.kind.requiredWhen',
  writePermission: 'platform.formExtensions.kind.writePermission',
});

const modeLabels = defineEnumLabels<FormExtensionsForm['mode']>({
  create: 'platform.formExtensions.mode.create',
  edit: 'platform.formExtensions.mode.edit',
});

/** The sentence an error envelope carries, never its `CODE: message` form. */
function errorText(err: unknown): string {
  return err instanceof ApiError ? err.envelope.error.message : String(err);
}

function SwitchedOff({ t }: { t: Translate }): ReactNode {
  return (
    <Badge variant="secondary" className="whitespace-nowrap">
      {t('platform.formExtensions.switchedOff')}
    </Badge>
  );
}

export function FormExtensionsPage(): ReactNode {
  const t = useTranslation('_lifecycle');
  const { hasPermission } = useAuth();
  // Refetched whenever the presence projection refreshes, so the server's
  // `moduleEnabled` and the slot fields' presence describe the same snapshot.
  const {
    modules,
    error: presenceError,
    isLoading: presenceLoading,
    refresh: refreshPresence,
  } = useModulePresence();
  const [data, setData] = useState<FormExtensionsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    getFormExtensions()
      .then((response) => {
        if (!cancelled) setData(response);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [attempt, modules]);

  return (
    <>
      <PageHeader
        title={t('platform.formExtensions.title')}
        help={<p>{t('platform.formExtensions.inventory.help')}</p>}
      />
      <p className="mb-2 text-sm text-muted-foreground">{t('platform.formExtensions.intro')}</p>
      <p className="mb-6 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
        <span>{t('platform.formExtensions.operatorLayer.text')}</span>
        {hasPermission(LAYOUT_READ) && (
          <Link to={LAYOUT_PATH} className="font-medium text-foreground underline underline-offset-4">
            {t('platform.formExtensions.operatorLayer.link')}
          </Link>
        )}
      </p>
      {error !== null ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{error}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
              {t('platform.formExtensions.tryAgain')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : data === null ? (
        <div className="space-y-4">
          <p role="status" className="sr-only">
            {t('platform.formExtensions.loading')}
          </p>
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : data.forms.length === 0 ? (
        <Card>
          <EmptyState icon={<Puzzle size={20} />} title={t('platform.formExtensions.empty')} />
        </Card>
      ) : (
        <div className="space-y-4">
          {presenceError !== null && (
            <Alert variant="warning">
              <AlertTriangle className="size-4" aria-hidden="true" />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{t('platform.formExtensions.presenceUnknown')}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={presenceLoading}
                  onClick={() => {
                    if (presenceLoading) return;
                    void refreshPresence();
                  }}
                >
                  {t('platform.formExtensions.retry')}
                </Button>
              </AlertDescription>
            </Alert>
          )}
          <FormList forms={data.forms} t={t} />
        </div>
      )}
    </>
  );
}

/**
 * The slot contributions per form, from every bundled layer, for the modules
 * this deployment composes. When the projection could not be read at all there
 * is nothing to tell a composed module from one that is not, so every
 * contribution is kept rather than every one dropped; the page says why.
 */
function useSlotFields(forms: readonly FormExtensionsForm[]): ReadonlyMap<string, readonly OwnedFieldContribution[]> {
  const { fields } = useAdminFormContributions();
  const { modules, error, presenceOf } = useModulePresence();
  const unresolved = error !== null && modules.length === 0;
  return useMemo(() => {
    const byForm = new Map<string, OwnedFieldContribution[]>();
    for (const form of forms) {
      byForm.set(
        form.id,
        fields.filter(
          (field) =>
            field.fieldSet === form.fieldSet &&
            (field.forms === undefined || field.forms.includes(form.id)) &&
            (unresolved || presenceOf(field.module) !== undefined),
        ),
      );
    }
    return byForm;
  }, [fields, forms, presenceOf, unresolved]);
}

function FormList({ forms, t }: { forms: readonly FormExtensionsForm[]; t: Translate }): ReactNode {
  const slots = useSlotFields(forms);
  return (
    <div className="space-y-(--section-gap)">
      {forms.map((form) => (
        <FormSection key={form.id} form={form} slots={slots.get(form.id) ?? []} t={t} />
      ))}
    </div>
  );
}

function FormSection({
  form,
  slots,
  t,
}: {
  form: FormExtensionsForm;
  slots: readonly OwnedFieldContribution[];
  t: Translate;
}): ReactNode {
  const headingId = useId();
  const off = [...new Set([form.owner, form.declaredBy].filter((module) => !module.moduleEnabled).map((module) => module.module))];
  return (
    <Card>
      <section aria-labelledby={headingId} data-form={form.id}>
        <CardContent className="space-y-4">
          <header className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={headingId} className={cn('font-mono text-base font-semibold', WRAP)}>
                {form.id}
              </h2>
              <Badge variant="outline">{modeLabels.label(t, form.mode)}</Badge>
              {off.length > 0 && (
                <Badge variant="warning">{t('platform.formExtensions.notRendered', { modules: off.join(', ') })}</Badge>
              )}
            </div>
            <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
              <div className="flex gap-1">
                <dt>{t('platform.formExtensions.form.owner')}</dt>
                <dd className={cn('font-mono', WRAP)}>{form.owner.module}</dd>
              </div>
              <div className="flex gap-1">
                <dt>{t('platform.formExtensions.form.declaredBy')}</dt>
                <dd className={cn('font-mono', WRAP)}>{form.declaredBy.module}</dd>
              </div>
            </dl>
          </header>
          <FieldsTable form={form} t={t} />
          {slots.length > 0 && <SlotTable form={form} slots={slots} t={t} />}
        </CardContent>
      </section>
    </Card>
  );
}

function OverrideEntry({ entry, t }: { entry: FormExtensionsOverride; t: Translate }): ReactNode {
  const subjectId = useId();
  return (
    <li data-module={entry.module} className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span id={subjectId} className={cn('font-mono', WRAP)}>
        {entry.module}
      </span>
      <Badge variant="outline">{originLabels.label(t, entry.origin)}</Badge>
      <span>{entry.kinds.map((kind) => kindLabels.label(t, kind)).join(', ')}</span>
      {!entry.moduleEnabled && <SwitchedOff t={t} />}
      {entry.origin === 'package' && (
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          {t('platform.formExtensions.granted.label')}
          <HelpTip subjectId={subjectId}>{t('platform.formExtensions.granted.help')}</HelpTip>
        </span>
      )}
    </li>
  );
}

function FieldsTable({ form, t }: { form: FormExtensionsForm; t: Translate }): ReactNode {
  const columns: ResponsiveColumn<FormExtensionsField>[] = [
    {
      id: 'key',
      header: t('platform.formExtensions.column.field'),
      primary: true,
      className: cn('font-mono text-xs', WRAP),
      render: (field) => field.key,
    },
    {
      id: 'section',
      header: t('platform.formExtensions.column.section'),
      className: cn('font-mono text-xs', WRAP),
      render: (field) => field.section,
    },
    {
      id: 'type',
      header: t('platform.formExtensions.column.type'),
      className: 'font-mono text-xs',
      render: (field) => field.type,
    },
    {
      id: 'required',
      header: t('platform.formExtensions.column.required'),
      className: 'text-xs',
      render: (field) => (field.required ? t('platform.formExtensions.required.yes') : t('platform.formExtensions.required.no')),
    },
    {
      id: 'accepts',
      header: t('platform.formExtensions.column.accepts'),
      className: 'max-w-xs text-xs',
      render: (field) =>
        field.accepts.length === 0 ? (
          <span className="text-muted-foreground">{t('platform.formExtensions.none')}</span>
        ) : (
          field.accepts.map((kind) => kindLabels.label(t, kind)).join(', ')
        ),
    },
    {
      id: 'overrides',
      header: t('platform.formExtensions.column.overrides'),
      className: 'text-xs',
      render: (field) =>
        field.overrides.length === 0 ? (
          <span className="text-muted-foreground">{t('platform.formExtensions.none')}</span>
        ) : (
          <ul className="space-y-1">
            {field.overrides.map((entry) => (
              <OverrideEntry key={entry.module} entry={entry} t={t} />
            ))}
          </ul>
        ),
    },
  ];
  return (
    <ResponsiveTable
      label={t('platform.formExtensions.fields.caption', { form: form.id })}
      columns={columns}
      data={[...form.fields]}
      keyExtractor={(field) => field.key}
    />
  );
}

function anchorText(slot: OwnedFieldContribution, t: Translate): string {
  const { anchor } = slot;
  if ('field' in anchor) {
    return anchor.position === 'before'
      ? t('platform.formExtensions.anchor.before', { field: anchor.field })
      : t('platform.formExtensions.anchor.after', { field: anchor.field });
  }
  if ('tab' in anchor) {
    // Spec 197 FR-050: one of the module's own contributed record tabs.
    return anchor.position === 'start'
      ? t('platform.formExtensions.anchor.tabStart', { tab: anchor.tab })
      : t('platform.formExtensions.anchor.tabEnd', { tab: anchor.tab });
  }
  return anchor.position === 'start'
    ? t('platform.formExtensions.anchor.start', { section: anchor.section })
    : t('platform.formExtensions.anchor.end', { section: anchor.section });
}

function SlotTable({
  form,
  slots,
  t,
}: {
  form: FormExtensionsForm;
  slots: readonly OwnedFieldContribution[];
  t: Translate;
}): ReactNode {
  const { bundle, fallbackBundle } = useTranslationContext();
  const { isPresent } = useModulePresence();
  // The contributor's label, read from its own bundle rather than through
  // `t()`: an unresolved key is an expected answer here, shown as the wire key.
  const labelOf = (slot: OwnedFieldContribution): string => {
    for (const source of [bundle, fallbackBundle]) {
      const value = source?.[slot.module]?.[slot.labelKey];
      if (typeof value === 'string' && value.length > 0) return value;
    }
    return `${slot.module}.${slot.key}`;
  };
  const columns: ResponsiveColumn<OwnedFieldContribution>[] = [
    {
      id: 'key',
      header: t('platform.formExtensions.column.field'),
      primary: true,
      className: cn('font-mono text-xs', WRAP),
      render: (slot) => <span data-slot={`${slot.module}.${slot.key}`}>{`${slot.module}.${slot.key}`}</span>,
    },
    {
      id: 'label',
      header: t('platform.formExtensions.column.label'),
      className: cn('text-xs', WRAP),
      render: labelOf,
    },
    {
      id: 'type',
      header: t('platform.formExtensions.column.type'),
      className: 'font-mono text-xs',
      render: (slot) => slot.type,
    },
    {
      id: 'anchor',
      header: t('platform.formExtensions.column.anchor'),
      className: cn('text-xs', WRAP),
      render: (slot) => anchorText(slot, t),
    },
    {
      id: 'module',
      header: t('platform.formExtensions.column.module'),
      className: 'text-xs',
      render: (slot) => (
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className={cn('font-mono', WRAP)}>{slot.module}</span>
          {!isPresent(slot.module) && <SwitchedOff t={t} />}
        </span>
      ),
    },
  ];
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">{t('platform.formExtensions.slots.title')}</h3>
      <ResponsiveTable
        label={t('platform.formExtensions.slots.caption', { form: form.id })}
        columns={columns}
        data={[...slots]}
        keyExtractor={(slot) => `${slot.module}.${slot.key}`}
      />
    </div>
  );
}

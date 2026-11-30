import { useEffect, useId, useState, type ReactNode } from 'react';
import { Scale } from 'lucide-react';
import type { PolicyPointPlanItem, PolicyPointPlanPoint, PolicyPointPlanResponse } from '@endora-commerce/contracts';
import { ApiError, cn, defineEnumLabels, useAuth, type EnumLabels } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  EditorSection,
  EmptyState,
  HelpTip,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { listModules } from './api.js';
import { getPolicyPointPlan } from './policy-points-api.js';

/**
 * `/platform/policy-points` — which modules take part in which decisions
 * (`specs/188-policy-points/` US5, FR-015, FR-026;
 * `contracts/admin-and-introspection.md` §2).
 *
 * Kernel-served, like `/platform/command-hooks`: a point spans the module that
 * owns it and every module contributing to it, so no one module's presence may
 * decide whether the screen is there. Read-only — participants are shipped
 * module code. A switched-off participant is listed as switched off, never
 * hidden, and a package's participant says that the deployment granted it.
 */

type Translate = (key: string, params?: Record<string, string | number>) => string;

const PLAN_READ = 'platform.modules.read';
const WRAP = '[overflow-wrap:anywhere]';

// Built on first use rather than at import: the package declares no side
// effects (`sideEffects`, #175), and a module-scope call is one.
const COMBINER_LABELS = (): EnumLabels<'chain' | 'commutative'> => defineEnumLabels({
  chain: 'platform.policyPoints.combiner.chain',
  commutative: 'platform.policyPoints.combiner.commutative',
});
const FAILURE_LABELS = (): EnumLabels<'refuse' | 'substitute'> => defineEnumLabels({
  refuse: 'platform.policyPoints.onFailure.refuse',
  substitute: 'platform.policyPoints.onFailure.substitute',
});
const ORIGIN_LABELS = (): EnumLabels<'core' | 'deployment' | 'package'> => defineEnumLabels({
  core: 'platform.policyPoints.origin.core',
  deployment: 'platform.policyPoints.origin.deployment',
  package: 'platform.policyPoints.origin.package',
});

function errorText(err: unknown): string {
  return err instanceof ApiError ? err.envelope.error.message : String(err);
}

/** Module names by id; tolerant — without the list, the screen shows ids alone. */
function useModuleNames(): ReadonlyMap<string, string> {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    let cancelled = false;
    listModules()
      .then((response) => {
        if (!cancelled) setNames(new Map(response.modules.map((module) => [module.id, module.name])));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return names;
}

function ModuleName({ id, names }: { id: string; names: ReadonlyMap<string, string> }): ReactNode {
  const name = names.get(id);
  if (name === undefined) return <span className={cn('font-mono', WRAP)}>{id}</span>;
  return (
    <span className="inline-flex flex-col">
      <span>{name}</span>
      <span className={cn('font-mono text-xs text-muted-foreground', WRAP)}>{id}</span>
    </span>
  );
}

export function PolicyPointsPage(): ReactNode {
  const t = useTranslation('_lifecycle');
  const { hasPermission } = useAuth();
  const canRead = hasPermission(PLAN_READ);
  return (
    <>
      <PageHeader title={t('platform.policyPoints.title')} help={t('platform.policyPoints.help')} />
      {canRead ? (
        <Plan t={t} />
      ) : (
        <Alert variant="warning">
          <AlertDescription>{t('platform.policyPoints.forbidden')}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

function Plan({ t }: { t: Translate }): ReactNode {
  const names = useModuleNames();
  const [plan, setPlan] = useState<PolicyPointPlanResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setPlan(null);
    getPolicyPointPlan()
      .then((response) => {
        if (!cancelled) setPlan(response);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>{error}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            {t('platform.policyPoints.tryAgain')}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (!plan) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        {t('platform.policyPoints.loading')}
      </p>
    );
  }
  if (plan.points.length === 0) {
    return (
      <Card>
        <EmptyState icon={<Scale size={20} />} title={t('platform.policyPoints.empty')} />
      </Card>
    );
  }
  return (
    <div className="space-y-6">
      {plan.points.map((point) => (
        <PointSection
          key={point.id}
          point={point}
          items={plan.items.filter((item) => item.point === point.id)}
          names={names}
          t={t}
        />
      ))}
    </div>
  );
}

function PointSection({
  point,
  items,
  names,
  t,
}: {
  point: PolicyPointPlanPoint;
  items: readonly PolicyPointPlanItem[];
  names: ReadonlyMap<string, string>;
  t: Translate;
}): ReactNode {
  const chain = point.combiner === 'chain';
  const tableId = useId();
  return (
    <EditorSection
      title={<span className={cn('font-mono', WRAP)}>{point.id}</span>}
      description={
        <span className={WRAP}>
          {t('platform.policyPoints.summary', {
            owner: names.get(point.owner) ?? point.owner,
            combiner: COMBINER_LABELS().label(t, point.combiner),
            budget: point.budgetMs,
            onFailure: FAILURE_LABELS().label(t, point.onFailure),
          })}
        </span>
      }
    >
      <Table aria-labelledby={tableId} data-point={point.id}>
        <TableHeader>
          <TableRow>
            {chain && <TableHead>{t('platform.policyPoints.column.position')}</TableHead>}
            <TableHead>{t('platform.policyPoints.column.module')}</TableHead>
            <TableHead>{t('platform.policyPoints.column.participant')}</TableHead>
            <TableHead>{t('platform.policyPoints.column.origin')}</TableHead>
            <TableHead>{t('platform.policyPoints.column.reasonCodes')}</TableHead>
            <TableHead>{t('platform.policyPoints.column.state')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <ParticipantRow key={`${item.module}#${item.participantId}`} item={item} chain={chain} names={names} t={t} />
          ))}
        </TableBody>
      </Table>
      <span id={tableId} className="sr-only">
        {t('platform.policyPoints.tableLabel', { point: point.id })}
      </span>
    </EditorSection>
  );
}

function ParticipantRow({
  item,
  chain,
  names,
  t,
}: {
  item: PolicyPointPlanItem;
  chain: boolean;
  names: ReadonlyMap<string, string>;
  t: Translate;
}): ReactNode {
  // Each tip names what it explains, so two in one row are not announced alike.
  const overrideId = useId();
  const grantedId = useId();
  return (
    <TableRow data-participant={`${item.module}#${item.participantId}`}>
      {chain && <TableCell className="tabular-nums">{item.position ?? '—'}</TableCell>}
      <TableCell>
        <ModuleName id={item.module} names={names} />
      </TableCell>
      <TableCell>
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className={cn('font-mono', WRAP)}>
            {item.isDefault ? t('platform.policyPoints.defaultParticipant') : item.participantId}
          </span>
          {item.declaredOverride && <Badge variant="outline">{t('platform.policyPoints.declaredOverride')}</Badge>}
          {item.observedOverride === true && (
            <span className="inline-flex items-center gap-1">
              <Badge id={overrideId} variant="warning">
                {t('platform.policyPoints.observedOverride')}
              </Badge>
              <HelpTip subjectId={overrideId}>{t('platform.policyPoints.observedOverrideHelp')}</HelpTip>
            </span>
          )}
        </span>
      </TableCell>
      <TableCell>
        <span className="inline-flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{ORIGIN_LABELS().label(t, item.origin)}</Badge>
          {item.granted && (
            <span className="inline-flex items-center gap-1 text-sm">
              <span id={grantedId}>{t('platform.policyPoints.granted')}</span>
              <HelpTip subjectId={grantedId}>{t('platform.policyPoints.grantedHelp')}</HelpTip>
            </span>
          )}
        </span>
      </TableCell>
      <TableCell>
        {item.reasonCodes.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <span className={cn('font-mono text-xs', WRAP)}>{item.reasonCodes.join(', ')}</span>
        )}
      </TableCell>
      <TableCell>
        <Badge variant={item.moduleEnabled ? 'success' : 'secondary'} className="whitespace-nowrap">
          {item.moduleEnabled ? t('platform.policyPoints.module.on') : t('platform.policyPoints.module.off')}
        </Badge>
      </TableCell>
    </TableRow>
  );
}

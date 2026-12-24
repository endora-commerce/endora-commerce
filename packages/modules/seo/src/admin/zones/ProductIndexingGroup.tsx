import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  parseSeoCanonicalOverride,
  SEO_PAGE_ROBOTS_TOKENS,
  type ScopeRef,
  type ScopedFieldView,
  type ScopedWriteOp,
  type SeoDirectiveStatus,
  type SeoPageRobotsToken,
  type SeoProductDirectiveField,
} from '@endora-commerce/contracts';
import { useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';
import { EditorSection } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { CanonicalTargetField } from '../components/CanonicalTargetField.js';
import { DirectiveStatusList, DirectiveStatusSkeleton } from '../components/DirectiveStatusList.js';
import { NoindexCanonicalWarning } from '../components/NoindexCanonicalWarning.js';
import { RobotsSelect, type RobotsSource } from '../components/RobotsSelect.js';
import { canonicalFieldProblem, canonicalKindOf, robotsChoiceKey } from '../lib/directives.js';
import { channelLabelOf, useChannelNames } from '../lib/use-channel-names.js';
import { usePageName, useStatusTargetLabel } from '../lib/use-page-name.js';

/** The product SEO read's directives member (`directives-api.md` §3). */
export interface ProductDirectivesRead {
  scoped: Record<SeoProductDirectiveField, ScopedFieldView<string>>;
  status: SeoDirectiveStatus[];
}

export interface ProductIndexingGroupProps {
  productId: string;
  scope: ScopeRef;
  directives: ProductDirectivesRead;
  staged: ReadonlyMap<string, ScopedWriteOp<string>>;
  onStage(field: SeoProductDirectiveField, op: ScopedWriteOp<string> | undefined): void;
  readOnly: boolean;
  errors: Readonly<Record<string, string>>;
  /** The product's scope version: a save or a copy moves it, and the fields start again from the read. */
  version: string | null;
}

/** At Global, where `inherit` is refused, these stand for no directive (`directives-api.md` §3). */
const NEUTRAL: Record<SeoProductDirectiveField, string> = { robots: 'INDEX, FOLLOW', canonical: 'self' };

const ROBOTS: ReadonlySet<string> = new Set(SEO_PAGE_ROBOTS_TOKENS);

function scopeKey(scope: ScopeRef): string {
  if (scope.level === 'global') return 'G';
  return scope.level === 'channel' ? `C:${scope.channelId}` : `CL:${scope.channelId}/${scope.languageCode}`;
}

function sourceOf(view: ScopedFieldView<string>): RobotsSource {
  if (view.source === 'set' || view.source === 'set_empty') return 'set';
  if (view.source === 'inherited_channel' || view.source === 'inherited_global') return view.source;
  return 'none';
}

/** The value stored at this scope, the staged change applied: `null` = none here. */
function ownAfterStaging(view: ScopedFieldView<string>, op: ScopedWriteOp<string> | undefined): string | null {
  if (op?.op === 'set') return op.value;
  if (op?.op === 'inherit' || op?.op === 'empty') return null;
  return view.source === 'set' ? view.value : null;
}

/** The value in force at this scope: own after staging, else the inherited one (unknown once `inherit` is staged). */
function inForce(view: ScopedFieldView<string>, op: ScopedWriteOp<string> | undefined): string | null {
  if (op?.op === 'set') return op.value;
  if (op?.op === 'inherit' || op?.op === 'empty') return null;
  return view.value;
}

/**
 * `specs/220-page-robots-canonical/` T036 (FR-001, FR-004, FR-006, FR-007; `contracts/directives-api.md`
 * §3) — the *Indexing* group of the product's SEO tab: the robots directive and the canonical page at
 * the editor scope, with where the value in force comes from. Every change is staged through the
 * host's `onStage` and saved with the product (one Command).
 *
 * - *Not set* stages `inherit` over a value stored here; at Global, where nothing is inherited and
 *   `inherit` is refused, it stages the neutral value (*Index, follow*, *This page*), which the
 *   storefront reads as no directive — the group says so.
 * - The canonical is checked before it is staged (the §1 codec, the product itself): a problem shows
 *   inline and nothing is staged; an unfinished choice (a kind with no page picked) stages nothing.
 * - The field keeps its own kind and path text, so it starts again from the read when the scope, the
 *   read or the version changes, or when the host drops the staged change (Discard).
 * - The noindex warning is computed here from the staged and in-force values (FR-004); where the
 *   canonical applies comes from the read, per channel and language (FR-007).
 */
export function ProductIndexingGroup(props: ProductIndexingGroupProps): ReactNode {
  const { productId, scope, directives, staged, onStage, readOnly, errors, version } = props;
  const t = useTranslation('seo');
  const { hasPermission } = useAuth();
  const statusHeadingId = useId();
  const robotsNoteId = useId();
  const canonicalNoteId = useId();
  const { isPresent } = useModulePresence();
  const cmsPages = isPresent('cms') && hasPermission('cms.read');
  const atGlobal = scope.level === 'global';
  const page = { entityType: 'product' as const, entityId: productId };
  const robotsView = directives.scoped.robots;
  const canonicalView = directives.scoped.canonical;
  const robotsOp = staged.get('robots');
  const canonicalOp = staged.get('canonical');

  // Channel names for the status list: none shown by id while they load (`null`).
  const channelNames = useChannelNames();
  const canonicalIsPath = canonicalKindOf(canonicalView.value) === 'path';
  const targetLabel = useStatusTargetLabel(directives.status, canonicalIsPath, cmsPages);

  // A canonical the field holds that is not staged: a cell with a problem, kept so the field shows it.
  const [draft, setDraft] = useState<string | null>(null);
  // Bumped when the host drops a staged canonical this group did not drop itself (Discard).
  const [reset, setReset] = useState(0);
  const lastStaged = useRef<ScopedWriteOp<string> | undefined>(canonicalOp);
  useEffect(() => {
    if (canonicalOp === undefined && lastStaged.current !== undefined) {
      setDraft(null);
      setReset((n) => n + 1);
    }
    lastStaged.current = canonicalOp;
  }, [canonicalOp]);
  const ownCanonical = canonicalView.source === 'set' ? canonicalView.value : null;
  const scopeId = scopeKey(scope);
  useEffect(() => setDraft(null), [productId, scopeId, ownCanonical, version]);

  const stageCanonical = (op: ScopedWriteOp<string> | undefined): void => {
    lastStaged.current = op;
    onStage('canonical', op);
  };

  const stageOrRevert = (field: SeoProductDirectiveField, view: ScopedFieldView<string>, next: string | null): ScopedWriteOp<string> | undefined => {
    const stored = view.source === 'set' ? view.value : null;
    if (next === stored) return undefined;
    if (next !== null) return { op: 'set', value: next };
    if (stored === null) return undefined;
    return atGlobal ? (NEUTRAL[field] === stored ? undefined : { op: 'set', value: NEUTRAL[field] }) : { op: 'inherit' };
  };

  const onRobots = (next: SeoPageRobotsToken | null): void => onStage('robots', stageOrRevert('robots', robotsView, next));

  const onCanonical = (next: string | null | undefined): void => {
    // An unfinished choice: the stored value stays, nothing is staged over it.
    if (next === undefined) {
      setDraft(null);
      stageCanonical(undefined);
      return;
    }
    if (next !== null && canonicalFieldProblem(next, page) !== null) {
      // Checked before staging: the field shows the problem, the save leaves the canonical alone.
      setDraft(next);
      stageCanonical(undefined);
      return;
    }
    setDraft(null);
    stageCanonical(stageOrRevert('canonical', canonicalView, next));
  };

  const robotsShown = ownAfterStaging(robotsView, robotsOp);
  const canonicalShown = draft ?? ownAfterStaging(canonicalView, canonicalOp);
  const robotsInForce = inForce(robotsView, robotsOp);
  const canonicalInForce = draft === null ? inForce(canonicalView, canonicalOp) : null;
  const robots = robotsInForce !== null && ROBOTS.has(robotsInForce) ? (robotsInForce as SeoPageRobotsToken) : null;
  const fieldKey = `${scopeId}|${ownCanonical ?? ''}|${version ?? ''}|${reset}`;

  // Shown below its field and describing its control, so a screen reader hears it with the field.
  const hasNote = (shown: string | null, value: string | null): boolean => shown === null && value !== null;
  const inheritedNote = (id: string, shown: string | null, value: string | null, label: (value: string) => string): ReactNode =>
    hasNote(shown, value) ? (
      <p id={id} className="text-sm text-muted-foreground">
        {t('directives.productTab.inForce', { value: label(value!) })}
      </p>
    ) : null;
  // The page an inherited identity override names, by its name once it is read.
  const inForceParsed = canonicalInForce !== null ? parseSeoCanonicalOverride(canonicalInForce) : null;
  const inForceTarget = inForceParsed?.ok && inForceParsed.value.kind === 'entity' ? inForceParsed.value : null;
  const inForceName = usePageName(canonicalShown === null ? inForceTarget : null, cmsPages);
  const canonicalLabel = (cell: string): string => {
    const parsed = parseSeoCanonicalOverride(cell);
    if (parsed.ok && parsed.value.kind === 'path') return parsed.value.path;
    if (parsed.ok && parsed.value.kind === 'entity' && inForceName !== undefined) {
      return t('directives.canonical.named', { type: t(`entityType.${parsed.value.entityType}`), name: inForceName });
    }
    return t(`directives.canonical.kind.${canonicalKindOf(cell)}`);
  };
  // A refusal of the save belongs to its field: the message is tied to the control.
  // A refused robots choice says what to do rather than the server's wording; the canonical keeps the
  // save's sentence, which names the specific reason.
  const refusal = (field: SeoProductDirectiveField): { error?: string } =>
    errors[field] ? { error: field === 'robots' ? t('directives.problem.robots_invalid') : errors[field] } : {};
  const unsaved = robotsOp !== undefined || canonicalOp !== undefined || draft !== null;

  return (
    <EditorSection id="product-seo-indexing" title={t('directives.productTab.title')}>
      <div className="space-y-6">
        {atGlobal ? <p className="text-sm text-muted-foreground">{t('directives.productTab.globalNeutral')}</p> : null}
        <div className="space-y-2">
          <RobotsSelect
            id="product-seo-robots"
            value={robotsShown !== null && ROBOTS.has(robotsShown) ? (robotsShown as SeoPageRobotsToken) : null}
            onChange={onRobots}
            {...refusal('robots')}
            {...(hasNote(robotsShown, robotsInForce) ? { describedBy: robotsNoteId } : {})}
            source={robotsOp !== undefined ? (robotsOp.op === 'set' ? 'set' : 'none') : sourceOf(robotsView)}
            disabled={readOnly}
          />
          {inheritedNote(robotsNoteId, robotsShown, robotsInForce, (value) => (ROBOTS.has(value) ? t(robotsChoiceKey(value as SeoPageRobotsToken)) : value))}
        </div>
        <div className="space-y-2" id="product-seo-canonical">
          <CanonicalTargetField
            key={fieldKey}
            page={page}
            value={canonicalShown}
            onChange={onCanonical}
            cmsPages={cmsPages}
            source={canonicalOp !== undefined ? (canonicalOp.op === 'set' ? 'set' : 'none') : sourceOf(canonicalView)}
            {...refusal('canonical')}
            {...(hasNote(canonicalShown, canonicalInForce) ? { describedBy: canonicalNoteId } : {})}
            disabled={readOnly}
          />
          {inheritedNote(canonicalNoteId, canonicalShown, canonicalInForce, canonicalLabel)}
        </div>
        <NoindexCanonicalWarning robots={robots} canonical={canonicalInForce} />
        <div className="space-y-2">
          <h3 id={statusHeadingId} className="text-sm font-medium">
            {t('directives.status.title')}
          </h3>
          {channelNames === null && directives.status.length > 0 ? (
            <DirectiveStatusSkeleton rows={directives.status.length} labelledBy={statusHeadingId} />
          ) : (
            <DirectiveStatusList
              status={directives.status}
              channelLabel={channelLabelOf(channelNames, directives.status)}
              // The read's own value, as the status is: a staged change is evaluated once it is saved.
              unsaved={unsaved}
              labelledBy={statusHeadingId}
              canonicalIsPath={canonicalIsPath}
              targetLabel={targetLabel}
            />
          )}
        </div>
      </div>
    </EditorSection>
  );
}

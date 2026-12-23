import { useId, useState, type ReactNode } from 'react';
import type { SeoEntityType } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { CategorySelect, CmsPagePicker, ProductPicker } from '@endora-commerce/admin-kit/components';
import { Badge, FormField, Input, Select } from '@endora-commerce/admin-kit/ui';
import type { RobotsSource } from './RobotsSelect.js';
import {
  CANONICAL_KINDS,
  canonicalFieldProblem,
  canonicalKindOf,
  canonicalProblemKey,
  pickerTargetId,
  type CanonicalKind,
} from '../lib/directives.js';

export interface CanonicalTargetFieldProps {
  /** The page being edited: a target that is the page itself is refused before a save. */
  page: { readonly entityType: SeoEntityType; readonly entityId: string };
  /** The stored cell (`directives-api.md` §1); `null` = *Not set* (inherit). */
  value: string | null;
  /**
   * A complete cell; `null` = *Not set* (inherit); `undefined` = nothing chosen yet — an identity
   * kind with no page picked, or an empty path — which the host must not take for *Not set*: it
   * keeps what it had (220 PR-2).
   */
  onChange: (next: string | null | undefined) => void;
  /** `details.reason` of a `422 SEO_CANONICAL_INVALID` the last save was answered with. */
  refusal?: string;
  /** Why the last save refused the value, as a sentence — for a host whose save answers one. */
  error?: string;
  /**
   * Whether the CMS page picker can list pages here: `cms` present and the operator holds
   * `cms.read`, the gate of its list endpoint — the host decides, as the SEO screen does.
   */
  cmsPages: boolean;
  /** Where the canonical in force comes from, shown as a badge beside the label as `RobotsSelect` shows it. */
  source?: RobotsSource;
  /** Ids of further descriptions the host renders beside the field (an *In force here* note). */
  describedBy?: string;
  disabled?: boolean;
}

/**
 * `specs/220-page-robots-canonical/` T019 (FR-002, FR-004, FR-006) — a page's canonical override:
 * *Not set*, *This page*, a product, a category or a CMS page chosen with the admin-kit pickers, or a
 * storefront path typed as written. A chosen page says that it keeps working when its address
 * changes, which a typed path does not (the module's documentation compares the two). A path's §1 problem and an identity target that is the
 * page itself are shown inline before any save; a refusal the server answered is shown the same way,
 * and one this build does not know is shown as refused, without a reason (`@extensible`).
 */
export function CanonicalTargetField({ page, value, onChange, refusal, error: saveError, cmsPages, source, describedBy, disabled }: CanonicalTargetFieldProps): ReactNode {
  const t = useTranslation('seo');
  // The badge and the host's notes describe the kind select, so a screen reader hears them.
  const badgeId = useId();
  const described = [source !== undefined ? badgeId : undefined, describedBy].filter(Boolean).join(' ');
  const [kind, setKind] = useState<CanonicalKind>(() => canonicalKindOf(value));
  const [pathText, setPathText] = useState(() => (canonicalKindOf(value) === 'path' ? (value ?? '') : ''));
  const problem = canonicalFieldProblem(value, page) ?? refusal ?? null;
  const error = problem === null ? saveError : t(canonicalProblemKey(problem));
  // The error belongs to the control that holds the refused value: the path, the picker, or — where
  // the kind takes no further input — the kind itself.
  const hasInput = kind === 'path' || kind === 'product' || kind === 'category' || (kind === 'cms_page' && cmsPages);
  const inputError = error !== undefined ? { error } : {};

  const chooseKind = (next: CanonicalKind): void => {
    setKind(next);
    if (next === 'inherit') onChange(null);
    else if (next === 'self') onChange('self');
    else if (next === 'path') onChange(pathText === '' ? undefined : pathText);
    // An identity kind waits for its page; until then nothing is chosen.
    else onChange(undefined);
  };
  const pick = (entityType: SeoEntityType) => (id: string | null) => onChange(id === null ? undefined : `${entityType}:${id}`);
  // A picker shows the stored target only when it is of the picker's kind.
  const targetId = pickerTargetId(value, kind);
  // A kind without its page yet is not saved: said here, or the choice would vanish without a word.
  const pendingId = useId();
  const pending = hasInput && (kind === 'path' ? pathText === '' : targetId === null);
  const pendingNote = pending ? { describedBy: pendingId } : {};

  return (
    <div className="space-y-4">
      <FormField
        label={t('directives.canonical.kind.label')}
        hint={t('directives.canonical.hint')}
        {...(source !== undefined
          ? {
              labelAddon: (
                <Badge id={badgeId} variant="outline">
                  {t(`directives.source.${source}`)}
                </Badge>
              ),
            }
          : {})}
        {...(described !== '' ? { describedBy: described } : {})}
        {...(hasInput ? {} : inputError)}
      >
        <Select value={kind} disabled={disabled} onChange={(event) => chooseKind(event.target.value as CanonicalKind)}>
          {CANONICAL_KINDS.filter((option) => option !== 'cms_page' || cmsPages || kind === 'cms_page').map((option) => (
            <option key={option} value={option}>
              {t(`directives.canonical.kind.${option}`)}
            </option>
          ))}
        </Select>
      </FormField>

      {kind === 'path' ? (
        <FormField label={t('directives.canonical.path.label')} hint={t('directives.canonical.path.hint')} {...pendingNote} {...inputError}>
          <Input
            value={pathText}
            disabled={disabled}
            placeholder="/en/c/drills"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              setPathText(event.target.value);
              onChange(event.target.value === '' ? undefined : event.target.value);
            }}
          />
        </FormField>
      ) : null}

      {kind === 'cms_page' && !cmsPages ? (
        // A stored CMS target the picker cannot list here: kept, and said why it cannot be changed.
        <p className="text-sm text-muted-foreground">{t('directives.canonical.cmsUnavailable')}</p>
      ) : null}

      {kind === 'product' || kind === 'category' || (kind === 'cms_page' && cmsPages) ? (
        <FormField label={t(`directives.canonical.target.${kind}`)} hint={t('directives.canonical.target.hint')} {...pendingNote} {...inputError}>
          {(control) => {
            const marked = {
              invalid: control['aria-invalid'] === true,
              ...(control['aria-describedby'] !== undefined ? { ariaDescribedBy: control['aria-describedby'] } : {}),
            };
            return kind === 'product' ? (
              <ProductPicker
                mode="select"
                id={control.id}
                value={targetId}
                onChange={pick('product')}
                disabled={disabled}
                {...marked}
              />
            ) : kind === 'category' ? (
              <CategorySelect id={control.id} value={targetId} onChange={pick('category')} clearable {...marked} {...(disabled !== undefined ? { disabled } : {})} />
            ) : (
              <CmsPagePicker id={control.id} value={targetId} onChange={pick('cms_page')} clearable {...marked} {...(disabled !== undefined ? { disabled } : {})} />
            );
          }}
        </FormField>
      ) : null}

      {pending ? (
        <p id={pendingId} className="text-sm text-muted-foreground">
          {t('directives.canonical.pending')}
        </p>
      ) : null}
    </div>
  );
}

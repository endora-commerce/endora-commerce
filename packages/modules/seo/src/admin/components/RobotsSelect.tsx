import type { ReactNode } from 'react';
import { SEO_PAGE_ROBOTS_TOKENS, type SeoPageRobotsToken } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Badge, FormField, Select } from '@endora-commerce/admin-kit/ui';
import { robotsChoiceKey } from '../lib/directives.js';

/** Where the value in force comes from: this scope, an inherited one, or nowhere. */
export type RobotsSource = 'set' | 'inherited_channel' | 'inherited_global' | 'none';

export interface RobotsSelectProps {
  /** The value stored at this scope; `null` = *Not set* (inherit). */
  value: SeoPageRobotsToken | null;
  onChange: (next: SeoPageRobotsToken | null) => void;
  /** Shown as a badge beside the label. */
  source?: RobotsSource;
  /** Why the last save refused the value: shown on the field, tied to its control. */
  error?: string;
  disabled?: boolean;
  id?: string;
}

const INHERIT = '';

/**
 * `specs/220-page-robots-canonical/` T019 — a page's robots directive: *Not set* and the four
 * choices of *Default robots*, in the same order (FR-001). A native select: five fixed choices, no
 * search (Hick's Law), the platform's own keyboard behaviour (Jakob's Law).
 */
export function RobotsSelect({ value, onChange, source, error, disabled, id }: RobotsSelectProps): ReactNode {
  const t = useTranslation('seo');
  return (
    <FormField
      label={t('directives.robots.label')}
      hint={t('directives.robots.hint')}
      {...(id !== undefined ? { id } : {})}
      {...(error !== undefined ? { error } : {})}
      {...(source !== undefined ? { labelAddon: <Badge variant="outline">{t(`directives.source.${source}`)}</Badge> } : {})}
    >
      <Select
        value={value ?? INHERIT}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          onChange(next === INHERIT ? null : (next as SeoPageRobotsToken));
        }}
      >
        <option value={INHERIT}>{t(robotsChoiceKey(null))}</option>
        {SEO_PAGE_ROBOTS_TOKENS.map((token) => (
          <option key={token} value={token}>
            {t(robotsChoiceKey(token))}
          </option>
        ))}
      </Select>
    </FormField>
  );
}

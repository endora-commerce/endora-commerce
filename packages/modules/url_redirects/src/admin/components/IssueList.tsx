import type { ReactNode } from 'react';
import { AlertTriangle, XCircle } from 'lucide-react';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { URL_REDIRECT_ERROR_CODES, URL_REDIRECT_WARNING_CODES, type UrlRedirectIssue } from '@endora-commerce/contracts';

/**
 * A refusal or a warning of `contracts/admin-api.md` §5, in the reader's language: the sentence of
 * its code from this module's bundle, and for a loop each rule of it by its source and language,
 * in cycle order (`details.sources`, review of #2726 delta, D4).
 */

type Translate = (key: string, params?: Record<string, string | number>) => string;

const ERROR_CODES: ReadonlySet<string> = new Set(URL_REDIRECT_ERROR_CODES);
const WARNING_CODES: ReadonlySet<string> = new Set(URL_REDIRECT_WARNING_CODES);

interface LoopSource {
  readonly source: string;
  readonly languageCode: string | null;
}

/** `details.sources` of a loop refusal, or nothing when it is absent or not that shape. */
export function loopSourcesOf(issue: UrlRedirectIssue): LoopSource[] {
  const raw = issue.details?.['sources'];
  if (!Array.isArray(raw)) return [];
  const out: LoopSource[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { source, languageCode } = entry as { source?: unknown; languageCode?: unknown };
    if (typeof source !== 'string') continue;
    out.push({ source, languageCode: typeof languageCode === 'string' ? languageCode : null });
  }
  return out;
}

/** The refusal an API error carries, when it is one of this module's. */
export function issueOfError(error: unknown): UrlRedirectIssue | null {
  if (!(error instanceof ApiError)) return null;
  const { code, details } = error.envelope.error;
  if (!ERROR_CODES.has(code)) return null;
  return { code, ...(details !== undefined && !Array.isArray(details) ? { details } : {}) };
}

/** The sentence of a refusal: `errors.<CODE>`, or `errors.<CODE>.<token>` when the details name one. */
export function refusalMessage(t: Translate, issue: UrlRedirectIssue): string {
  if (!ERROR_CODES.has(issue.code)) return t('refusal.generic');
  const token = issue.details?.['code'];
  const key = typeof token === 'string' && /^[a-z_]+$/.test(token) ? `errors.${issue.code}.${token}` : `errors.${issue.code}`;
  const sources = loopSourcesOf(issue);
  const sourceList = sources.map(({ source, languageCode }) => (languageCode === null ? source : `${source} (${languageCode})`)).join(', ');
  return t(key, { sourceList });
}

/** The details a sentence's `{name}`s may name: the plain strings and numbers. */
function sentenceParams(details: UrlRedirectIssue['details']): Record<string, string | number> {
  const params: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(details ?? {})) {
    if (typeof value === 'string' || typeof value === 'number') params[name] = value;
  }
  return params;
}

/** The sentence of a warning: `warnings.<CODE>`, its `{name}`s filled from the details (T153). */
export function warningMessage(t: Translate, issue: UrlRedirectIssue): string {
  return WARNING_CODES.has(issue.code) ? t(`warnings.${issue.code}`, sentenceParams(issue.details)) : issue.code;
}

/** Each rule of a loop by its source, followed by its language when it has one. */
function LoopSources({ issue }: { readonly issue: UrlRedirectIssue }): ReactNode {
  const t = useTranslation('url_redirects');
  const sources = loopSourcesOf(issue);
  if (sources.length === 0) return null;
  return (
    <ol aria-label={t('refusal.loopSources')} className="mt-1 list-decimal space-y-0.5 pl-5">
      {sources.map(({ source, languageCode }, index) => (
        // A source may repeat across languages, so the position keys the entry.
        <li key={`${index}:${source}`}>
          <code className="font-mono text-xs">{source}</code>
          {languageCode === null ? null : (
            <>
              {' '}
              <span className="text-muted-foreground">{languageCode}</span>
            </>
          )}
        </li>
      ))}
    </ol>
  );
}

/**
 * One refusal: its sentence and, for a loop, its rules. `prefixed` reads "Blocks saving:" before
 * it, visually hidden, where it sits beside warnings that only the icon and colour tell apart.
 */
export function RefusalItem({ issue, prefixed = false }: { readonly issue: UrlRedirectIssue; readonly prefixed?: boolean }): ReactNode {
  const t = useTranslation('url_redirects');
  return (
    <div className="flex gap-2 text-sm text-destructive">
      <XCircle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
      <div>
        <p>
          {prefixed ? <span className="sr-only">{`${t('issue.refusalPrefix')} `}</span> : null}
          <span>{refusalMessage(t, issue)}</span>
        </p>
        {issue.code === 'URL_REDIRECT_LOOP' ? <LoopSources issue={issue} /> : null}
      </div>
    </div>
  );
}

/**
 * The refusals and warnings of a check, refusals first. Each says in text, visually hidden,
 * whether it blocks saving or only warns (designer review M2): the icon and the colour are not
 * read out.
 */
export function IssueList({
  refusals,
  warnings,
}: {
  readonly refusals: readonly UrlRedirectIssue[];
  readonly warnings: readonly UrlRedirectIssue[];
}): ReactNode {
  const t = useTranslation('url_redirects');
  if (refusals.length === 0 && warnings.length === 0) return null;
  return (
    <ul className="space-y-2">
      {refusals.map((issue, index) => (
        <li key={`r${index}`}>
          <RefusalItem issue={issue} prefixed />
        </li>
      ))}
      {warnings.map((issue, index) => (
        <li key={`w${index}`} className="flex gap-2 text-sm text-[var(--warn-soft-fg)]">
          <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
          <p>
            <span className="sr-only">{`${t('issue.warningPrefix')} `}</span>
            <span>{warningMessage(t, issue)}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}

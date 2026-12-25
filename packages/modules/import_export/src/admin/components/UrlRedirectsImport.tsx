import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Checkbox, Label } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { RowReportImport } from './RowReportImport.js';

/** Where an applied import is undone. */
const IMPORTS_SCREEN = '/url-redirects/imports';

/**
 * The URL redirects import (`specs/213-url-redirects/contracts/csv-format.md`, T081): checked first,
 * then applied ({@link RowReportImport}). Flattening chains is the operator's choice and is sent with
 * both requests. An applied import is undone on `url_redirects`' Imports screen, which the result
 * links to.
 */
export function UrlRedirectsImport(): ReactNode {
  const t = useTranslation('import_export');
  const flattenId = useId();
  const [flattenChains, setFlattenChains] = useState(false);
  return (
    <RowReportImport
      entity="url-redirects"
      messages="urlRedirects"
      counts={['created', 'updated', 'unchanged', 'deleted', 'skipped', 'refused']}
      params={flattenChains ? { flattenChains: 'true' } : {}}
      hint={`${t('urlRedirects.flattenChainsHint')} ${t('urlRedirects.targetTypeHint')}`}
      options={({ busy, reset }) => (
        <div className="flex items-center gap-2">
          <Checkbox
            id={flattenId}
            checked={flattenChains}
            disabled={busy}
            onChange={(event): void => {
              setFlattenChains(event.target.checked);
              reset();
            }}
          />
          <Label htmlFor={flattenId}>{t('urlRedirects.flattenChains')}</Label>
        </div>
      )}
      appliedNote={(report) =>
        report.importId !== undefined ? (
          <p className="text-sm">
            <Link to={IMPORTS_SCREEN} className="text-primary hover:underline">
              {t('urlRedirects.openImports')}
            </Link>
          </p>
        ) : null
      }
    />
  );
}

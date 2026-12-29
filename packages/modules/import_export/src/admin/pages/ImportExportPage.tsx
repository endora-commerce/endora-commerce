import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { Download, Upload } from 'lucide-react';
import type { BulkImportWarning, ImportProfile } from '@endora-commerce/contracts';
import { ApiError, apiBaseUrl, apiClient, useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  PageHeader,
  InlineStatus,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { issueMessage, listProductProfiles } from '../components/import-profiles-api.js';
import { ImportProfilesSection, type ImportProfilesSectionHandle } from '../components/ImportProfilesSection.js';
import { ImportWarningsList, RefusedCellsTable, RowErrorsTable, type RefusedCell } from '../components/ImportReportLists.js';
import { importOutcome } from '../lib/import-report.js';
import { ProductsExport } from '../components/ProductsExport.js';
import { ProductsImport, type ProductsImportProps } from '../components/ProductsImport.js';
import { RowReportImport } from '../components/RowReportImport.js';
import { UrlRedirectsImport } from '../components/UrlRedirectsImport.js';
import { SeoMetaImport } from '../components/SeoMetaImport.js';

/**
 * Entities whose import is a step flow of its own — a dry run first, then "Apply" — rather than
 * the one-step upload: products (feature 174), URL redirects (spec 213), product reviews (spec 215),
 * filter landing pages (spec 218) and the SEO metadata sheet (spec 216).
 */
const STEPPED_IMPORTS: ReadonlySet<string> = new Set(['products', 'url-redirects', 'product-reviews', 'filter-landing-pages', 'seo-meta']);

/**
 * The import/export centre — the first admin screen that lives in the module
 * that owns it (feature 091, Phase 2).
 *
 * Two things about it are the point of this file existing here rather than in
 * `admin/src/modules/import_export/`:
 *
 *   * every specifier above is a **bare** one. `@/…` is a tsconfig and Vite
 *     alias of the admin application; a package resolves it to nothing, which
 *     is why `check:admin-surface` reports one as an `aliased-reach`
 *     (`contracts/admin-contribution.md` R4).
 *   * the strings resolve in **this module's** i18n namespace, out of
 *     `packages/modules/import_export/i18n/`, which the platform's own boot
 *     reconciler installs. They were in the shared `_i18n` `core` bundle, one
 *     of the four shared files §1.1 measures 11 of the last 12 modules editing.
 */

/**
 * One entity the server offers, as `GET /admin/import-export/entities` answers.
 *
 * Feature 075 / D-74 — this list used to be a literal array of five slugs here,
 * which meant an operator who switched `inventory` off was still shown a Stock
 * import (Principle XVII rule 5: a module that is off contributes no surface).
 * The server derives it from the effective state of the modules that own the
 * rows, and the screen renders whatever comes back.
 */
interface EntityConfig {
  name: string;
  exportHeader: string[];
  /** `null` when the entity is export-only. */
  importHeader: string[] | null;
  /**
   * Whether this operator's role holds the code the export and the import are
   * gated by. The server lists an entity only when one of the two is true, and
   * the card renders only the controls the role may use — never a button that
   * answers 403.
   */
  canExport: boolean;
  canImport: boolean;
}

export default function ImportExportPage(): ReactNode {
  const t = useTranslation('import_export');
  const [entities, setEntities] = useState<EntityConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiClient.get<{ data: { entities: EntityConfig[] } }>(
        '/api/v1/admin/import-export/entities',
      );
      setEntities(res.data.entities);
    } catch (err) {
      setLoadError(
        err instanceof ApiError ? err.envelope.error.message : t('error.load'),
      );
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  // Feature 174 (`contracts/import-profiles-and-csv.md` §4) — the profiles the products import
  // requires. Every profile route is gated `catalog:write`, so an operator without it neither
  // sees the section nor asks for the list.
  const canManageProfiles = useAuth().hasPermission('catalog:write');
  const [profiles, setProfiles] = useState<ImportProfile[]>([]);
  const [profilesLoading, setProfilesLoading] = useState(canManageProfiles);
  const [profilesError, setProfilesError] = useState(false);

  const loadProfiles = useCallback(async (): Promise<void> => {
    setProfilesLoading(true);
    setProfilesError(false);
    try {
      setProfiles(await listProductProfiles());
    } catch {
      setProfilesError(true);
    } finally {
      setProfilesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (canManageProfiles) void loadProfiles();
  }, [canManageProfiles, loadProfiles]);

  // Issue #1528 (Proximity): the products import reaches the profiles section, which sits below
  // every entity card, collapsed, through these two.
  const profilesSection = useRef<ImportProfilesSectionHandle>(null);
  const profileLinks: ProfileLinks | undefined = canManageProfiles
    ? {
        profilesError,
        onRetryProfiles: (): void => {
          void loadProfiles();
        },
        onManageProfiles: (): void => profilesSection.current?.reveal(),
        onCreateProfile: (): void => profilesSection.current?.create(),
      }
    : undefined;

  return (
    <>
      <PageHeader
        title={t('page.title')}
        description={t('page.description')}
        help={t('page.help')}
      />
      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : null}
      {loading ? (
        <p className="text-sm text-muted-foreground">{t('loading')}</p>
      ) : null}
      {!loading && !loadError && entities.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      ) : null}
      <div className="space-y-4">
        {entities.map((entity) => (
          <EntityCard
            key={entity.name}
            entity={entity}
            profiles={profiles}
            profilesLoading={profilesLoading}
            profileLinks={profileLinks}
          />
        ))}
        {canManageProfiles ? (
          <ImportProfilesSection
            ref={profilesSection}
            profiles={profiles}
            loading={profilesLoading}
            loadError={profilesError}
            onChanged={(): void => {
              void loadProfiles();
            }}
          />
        ) : null}
      </div>
    </>
  );
}

/**
 * What a one-step import answers (`ImportReport` of the service): the count, the rows that rolled
 * the file back, and — `specs/214-category-url-keys/` — the cells refused while the rest of their
 * row applied and the run's warnings. Every list is optional but `errors`: an entity that has none
 * of them leaves them out.
 */
interface OneStepImportReport {
  imported: number;
  // `code` — a refused row's code, worded by `rowErrorReason` when it has a sentence (the stock file, issue #3792).
  errors: Array<{ rowNumber: number; reason: string; code?: string }>;
  fieldErrors?: RefusedCell[];
  warnings?: BulkImportWarning[];
}

type ProfileLinks = Pick<
  ProductsImportProps,
  'profilesError' | 'onRetryProfiles' | 'onManageProfiles' | 'onCreateProfile'
>;

function EntityCard({
  entity,
  profiles,
  profilesLoading,
  profileLinks,
}: {
  entity: EntityConfig;
  profiles: ImportProfile[];
  profilesLoading: boolean;
  profileLinks: ProfileLinks | undefined;
}): ReactNode {
  const t = useTranslation('import_export');
  // Spec 216 (FR-040) — the products export's column choice exists only while `seo` is present.
  const seoPresent = useModulePresence().isPresent('seo');
  const [importing, setImporting] = useState(false);
  // A whole-file success is the result of the action: it goes beside the trigger (DEC-12 a). A
  // rolled-back file is a refusal and stays a warning banner, with its row errors. Every outcome is
  // announced once, by the status region mounted before it had text: for a rolled-back file it
  // carries the banner's sentence unseen, and the banner announces nothing.
  const status = useInlineStatus();
  const { show: showStatus, clear: clearStatus } = status;
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [report, setReport] = useState<OneStepImportReport | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const onFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;

      setImporting(true);
      clearStatus();
      setImportMessage(null);
      setReport(null);
      setImportError(null);
      try {
        // The file itself, sent as its bytes (spec 216): the server's strict UTF-8 decode sees what the
        // file holds, so a Windows-1250 file is refused with its row rather than read here lossily.
        const res = await apiClient.post<{ data: OneStepImportReport }>(`/api/v1/admin/import/${entity.name}`, file, {
          headers: { 'Content-Type': 'text/csv' },
        });
        const data = res.data;
        const warnings = data.warnings?.length ?? 0;
        // Spec 214 — the sentence beside the trigger says which of the four outcomes this was; the
        // lists below it say which rows.
        switch (importOutcome(data)) {
          case 'rolledBack': {
            const message = t('rolledBack', { count: data.errors.length });
            setImportMessage(message);
            showStatus(message, 'warning');
            break;
          }
          case 'rowsRefused':
            showStatus(t('importedRowsRefused', { count: data.imported, refused: data.errors.length }), 'warning');
            break;
          case 'partial':
            showStatus(t('importedPartial', { count: data.imported, refused: data.fieldErrors?.length ?? 0 }), 'warning');
            break;
          case 'empty':
            showStatus(t('importedNone'), 'info');
            break;
          case 'imported':
            showStatus(warnings > 0 ? t('importedWithWarnings', { count: data.imported, warnings }) : t('imported', { count: data.imported }));
            break;
        }
        setReport(data);
      } catch (err) {
        // Spec 216 — a refusal this module words itself (a file that is not UTF-8), else the server's sentence.
        setImportError(issueMessage(err, t) ?? (err instanceof ApiError ? err.envelope.error.message : t('error.import')));
      } finally {
        setImporting(false);
      }
    },
    [entity.name, t, showStatus, clearStatus],
  );

  const exportHref = `${apiBaseUrl}/api/v1/admin/export/${entity.name}.csv`;

  // Issue #3130 — `/import-export#<entity>` opens the centre at that entity's card. The router does not
  // scroll to a fragment, so the card does, once, and takes focus for a keyboard or screen-reader user.
  const { hash } = useLocation();
  const cardRef = useRef<HTMLDivElement>(null);
  const addressed = hash === `#${entity.name}`;
  useEffect(() => {
    if (!addressed) return;
    // `scrollIntoView` is absent from some non-browser DOMs (jsdom).
    if (typeof cardRef.current?.scrollIntoView === 'function') cardRef.current.scrollIntoView({ block: 'start' });
    cardRef.current?.focus({ preventScroll: true });
  }, [addressed]);

  return (
    <Card ref={cardRef} id={entity.name} tabIndex={-1} className="scroll-mt-4 focus:outline-none" data-entity={entity.name}>
      <CardHeader>
        {/* The label is a translation of the slug the server named; an entity
            with no key of its own renders the raw key rather than disappearing. */}
        <CardTitle>{t(`entity.${entity.name}`)}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {entity.canExport && entity.name === 'products' && seoPresent ? (
            <ProductsExport path={`/api/v1/admin/export/${entity.name}.csv`} />
          ) : entity.canExport ? (
            <Button asChild variant="outline" size="sm">
              <a href={exportHref} download>
                <Download />
                {t('exportCsv')}
              </a>
            </Button>
          ) : null}
          {entity.importHeader === null ? (
            <span className="text-xs text-muted-foreground">
              {t('importNotSupported')}
            </span>
          ) : entity.canImport && !STEPPED_IMPORTS.has(entity.name) ? (
            <Button
              asChild
              size="sm"
              disabled={importing}
              className={importing ? 'cursor-wait opacity-70' : 'cursor-pointer'}
            >
              <label className="relative">
                <Upload />
                {importing ? t('uploading') : t('importCsv')}
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e): void => {
                    void onFileChange(e);
                  }}
                  disabled={importing}
                  className="absolute inset-0 cursor-[inherit] opacity-0"
                />
              </label>
            </Button>
          ) : null}
          {/* Mounted before it has text, so the result is announced (WCAG 2.2 SC 4.1.3). */}
          <InlineStatus {...status.props} visuallyHidden={importMessage !== null} data-testid="entity-import-status" />
        </div>

        {/* Issue #3558 — else an operator who compares the file with the variants takes the rest for lost. */}
        {entity.name === 'stock' && entity.canExport ? (
          <p className="text-xs text-muted-foreground">{t('stock.exportNote')}</p>
        ) : null}
        {/* Issue #3792 — the optional column the required list below does not show. */}
        {entity.name === 'stock' && entity.canImport ? (
          <p className="text-xs text-muted-foreground">{t('stock.warehouseNote')}</p>
        ) : null}

        {/* Feature 174 — products import through a required profile and a dry run first. */}
        {entity.name === 'products' && entity.importHeader && entity.canImport ? (
          <ProductsImport profiles={profiles} profilesLoading={profilesLoading} {...profileLinks} />
        ) : null}

        {/* Spec 213 — URL redirects: checked first; a refused row does not stop the run. */}
        {entity.name === 'url-redirects' && entity.importHeader && entity.canImport ? <UrlRedirectsImport /> : null}
        {entity.name === 'product-reviews' && entity.importHeader && entity.canImport ? (
          <RowReportImport entity={entity.name} messages="productReviews" counts={['created', 'unchanged', 'refused']} hint={t('productReviews.hint')} />
        ) : null}
        {entity.name === 'filter-landing-pages' && entity.importHeader && entity.canImport ? (
          <RowReportImport entity={entity.name} messages="filterLandingPages" counts={['created', 'updated', 'unchanged', 'refused']} hint={t('filterLandingPages.hint')} />
        ) : null}

        {/* Spec 216 — the SEO metadata sheet: checked first; refused rows and cells are left out. Its
            export is the plain download above: one file, no column choice (`seo-meta-sheet.md` §8). */}
        {entity.name === 'seo-meta' && entity.importHeader && entity.canImport ? <SeoMetaImport /> : null}

        {entity.importHeader && entity.canImport ? (
          <p className="text-xs text-muted-foreground">
            {t('requiredHeader')}{' '}
            {/* The columns the server requires, not a copy of them kept here. */}
            <code className="rounded bg-muted px-1 font-mono">
              {entity.importHeader.join(', ')}
            </code>
          </p>
        ) : null}

        {importError ? (
          <Alert variant="destructive">
            <AlertDescription>{importError}</AlertDescription>
          </Alert>
        ) : null}
        {importMessage ? (
          <Alert variant="warning" live="off">
            <AlertDescription>{importMessage}</AlertDescription>
          </Alert>
        ) : null}
        {report !== null ? <RowErrorsTable errors={report.errors} /> : null}
        {report !== null ? <RefusedCellsTable fieldErrors={report.fieldErrors ?? []} /> : null}
        {report !== null ? <ImportWarningsList warnings={report.warnings ?? []} /> : null}
      </CardContent>
    </Card>
  );
}

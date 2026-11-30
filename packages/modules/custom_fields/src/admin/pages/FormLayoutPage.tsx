import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { LayoutList } from 'lucide-react';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { ListPage, ResponsiveTable, type ListPageLoad, type ResponsiveColumn } from '@endora-commerce/admin-kit/components';
import { Badge, EmptyState } from '@endora-commerce/admin-kit/ui';
import type { FormLayoutListResponse } from '@endora-commerce/contracts';
import { formLayoutClient } from '../api/form-layout-client.js';
import { formName } from '../lib/form-layout-labels.js';
import { formLayoutPath } from '../lib/routes.js';

type FormRow = FormLayoutListResponse['forms'][number];

/**
 * `/custom-fields/forms` — every declared form the operator layer can adjust
 * (`specs/193-admin-form-extensions/` FR-096, `operator-form-layout.md` §6).
 * A form is named by its record and its form ("Organization: edit"); a form
 * whose module is switched off is listed, with its changes kept (FR-098).
 * Read under `custom_fields:read`; the editor offers writes only under
 * `custom_fields:forms`.
 */
export function FormLayoutPage(): ReactNode {
  const t = useTranslation('custom_fields');
  const [forms, setForms] = useState<FormRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const sequence = useRef(0);
  const tRef = useRef(t);
  tRef.current = t;

  const load = useCallback(async (): Promise<void> => {
    const current = ++sequence.current;
    setReading(true);
    setError(null);
    try {
      const response = await formLayoutClient.list();
      if (current === sequence.current) setForms(response.forms);
    } catch (err) {
      if (current === sequence.current) setError(err instanceof ApiError ? err.envelope.error.message : tRef.current('formLayout.list.error'));
    } finally {
      if (current === sequence.current) setReading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const columns: ResponsiveColumn<FormRow>[] = [
    {
      id: 'form',
      header: t('formLayout.list.column.form'),
      primary: true,
      render: (row) => (
        <Link to={formLayoutPath(row.id)} className="font-medium underline-offset-4 hover:underline">
          {formName(t, row.id, row.fieldSet)}
        </Link>
      ),
      meta: (row) => <span className="font-mono text-xs text-muted-foreground">{row.id}</span>,
    },
    {
      id: 'changes',
      header: t('formLayout.list.column.changes'),
      render: (row) => <span className="tabular-nums">{row.overrideCount}</span>,
    },
    {
      id: 'status',
      header: t('formLayout.list.column.status'),
      render: (row) =>
        row.ownerPresent ? (
          <Badge variant="outline">{t('formLayout.list.ownerPresent')}</Badge>
        ) : (
          <Badge variant="warning">{t('formLayout.list.ownerAbsent')}</Badge>
        ),
    },
  ];

  const loadState: ListPageLoad = error !== null ? { kind: 'error', message: error } : forms === null ? { kind: 'loading' } : { kind: 'ready' };

  return (
    <ListPage
      title={t('formLayout.title')}
      description={t('formLayout.description')}
      count={forms === null ? undefined : t('formLayout.list.count', { count: forms.length })}
      load={loadState}
      busy={reading && forms !== null}
      onRetry={(): void => void load()}
      // The forms are the composition's, a short bounded list: there is nothing to page.
      pagination={null}
    >
      <ResponsiveTable
        label={t('formLayout.list.table')}
        data={forms ?? []}
        columns={columns}
        keyExtractor={(row) => row.id}
        emptyState={<EmptyState icon={<LayoutList size={20} />} title={t('formLayout.list.empty')} />}
      />
    </ListPage>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default FormLayoutPage;

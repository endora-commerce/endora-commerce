import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Eye, Pencil, Trash2, X } from 'lucide-react';
import { ApiError, useAuth, useFocusFirstInvalid } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, Card, CardContent, CardHeader, CardTitle, Input, Label, PageHeader } from '@endora-commerce/admin-kit/ui';
import { RuleBuilder, useConfirmDialog } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import type { PromotionRule, PromotionRuleRecord } from '@endora-commerce/contracts';
import { promotionRulesClient } from '../api/promotions-client.js';
import { useRuleFields } from '../lib/use-rule-fields.js';

/**
 * Feature 045 (US6) — standalone named-rule library. Build a rule with the
 * shared RuleBuilder, save it by name, and reuse it across promotions. Existing
 * rules can be loaded back into the builder to edit and re-save in place.
 */
export const PromotionRulesPage = (): ReactNode => {
  const t = useTranslation('core');
  const tp = useTranslation('promotions');
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('promotions:write');
  const canDelete = hasPermission('promotions:delete');
  const [rows, setRows] = useState<PromotionRuleRecord[]>([]);
  const [name, setName] = useState('');
  const [rule, setRule] = useState<PromotionRule>({ kind: 'all' });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const ruleFields = useRuleFields(rule);
  /** Issue #3808 — a condition holds values that must not be saved. */
  const ruleInvalid = useRef(false);
  const { containerRef, refuse } = useFocusFirstInvalid<HTMLDivElement>();
  const [error, setError] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirmDialog();

  const refresh = useCallback(() => {
    void promotionRulesClient.list().then(setRows).catch(() => setRows([]));
  }, []);
  useEffect(() => refresh(), [refresh]);

  const resetForm = (): void => {
    setEditingId(null);
    setName('');
    setRule({ kind: 'all' });
    setDescription(null);
  };

  const startEdit = (r: PromotionRuleRecord): void => {
    setEditingId(r.id);
    setName(r.name);
    setRule(r.definition);
    setDescription(r.description);
    setError(null);
  };

  const save = async (): Promise<void> => {
    if (ruleInvalid.current) {
      setError(t('ruleBuilder.values.invalid'));
      refuse();
      return;
    }
    setError(null);
    try {
      const payload = { name: name.trim(), description, definition: rule };
      if (editingId) {
        await promotionRulesClient.update(editingId, payload);
      } else {
        await promotionRulesClient.create(payload);
      }
      resetForm();
      refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.envelope.error.message : t('promotions.error.save'));
    }
  };

  // A rule's removal asks first (WCAG 3.3.4): it is one quiet icon on the row, and a
  // mis-click on it must not cost the operator a rule they built.
  const remove = async (r: PromotionRuleRecord): Promise<void> => {
    setError(null);
    const ok = await confirm({
      message: t('promotionRules.deleteConfirm', { name: r.name }),
      confirmLabel: t('common.action.delete'),
      destructive: true,
      action: () => promotionRulesClient.remove(r.id),
      describeError: (e) => (e instanceof ApiError ? e.envelope.error.message : t('promotions.error.delete')),
    });
    if (!ok) return;
    if (editingId === r.id) resetForm();
    refresh();
  };

  return (
    <>
      <PageHeader title={t('promotionRules.page.title')} description={t('promotionRules.page.description')} />
      {error ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {canWrite ? null : (
        <Alert className="mb-4">
          <AlertDescription>{tp('readOnly.rules')}</AlertDescription>
        </Alert>
      )}
      {/* A role that may only read opens a saved rule here to look at it. */}
      {canWrite || editingId ? (
      <Card className="mb-4">
        <CardHeader>
          <CardTitle>
            {!canWrite ? name : editingId ? t('common.action.edit') : t('promotionRules.create.title')}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <fieldset disabled={!canWrite} className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="ruleName">{t('promotionRules.field.name')}</Label>
            <Input id="ruleName" value={name} onChange={(e) => setName(e.target.value)} className="w-72" />
          </div>
          <div ref={containerRef}>
            <RuleBuilder
              value={rule}
              onChange={setRule}
              onInvalidChange={(invalid) => {
                ruleInvalid.current = invalid;
              }}
              {...ruleFields}
            />
          </div>
          </fieldset>
          <div className="flex gap-2">
            {canWrite ? (
              <Button type="button" disabled={name.trim() === ''} onClick={() => void save()}>
                {editingId ? t('common.action.save') : t('promotionRules.create.save')}
              </Button>
            ) : null}
            {editingId ? (
              <Button type="button" variant="outline" onClick={resetForm}>
                <X /> {canWrite ? t('common.action.cancel') : t('common.action.close')}
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>
      ) : null}

      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('promotionRules.empty')}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {rows.map((r) => (
                <li key={r.id} className="flex items-center justify-between border-b border-line pb-2">
                  <span className="font-medium">{r.name}</span>
                  <div className="flex gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => startEdit(r)}>
                      {canWrite ? <Pencil /> : <Eye />} {canWrite ? t('common.action.edit') : tp('readOnly.view')}
                    </Button>
                    {/* DS-07 (#1441): a row's removal is a ghost icon in the destructive tone,
                        named after its row, never a filled red button — the builder's Save
                        stays the one filled action on the screen (Von Restorff). */}
                    {canDelete ? <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="text-destructive hover:text-destructive max-lg:h-11 max-lg:w-11"
                      aria-label={t('promotionRules.action.deleteNamed', { name: r.name })}
                      title={t('promotionRules.action.deleteNamed', { name: r.name })}
                      onClick={() => void remove(r)}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button> : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {confirmDialog}
    </>
  );
};

/**
 * The default export the route declaration's dynamic-import factory takes
 * (`contracts/admin-contribution.md` R6). The named export is kept because the
 * screen is also the subject of this module's own admin tests.
 */
export default PromotionRulesPage;

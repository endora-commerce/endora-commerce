import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { CmsFooterPageChoice, CmsFooterPagesAdminRead } from '@endora-commerce/contracts';
import { SalesChannelPicker, UnsavedChangesHint, useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { ApiError, useAuth } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  EditorSection,
  InlineStatus,
  Label,
  PageHeader,
  SaveButtonGroup,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { cmsClient } from '../api/cms-client.js';
import { FooterPageList } from '../components/FooterPageList.js';

type Draft = Pick<CmsFooterPagesAdminRead, 'support' | 'legal'>;

const idsOf = (pages: readonly CmsFooterPageChoice[]): string[] => pages.map(({ id }) => id);
const keyOf = ({ support, legal }: Draft): string => JSON.stringify([support && idsOf(support), idsOf(legal)]);

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.envelope.error.message;
  return err instanceof Error ? err.message : String(err);
}

/**
 * The CMS pages a sales channel's footer links to (issue #3044). The support group is the storefront's
 * default until the operator chooses pages, none included. The legal group only adds and orders: the
 * terms, the privacy policy and the cookies page stay, and the screen says so beside the list.
 */
export default function FooterPagesPage(): ReactNode {
  const t = useTranslation('cms');
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('cms.write');

  const [channelId, setChannelId] = useState<string | null>(null);
  const [read, setRead] = useState<CmsFooterPagesAdminRead | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const { props: statusProps, show: showStatus, clear: clearStatus } = useInlineStatus();
  // The pages last chosen for support, so switching to the default and back loses none.
  const lastSupport = useRef<CmsFooterPageChoice[]>([]);
  // Only the latest read may land.
  const requestRef = useRef(0);

  const accept = useCallback((next: CmsFooterPagesAdminRead): void => {
    setRead(next);
    setDraft({ support: next.support, legal: next.legal });
    lastSupport.current = next.support ?? [];
  }, []);

  const load = useCallback(
    async (salesChannelId: string | null): Promise<void> => {
      const request = ++requestRef.current;
      setLoadError(null);
      setRead(null);
      setDraft(null);
      setLoading(salesChannelId !== null);
      if (salesChannelId === null) return;
      try {
        const next = await cmsClient.getFooterPages(salesChannelId);
        if (request === requestRef.current) accept(next);
      } catch (err) {
        if (request === requestRef.current) setLoadError(errorMessage(err));
      } finally {
        if (request === requestRef.current) setLoading(false);
      }
    },
    [accept],
  );

  useEffect(() => {
    void load(channelId);
  }, [channelId, load]);

  const dirty = canEdit && read !== null && draft !== null && keyOf(draft) !== keyOf(read);

  const edit = (change: Partial<Draft>): void => {
    clearStatus();
    if (change.support) lastSupport.current = change.support;
    setDraft((current) => current && { ...current, ...change });
  };

  const save = async (): Promise<boolean> => {
    if (!read || !draft || !canEdit) return false;
    setSaveError(null);
    clearStatus();
    setSaving(true);
    try {
      accept(
        await cmsClient.putFooterPages(read.salesChannelId, {
          support: draft.support && idsOf(draft.support),
          legal: idsOf(draft.legal),
          expectedVersion: read.version,
        }),
      );
      showStatus(t('footerPages.saved'));
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setSaveError(t('footerPages.conflict'));
        await load(channelId);
      } else {
        setSaveError(t('footerPages.saveFailed', { message: errorMessage(err) }));
      }
      return false;
    } finally {
      setSaving(false);
    }
  };

  const guard = useUnsavedChangesGuard({ dirty, onSave: save });
  const chosenIds = useMemo(() => (draft ? idsOf([...(draft.support ?? []), ...draft.legal]) : []), [draft]);
  const listDisabled = !canEdit || saving;

  return (
    <div className="b2b-page space-y-4">
      <PageHeader
        title={t('footerPages.title')}
        actions={
          canEdit ? (
            <div className="flex flex-wrap items-center gap-3">
              <UnsavedChangesHint dirty={dirty} />
              <InlineStatus {...statusProps} />
              <SaveButtonGroup
                onSave={async (): Promise<void> => {
                  await save();
                }}
                onSaveAndExit={async (): Promise<void> => {
                  if (await save()) navigate('/cms/pages');
                }}
                saving={saving}
                disabled={!draft}
                saveLabel={t('common.save')}
                savingLabel={t('common.saving')}
                saveAndExitLabel={t('common.saveAndExit')}
              />
            </div>
          ) : null
        }
      />

      {canEdit ? null : (
        <Alert>
          <AlertDescription>{t('footerPages.readOnly')}</AlertDescription>
        </Alert>
      )}
      {saveError ? (
        <Alert variant="destructive">
          <AlertDescription>{saveError}</AlertDescription>
        </Alert>
      ) : null}
      {/* Mounted before it has text, so the change is announced (WCAG 4.1.3). */}
      <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
        {loading ? t('footerPages.loading') : ''}
      </p>
      {loadError ? (
        <Alert variant="destructive">
          <AlertTitle>{t('footerPages.loadFailed')}</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>{loadError}</p>
            <Button type="button" variant="outline" size="sm" onClick={(): void => void load(channelId)}>
              {t('footerPages.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardContent className="space-y-(--section-gap)">
          <div className="max-w-md space-y-1.5">
            <Label htmlFor="footer-pages-channel">{t('footerPages.channel')}</Label>
            <SalesChannelPicker
              id="footer-pages-channel"
              value={channelId}
              // A save answers for the channel it was sent for.
              disabled={saving}
              onChange={(next): void => {
                guard.confirm(() => {
                  setSaveError(null);
                  clearStatus();
                  setChannelId(next);
                });
              }}
              clearable={false}
              placeholder={t('footerPages.channelPlaceholder')}
              emptyMessage={t('footerPages.noChannels')}
              ariaLabel={t('footerPages.channel')}
            />
            <p className="text-xs text-muted-foreground">{t('footerPages.channelHint')}</p>
          </div>

          {draft && read ? (
            <>
              <div className="max-w-2xl space-y-1 text-sm text-muted-foreground">
                <p>{t('footerPages.fixed')}</p>
                <p>{t('footerPages.hint')}</p>
              </div>
              <EditorSection title={t('footerPages.support')} contentClassName="space-y-4">
                <fieldset className="space-y-2" disabled={listDisabled}>
                  <legend className="sr-only">{t('footerPages.support.mode')}</legend>
                  {(['default', 'chosen'] as const).map((mode) => (
                    <div key={mode} className="flex items-start gap-2 text-sm">
                      <input
                        id={`footer-support-${mode}`}
                        type="radio"
                        name="footer-support"
                        className="mt-1"
                        checked={(draft.support === null) === (mode === 'default')}
                        aria-describedby={`footer-support-${mode}-hint`}
                        onChange={(): void => edit({ support: mode === 'default' ? null : freeOf(lastSupport.current, draft.legal) })}
                      />
                      <div>
                        <label htmlFor={`footer-support-${mode}`}>{t(`footerPages.support.${mode}`)}</label>
                        <p id={`footer-support-${mode}-hint`} className="text-xs text-muted-foreground">
                          {t(`footerPages.support.${mode}Hint`)}
                        </p>
                      </div>
                    </div>
                  ))}
                </fieldset>
                {draft.support === null ? null : (
                  <FooterPageList
                    group={t('footerPages.support')}
                    pages={draft.support}
                    salesChannelId={read.salesChannelId}
                    excludeIds={chosenIds}
                    disabled={listDisabled}
                    onChange={(support): void => edit({ support })}
                  />
                )}
              </EditorSection>
              <EditorSection title={t('footerPages.legal')} contentClassName="space-y-4">
                <p className="max-w-2xl text-sm">{t('footerPages.legal.fixed')}</p>
                <FooterPageList
                  group={t('footerPages.legal')}
                  pages={draft.legal}
                  salesChannelId={read.salesChannelId}
                  excludeIds={chosenIds}
                  disabled={listDisabled}
                  onChange={(legal): void => edit({ legal })}
                />
              </EditorSection>
            </>
          ) : null}
        </CardContent>
      </Card>
      {guard.dialog}
    </div>
  );
}

/** `pages` without those already in the other group: a page has one place in the footer. */
function freeOf(pages: readonly CmsFooterPageChoice[], other: readonly CmsFooterPageChoice[]): CmsFooterPageChoice[] {
  const taken = new Set(idsOf(other));
  return pages.filter(({ id }) => !taken.has(id));
}

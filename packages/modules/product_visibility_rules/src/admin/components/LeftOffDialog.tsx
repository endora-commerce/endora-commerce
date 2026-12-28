import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { WebsiteRuleLeftOffResponse } from '@endora-commerce/contracts';
import { ModalDialog, PaginationFooter } from '@endora-commerce/admin-kit/components';
import { formatDateTime, type PageSizeOption } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Button, DetailSkeleton } from '@endora-commerce/admin-kit/ui';
import { productVisibilityClient } from '../api.js';

type LeftOff = WebsiteRuleLeftOffResponse['items'][number];

const FIRST_PAGE_SIZE = 20;

/** The product editor at its URL key, on the level the key is taken at; `null` — the whole channel. */
function urlKeyAddress(productId: string, salesChannelId: string, languageCode: string | null): string {
  const search = new URLSearchParams({ scope: languageCode === null ? 'channel' : 'cl', channel: salesChannelId, field: 'urlKey' });
  if (languageCode !== null) search.set('language', languageCode);
  return `/catalog/products/${productId}?${search.toString()}`;
}

export interface LeftOffDialogProps {
  readonly salesChannelId: string;
  readonly channelName: string;
  readonly onClose: () => void;
}

/**
 * The products a website rule could not add to a sales channel (issue #3495), each with the URL key
 * another product has there and the way to where it is changed. Those the administrator may not see
 * are counted.
 */
export function LeftOffDialog({ salesChannelId, channelName, onClose }: LeftOffDialogProps): ReactNode {
  const t = useTranslation('product_visibility_rules');
  const { language } = useTranslationContext();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSizeOption>(FIRST_PAGE_SIZE);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<WebsiteRuleLeftOffResponse | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    let live = true;
    setState('loading');
    productVisibilityClient.leftOff(salesChannelId, page, pageSize).then(
      (answer) => {
        if (!live) return;
        setData(answer);
        setState('ready');
      },
      () => {
        if (live) setState('failed');
      },
    );
    return (): void => {
      live = false;
    };
  }, [salesChannelId, page, pageSize, attempt]);

  return (
    <ModalDialog
      title={t('rules.leftOff.title', { channel: channelName })}
      onClose={onClose}
      widthClassName="max-w-2xl"
      footer={
        <Button type="button" variant="outline" onClick={onClose}>
          {t('rules.leftOff.close')}
        </Button>
      }
    >
      <div className="space-y-4" aria-busy={state === 'loading'}>
        <p className="text-sm text-muted-foreground">{t('rules.leftOff.help')}</p>
        {state === 'failed' ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{t('rules.leftOff.error')}</span>
              <Button type="button" size="sm" variant="outline" onClick={(): void => setAttempt((n) => n + 1)}>
                {t('config.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {data === null ? (
          state === 'loading' ? (
            <DetailSkeleton label={t('config.loading')} tabs={false} />
          ) : null
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {data.checkedAt === null ? t('rules.channels.leftOffUnknown') : t('rules.channels.checked', { time: formatDateTime(data.checkedAt, language) })}
            </p>
            {data.checkedAt !== null && data.total === 0 ? <p className="text-sm">{t('rules.leftOff.none')}</p> : null}
            {data.items.length > 0 ? (
              <ul className="divide-y divide-border">
                {data.items.map((item) => (
                  <LeftOffRow key={item.productId} item={item} salesChannelId={salesChannelId} />
                ))}
              </ul>
            ) : null}
            {data.hidden > 0 ? <p className="text-sm text-muted-foreground">{t('rules.leftOff.hidden', { count: data.hidden })}</p> : null}
            {data.total > FIRST_PAGE_SIZE ? (
              <PaginationFooter
                page={page - 1}
                pageSize={pageSize}
                total={data.total}
                onPageSizeChange={(next): void => {
                  setPageSize(next);
                  setPage(1);
                }}
                onPrev={(): void => setPage((p) => Math.max(1, p - 1))}
                onNext={(): void => setPage((p) => p + 1)}
              />
            ) : null}
          </>
        )}
      </div>
    </ModalDialog>
  );
}

function LeftOffRow({ item, salesChannelId }: { readonly item: LeftOff; readonly salesChannelId: string }): ReactNode {
  const t = useTranslation('product_visibility_rules');
  return (
    <li data-left-off-row className="space-y-2 py-3">
      <p className="text-sm">
        <span className="font-medium break-words">{item.name}</span> <span className="text-muted-foreground">{item.sku}</span>
      </p>
      {item.conflicts.length === 0 ? <p className="text-sm text-muted-foreground">{t('rules.leftOff.otherReason')}</p> : null}
      {item.conflicts.map((conflict) => (
        <div key={`${conflict.languageCode ?? ''} ${conflict.key} ${conflict.heldBy?.productId ?? ''}`} className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 text-sm">
            <p>
              <span className="text-muted-foreground">
                {conflict.languageCode === null ? t('rules.leftOff.key') : t('rules.leftOff.keyIn', { language: conflict.languageCode })}{' '}
              </span>
              <span className="break-all">{conflict.key}</span>
            </p>
            <p className="break-words">
              {conflict.heldBy === undefined ? (
                t('rules.leftOff.heldByHidden')
              ) : (
                <>
                  <span className="text-muted-foreground">{t(conflict.former ? 'rules.leftOff.formerOf' : 'rules.leftOff.heldBy')} </span>
                  <Link className="underline underline-offset-4" to={urlKeyAddress(conflict.heldBy.productId, salesChannelId, conflict.heldBy.languageCode)}>
                    {conflict.heldBy.name}
                  </Link>
                </>
              )}
            </p>
            {conflict.former && conflict.heldBy !== undefined ? <p className="text-muted-foreground">{t('rules.leftOff.formerHelp')}</p> : null}
          </div>
          <Button asChild size="sm" variant="outline">
            <Link to={urlKeyAddress(item.productId, salesChannelId, conflict.languageCode)} aria-label={t('rules.leftOff.changeNamed', { name: item.name })}>
              {t('rules.leftOff.change')}
            </Link>
          </Button>
        </div>
      ))}
    </li>
  );
}

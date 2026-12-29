import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { ArrowDown, ArrowUp, GripVertical, X } from 'lucide-react';
import { CMS_FOOTER_PAGES_MAX, type CmsFooterPageChoice } from '@endora-commerce/contracts';
import { CmsPagePicker, ReorderAnnouncer, useReorderList, type ReorderLabels } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Badge, Button } from '@endora-commerce/admin-kit/ui';

/**
 * One ordered group of footer pages (issue #3044): added through the page picker, reordered by drag,
 * by the handle's keys or by Up / Down, and removable. It reports the next list and saves nothing.
 * Removing moves focus to the next row's Remove, else the previous one's, else the list itself.
 */
export function FooterPageList(props: {
  /** The group's visible name; it names the list and its picker. */
  group: string;
  pages: readonly CmsFooterPageChoice[];
  salesChannelId: string;
  /** Pages already chosen in either group. */
  excludeIds: readonly string[];
  disabled: boolean;
  onChange: (pages: CmsFooterPageChoice[]) => void;
}): ReactElement {
  const { group, pages, disabled, onChange } = props;
  const t = useTranslation('cms');
  const instructionsId = useId();
  const [notice, setNotice] = useState('');
  const removeRefs = useRef(new Map<string, HTMLButtonElement>());
  const rootRef = useRef<HTMLDivElement>(null);
  const focusAfterRemove = useRef<number | null>(null);

  const labels = useMemo<ReorderLabels>(
    () => ({
      grabbed: (c) => t('footerPages.reorder.grabbed', { ...c }),
      moving: (c) => t('footerPages.reorder.moving', { ...c }),
      dropped: (c) => t('footerPages.reorder.dropped', { ...c }),
      cancelled: (c) => t('footerPages.reorder.cancelled', { ...c }),
      moved: (c) => t('footerPages.reorder.moved', { ...c }),
      atStart: (c) => t('footerPages.reorder.atStart', { ...c }),
      atEnd: (c) => t('footerPages.reorder.atEnd', { ...c }),
      handle: (c) => t('footerPages.reorder.handle', { ...c }),
      roleDescription: t('footerPages.reorder.roleDescription'),
    }),
    [t],
  );
  const reorder = useReorderList<CmsFooterPageChoice>({
    items: [...pages],
    getId: (page) => page.id,
    getLabel: (page) => page.name,
    onReorder: (next) => onChange([...next]),
    labels,
    disabled,
    instructionsId,
  });

  useEffect(() => {
    if (reorder.announcement !== '') setNotice('');
  }, [reorder.announcement]);

  useLayoutEffect(() => {
    const index = focusAfterRemove.current;
    if (index === null) return;
    focusAfterRemove.current = null;
    const next = pages[index] ?? pages[index - 1];
    (next ? removeRefs.current.get(next.id) : rootRef.current)?.focus();
  }, [pages]);

  return (
    <div ref={rootRef} role="group" aria-label={group} tabIndex={-1} className="max-w-2xl space-y-3 outline-none">
      <ReorderAnnouncer
        message={notice || reorder.announcement}
        instructions={t('footerPages.reorder.instructions')}
        instructionsId={instructionsId}
      />
      {pages.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('footerPages.empty')}</p>
      ) : (
        <ol aria-label={group} className="divide-y rounded-md border">
          {pages.map((page, index) => {
            const position = { name: page.name, position: index + 1, total: pages.length };
            const first = index === 0;
            const last = index === pages.length - 1;
            return (
              <li
                key={page.id}
                {...(disabled ? {} : reorder.getItemProps(page, index))}
                className="flex flex-wrap items-center gap-2 px-2 py-1 text-sm"
              >
                {disabled ? null : (
                  <button
                    {...reorder.getHandleProps(page, index)}
                    className="inline-flex h-8 w-8 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted"
                  >
                    <GripVertical aria-hidden="true" className="h-4 w-4" />
                  </button>
                )}
                <span className="min-w-0 flex-1 break-words">
                  {page.name}
                  {page.linked ? null : (
                    <span className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <Badge variant="outline">{t('footerPages.notLinked')}</Badge>
                      {t('footerPages.notLinkedHint')}
                    </span>
                  )}
                </span>
                {disabled ? null : (
                  <span className="flex shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-disabled={first ? true : undefined}
                      aria-label={t('footerPages.moveUp', position)}
                      onClick={() => (first ? undefined : reorder.moveBy(page.id, -1))}
                    >
                      <ArrowUp aria-hidden="true" className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-disabled={last ? true : undefined}
                      aria-label={t('footerPages.moveDown', position)}
                      onClick={() => (last ? undefined : reorder.moveBy(page.id, 1))}
                    >
                      <ArrowDown aria-hidden="true" className="h-4 w-4" />
                    </Button>
                    <Button
                      ref={(element: HTMLButtonElement | null): void => {
                        if (element) removeRefs.current.set(page.id, element);
                        else removeRefs.current.delete(page.id);
                      }}
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={t('footerPages.remove', position)}
                      onClick={() => {
                        focusAfterRemove.current = index;
                        setNotice(t('footerPages.removed', { name: page.name }));
                        onChange(pages.filter(({ id }) => id !== page.id));
                      }}
                    >
                      <X aria-hidden="true" className="h-4 w-4" />
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {disabled ? null : pages.length >= CMS_FOOTER_PAGES_MAX ? (
        <p className="text-sm text-muted-foreground">{t('footerPages.full', { max: CMS_FOOTER_PAGES_MAX })}</p>
      ) : (
        <CmsPagePicker
          value={null}
          salesChannelId={props.salesChannelId}
          excludeIds={props.excludeIds}
          clearable={false}
          ariaLabel={t('footerPages.addTo', { group })}
          placeholder={t('footerPages.addTo', { group })}
          onChange={(_id, page): void => {
            // The picker may still offer what it found before the last choice.
            if (!page || props.excludeIds.includes(page.id)) return;
            const { id, name, status, active } = page;
            setNotice(t('footerPages.added', { name }));
            onChange([...pages, { id, name, status, linked: status === 'published' && active }]);
          }}
        />
      )}
    </div>
  );
}

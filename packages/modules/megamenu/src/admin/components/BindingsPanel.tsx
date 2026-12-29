import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { CheckCircle2, Circle, Trash2 } from 'lucide-react';
import type {
  MegamenuBinding,
  MegamenuItem,
  SalesChannelDetail,
  SalesChannelSummary,
} from '@endora-commerce/contracts';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  InlineStatus,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { useConfirmDialog, useRemovalFocus } from '@endora-commerce/admin-kit/components';

import { megamenuClient } from '../api/megamenu-client.js';
import { missingLabels } from '../lib/missing-labels.js';

interface BindingsPanelProps {
  menuId: string;
  bindings: MegamenuBinding[];
  /** The tree as saved: what an activation puts on the storefront, whatever is being edited. */
  items: MegamenuItem[];
  onChanged: () => void;
}

function bindingKey(binding: MegamenuBinding): string {
  return `${binding.salesChannelId}:${binding.language}`;
}

// GET /admin/sales-channels returns a paginated envelope (`items`), not a
// `data` array — reading the wrong key set `channels` to undefined and crashed
// the whole Megamenu editor on `channels.map`.
interface SalesChannelsResponse {
  items: SalesChannelSummary[];
}

/**
 * A megamenu's (sales channel, language) bindings. Every change here applies at once, on its own,
 * outside the editor's header Save — the editor marks the section with the kit's `ImmediateBadge`
 * — so the result of each is said in this section's `InlineStatus` (issue #1512, CONTENT-09;
 * DEC-08), and no button here is filled: the header Save is the screen's one primary (Von Restorff).
 */
export function BindingsPanel({ menuId, bindings, items, onChanged }: BindingsPanelProps): ReactNode {
  const t = useTranslation('megamenu');
  const [channels, setChannels] = useState<SalesChannelSummary[]>([]);
  const [pickedChannelId, setPickedChannelId] = useState('');
  const [pickedLanguage, setPickedLanguage] = useState('');
  const [pickedChannelLanguages, setPickedChannelLanguages] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Issue #313 — what an activation swapped out, said on the panel rather than in `alert()`.
  const status = useInlineStatus();
  const [busy, setBusy] = useState(false);
  // Removing a binding takes the menu off a storefront scope: asked first, the request runs inside
  // the question, and focus moves to the next row's remove button, else to the add row (WCAG 2.4.3).
  const { confirm, confirmDialog } = useConfirmDialog();
  const removalFocus = useRemovalFocus(bindings, bindingKey, true);

  useEffect(() => {
    apiClient
      .get<SalesChannelsResponse>('/api/v1/admin/sales-channels?pageSize=100')
      .then((res) => setChannels(res.items ?? []))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  useEffect(() => {
    if (!pickedChannelId) {
      setPickedChannelLanguages([]);
      return;
    }
    const channel = channels.find((c) => c.id === pickedChannelId);
    if (!channel) return;
    apiClient
      // The detail route replies with the bare `SalesChannelDetail`, not a `{ data }` envelope.
      .get<SalesChannelDetail>(`/api/v1/admin/sales-channels/${encodeURIComponent(channel.code)}`)
      .then((detail) => setPickedChannelLanguages(detail.languages))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [channels, pickedChannelId]);

  const channelById = useMemo(
    () => new Map(channels.map((c) => [c.id, c])),
    [channels],
  );

  const availableLanguages = pickedChannelLanguages;

  const addBinding = async (): Promise<void> => {
    if (!pickedChannelId || !pickedLanguage) return;
    setBusy(true);
    setError(null);
    status.clear();
    try {
      await megamenuClient.addBinding(menuId, {
        salesChannelId: pickedChannelId,
        language: pickedLanguage,
      });
      setPickedChannelId('');
      setPickedLanguage('');
      status.show(t('bindings.added'));
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const scopeOf = (binding: MegamenuBinding): { channel: string; language: string } => ({
    channel: channelById.get(binding.salesChannelId)?.code ?? binding.salesChannelId,
    language: binding.language,
  });

  const remove = async (binding: MegamenuBinding): Promise<void> => {
    setError(null);
    status.clear();
    const removed = await confirm({
      title: t('bindings.removeConfirm.title'),
      message: t('bindings.removeConfirm.message', scopeOf(binding)),
      confirmLabel: t('bindings.removeConfirm.action'),
      cancelLabel: t('common.cancel'),
      destructive: true,
      action: () => megamenuClient.removeBinding(menuId, binding.salesChannelId, binding.language),
      describeError: (err) => (err instanceof Error ? err.message : String(err)),
      returnFocusTo: removalFocus.returnFocusTo(binding),
    });
    if (!removed) return;
    status.show(t('bindings.removed'));
    onChanged();
  };

  const missingIn = (language: string): string[] => missingLabels(items, [language], t('tree.noLabel'))[0]?.items ?? [];

  /** The other megamenu the storefront shows in the binding's scope now, by name. */
  const liveElsewhere = async (binding: MegamenuBinding): Promise<string | null> => {
    const { data } = await megamenuClient.listMenus();
    const live = data.find(
      (menu) =>
        menu.id !== menuId && menu.bindings.some((other) => other.active && bindingKey(other) === bindingKey(binding)),
    );
    return live?.name ?? null;
  };

  /** Replacing the menu the storefront shows is asked first, naming it; into an empty scope it is not. */
  const activate = async (binding: MegamenuBinding): Promise<void> => {
    setBusy(true);
    setError(null);
    status.clear();
    try {
      const replaced = await liveElsewhere(binding);
      if (replaced !== null) {
        const missing = missingIn(binding.language);
        const agreed = await confirm({
          title: t('bindings.activateConfirm.title'),
          message: (
            <div className="space-y-2">
              <p>{t('bindings.activateConfirm.message', { ...scopeOf(binding), name: replaced })}</p>
              {missing.length > 0 ? (
                <p>{t('missingLabels.warning', { language: binding.language, items: missing.join(', ') })}</p>
              ) : null}
            </div>
          ),
          confirmLabel: t('bindings.activate'),
          cancelLabel: t('common.cancel'),
        });
        if (!agreed) return;
      }
      const result = await megamenuClient.activate(menuId, {
        salesChannelId: binding.salesChannelId,
        language: binding.language,
      });
      // Surface a swap so the admin knows what else changed.
      status.show(
        result.previouslyActive
          ? t('bindings.activatedWithPrevious', { name: result.previouslyActive.name })
          : t('bindings.activated'),
      );
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const deactivate = async (binding: MegamenuBinding): Promise<void> => {
    setError(null);
    status.clear();
    const agreed = await confirm({
      title: t('bindings.deactivateConfirm.title'),
      message: t('bindings.deactivateConfirm.message', scopeOf(binding)),
      confirmLabel: t('bindings.deactivate'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!agreed) return;
    setBusy(true);
    try {
      await megamenuClient.deactivate(menuId, {
        salesChannelId: binding.salesChannelId,
        language: binding.language,
      });
      status.show(t('bindings.deactivated'));
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {/* Reflows below `sm` instead of squeezing three controls into one row (WCAG 1.4.10). */}
      <div className="grid gap-2 sm:grid-cols-12">
        <Select
          // Focus lands here once the last binding is removed: *Add binding* is disabled until both are picked.
          ref={(element) => {
            removalFocus.createRef.current = element;
          }}
          className="sm:col-span-5"
          aria-label={t('bindings.salesChannelLabel')}
          value={pickedChannelId}
          onChange={(event) => {
            setPickedChannelId(event.target.value);
            setPickedLanguage('');
          }}
          disabled={busy}
        >
          <option value="">{t('bindings.salesChannelPlaceholder')}</option>
          {channels.map((channel) => (
            <option key={channel.id} value={channel.id}>
              {channel.code}
            </option>
          ))}
        </Select>
        <Select
          className="sm:col-span-4"
          aria-label={t('bindings.languageLabel')}
          value={pickedLanguage}
          onChange={(event) => setPickedLanguage(event.target.value)}
          disabled={busy || !pickedChannelId}
        >
          <option value="">{t('bindings.languagePlaceholder')}</option>
          {availableLanguages.map((lang: string) => (
            <option key={lang} value={lang}>
              {lang}
            </option>
          ))}
        </Select>
        <Button
          type="button"
          variant="outline"
          className="sm:col-span-3"
          onClick={() => void addBinding()}
          disabled={busy || !pickedChannelId || !pickedLanguage}
        >
          {t('bindings.add')}
        </Button>
      </div>
      {/* Mounted before it has text, so each result is announced when it arrives (WCAG 4.1.3). */}
      <InlineStatus {...status.props} />

      {bindings.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('bindings.empty')}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('columns.channel')}</TableHead>
              <TableHead>{t('columns.language')}</TableHead>
              <TableHead>{t('columns.active')}</TableHead>
              <TableHead className="text-right">{t('columns.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {bindings.map((binding) => {
              const channel = channelById.get(binding.salesChannelId);
              const missing = missingIn(binding.language).length;
              return (
                <TableRow key={`${binding.salesChannelId}-${binding.language}`}>
                  <TableCell className="font-mono text-xs">{channel?.code ?? binding.salesChannelId}</TableCell>
                  <TableCell>
                    <span className="font-mono text-xs">{binding.language}</span>
                    {missing > 0 ? (
                      <span className="block text-xs text-muted-foreground">
                        {t('missingLabels.count', { count: String(missing) })}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    {binding.active ? (
                      <Badge>
                        <CheckCircle2 className="mr-1 h-3 w-3" /> {t('state.active')}
                      </Badge>
                    ) : (
                      <Badge variant="outline">
                        <Circle className="mr-1 h-3 w-3" /> {t('state.staged')}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="space-x-2 text-right">
                    {binding.active ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void deactivate(binding)}
                        disabled={busy}
                      >
                        {t('bindings.deactivate')}
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => void activate(binding)} disabled={busy}>
                        {t('bindings.activate')}
                      </Button>
                    )}
                    <Button
                      ref={removalFocus.targetRef(binding)}
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      aria-label={t('bindings.remove', {
                        channel: channel?.code ?? binding.salesChannelId,
                        language: binding.language,
                      })}
                      onClick={() => void remove(binding)}
                      disabled={busy}
                    >
                      <Trash2 aria-hidden="true" className="h-4 w-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {confirmDialog}
    </div>
  );
}

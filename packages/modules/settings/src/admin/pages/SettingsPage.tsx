import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useConfirmDialog, useUnsavedChangesGuard } from '@endora-commerce/admin-kit/components';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import type {
  SalesChannelListResponse,
  SalesChannelSummary,
  SettingDto,
  SettingGroupDto,
} from '@endora-commerce/contracts';
import { apiClient, ApiError, cn, normalize, useAdminName, useAuth, useModulePresenceRefresh } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, Card, CardContent, CardHeader, CardTitle, Input, Label, PageHeader, Select } from '@endora-commerce/admin-kit/ui';
import { settingsClient } from '../api/settings-client.js';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { ConflictBanner } from '../components/ConflictBanner.js';
import { ActivationPointerRow } from '../components/ActivationPointerRow.js';
import { useSettingLabels, type SettingLabels } from '../components/setting-label.js';
import {
  SettingRowEditor,
  computeVersion,
  deriveDisplayValue,
  isDraftDirty,
  parseDraft,
  type SettingDraft,
} from '../components/SettingRowEditor.js';
import { SettingsSectionTabs } from '../components/SettingsSectionTabs.js';
/**
 * List sales channels (feature 091, P6).
 *
 * The request is built here rather than through `sales_channels`' own admin
 * API client: that client is another module's **code**, which is what the
 * cross-module ledger recorded, while `/api/v1/admin/sales-channels` and
 * `SalesChannelListResponse` are an HTTP path and a
 * `@endora-commerce/contracts` type that both sides already compile. That is
 * the exit P2 established and `admin-kit-surface.md` R6 records — one `GET`
 * out of that client's ten methods, and no dependency on the owner's code.
 */
function listSalesChannels(activeOnly: boolean, pageSize: number): Promise<SalesChannelListResponse> {
  const qs = new URLSearchParams();
  qs.set('activeOnly', String(activeOnly));
  qs.set('pageSize', String(pageSize));
  return apiClient.get<SalesChannelListResponse>(
    `/api/v1/admin/sales-channels?${qs.toString()}`,
  );
}

/**
 * Settings page — feature 004 / US2.
 *
 * The page is driven by a single "Editing for" channel context picked at the
 * top: `null` = All channels (default), otherwise a specific sales-channel
 * code. Every row's value input reflects the value for that context (the
 * channel's override, or the default when none exists). Save sends the
 * batch as either `scope: 'all'` or `scope: 'subset', salesChannelCodes: […]`
 * depending on the picker. Edits accumulate in `drafts` and a sticky bottom
 * bar flushes them all at once.
 */
export function SettingsPage(): ReactNode {
  const t = useTranslation('settings');
  const { tPlural } = useTranslationContext();
  const adminName = useAdminName();
  const { confirm, confirmDialog } = useConfirmDialog();
  const labels = useSettingLabels();
  // Issue #3238 — saving and resetting take `settings:write` (and, where a
  // setting declares one, the owning module's code). Without it every row is
  // locked and the screen says so once, so nothing is staged and nothing is
  // offered that the server would refuse.
  const canWrite = useAuth().hasPermission('settings:write');
  const [groups, setGroups] = useState<SettingGroupDto[]>([]);
  const [allChannels, setAllChannels] = useState<SalesChannelSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<Record<string, string>>({});
  // Issue #3777 — a refused save's `details[].path`, per setting, for a
  // contributed structured editor to show at its fields. Kept until the setting
  // saves, its changes are discarded or "Editing for" changes.
  const [saveErrors, setSaveErrors] = useState<Record<string, Readonly<Record<string, string>>>>({});
  const [saving, setSaving] = useState(false);
  const [resettingCode, setResettingCode] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, SettingDraft>>({});
  const [channelContext, setChannelContext] = useState<string | null>(null);
  // The context selected *now*, for a response to read when it lands (issue
  // #271). `refresh` used to close over `channelContext`, so a list request
  // still in flight when "Editing for" changed re-baselined every non-dirty
  // row with the previous context's values — one channel's text under another
  // channel's heading, ready to be edited and saved there. The list itself
  // carries every channel's values, so the answer is still good; only the
  // context it is read in has to be the current one. Written where the state
  // is set, in `switchChannelContext`.
  const channelContextRef = useRef<string | null>(channelContext);
  // The settings as last read: a switch of "Editing for" that runs after
  // "Save and continue" re-baselines from the read that followed the save.
  const groupsRef = useRef<SettingGroupDto[]>(groups);
  groupsRef.current = groups;
  // `specs/209-quote-led-crm/` R-11 — a setting declared `surfaceFlag: true` travels on the
  // presence payload, so a write re-reads it: the sidebar and the palette follow the new value
  // without a reload. A no-op where no presence provider is mounted.
  const refreshPresence = useModulePresenceRefresh();

  const refresh = useCallback(
    async (): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const list = await settingsClient.list();
        groupsRef.current = list.groups;
        setGroups(list.groups);
        setDrafts((prev) => mergeDrafts(prev, list.groups, channelContextRef.current));
        // Fetch sales channels separately so a permission/connectivity issue
        // here surfaces in the UI instead of silently emptying the dropdown.
        try {
          const channels = await listSalesChannels(false, 100);
          setAllChannels(channels.items);
        } catch (err) {
          setAllChannels([]);
          setError(
            err instanceof ApiError
              ? `Failed to load sales channels: ${err.envelope.error.message}`
              : 'Failed to load sales channels.',
          );
        }
      } catch (err) {
        setError(
          err instanceof ApiError ? err.envelope.error.message : 'Failed to load settings.',
        );
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void refresh();
    // We intentionally only refresh on mount; switchChannelContext drives
    // subsequent refreshes when the context changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ctrl/⌘+Shift+K jumps to the settings filter from anywhere on the page —
  // the settings list is long enough that reaching for the mouse is the slow
  // path. Shift distinguishes it from the global ⌘K palette, which skips the
  // shifted chord (see AppShell's keydown handler).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey) return;
      if (e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      const input = searchRef.current;
      if (!input) return;
      input.focus();
      // Select what's already typed so the next keystroke replaces the
      // previous query instead of appending to it.
      input.select();
    };
    window.addEventListener('keydown', onKey);
    return (): void => window.removeEventListener('keydown', onKey);
  }, []);

  const filteredGroups = useMemo(
    () => filterGroupsForContext(groups, search, channelContext, labels),
    [groups, search, channelContext, labels],
  );

  // `/settings?group=<code>` scrolls to that group and expands it — module
  // pages link here to point an operator at their own settings (e.g. the KSeF
  // page's "Open module settings"). Runs once the groups have rendered; an
  // unknown code is a no-op rather than an error, since the group may belong
  // to a module that is currently disabled.
  const requestedGroup = new URLSearchParams(location.search).get('group');
  useEffect(() => {
    if (!requestedGroup || loading) return;
    const card = document.getElementById(`settings-group-${requestedGroup}`);
    if (!card) return;
    setCollapsed((prev) => ({ ...prev, [requestedGroup]: false }));
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [requestedGroup, loading]);

  const channelOptions = useMemo<ChannelOption[]>(() => {
    const byCode = new Map<string, ChannelOption>();
    for (const c of allChannels) {
      byCode.set(c.code, { code: c.code, label: channelLabel(c, adminName) });
    }
    for (const g of groups) {
      for (const c of g.salesChannelCodes) {
        if (!byCode.has(c)) byCode.set(c, { code: c, label: c });
      }
      for (const s of g.settings) {
        for (const c of s.salesChannelCodes) {
          if (!byCode.has(c)) byCode.set(c, { code: c, label: c });
        }
        for (const v of s.valuesByChannel) {
          if (!byCode.has(v.salesChannelCode)) {
            byCode.set(v.salesChannelCode, { code: v.salesChannelCode, label: v.salesChannelCode });
          }
        }
      }
    }
    return Array.from(byCode.values()).sort((a, b) => a.code.localeCompare(b.code));
  }, [allChannels, groups, adminName]);

  const allCollapsed = useMemo(
    () => filteredGroups.length > 0 && filteredGroups.every((g) => collapsed[g.code]),
    [collapsed, filteredGroups],
  );

  const toggleGroup = (code: string): void => {
    setCollapsed((prev) => ({ ...prev, [code]: !prev[code] }));
  };

  const toggleAll = (): void => {
    const next = !allCollapsed;
    setCollapsed((prev) => {
      const out = { ...prev };
      for (const g of filteredGroups) out[g.code] = next;
      return out;
    });
  };

  const patchDraft = useCallback(
    (code: string, patch: Partial<SettingDraft>): void => {
      setDrafts((prev) => {
        const current = prev[code];
        if (!current) return prev;
        return { ...prev, [code]: { ...current, ...patch } };
      });
    },
    [],
  );

  const onCopyCode = useCallback(async (code: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      window.setTimeout(() => {
        setCopiedCode((current) => (current === code ? null : current));
      }, 1500);
    } catch {
      setError('Failed to copy to clipboard.');
    }
  }, []);

  const dirtyCountFor = useCallback(
    (group: SettingGroupDto): number => {
      let n = 0;
      for (const s of group.settings) {
        if (!isSaveable(s)) continue;
        const d = drafts[s.code];
        if (d && isDraftDirty(d)) n += 1;
      }
      return n;
    },
    [drafts],
  );

  const allDirtySettings = useMemo<SettingDto[]>(() => {
    const out: SettingDto[] = [];
    for (const g of groups) {
      for (const s of g.settings) {
        // Feature 073: a row belonging to a switched-off module, and a module's
        // activation control, are both excluded from the batch — the first
        // because the server refuses it, the second because it has its own
        // audited endpoint. Counting them would put a "save 1 change" bar on
        // screen for a write that can never happen.
        if (!isSaveable(s)) continue;
        const d = drafts[s.code];
        if (d && isDraftDirty(d)) out.push(s);
      }
    }
    return out;
  }, [drafts, groups]);

  const totalDirtyCount = allDirtySettings.length;

  const discardAll = useCallback((): void => {
    setDrafts(() => {
      const out: Record<string, SettingDraft> = {};
      for (const g of groups) {
        for (const s of g.settings) {
          out[s.code] = baselineDraft(s, channelContext);
        }
      }
      return out;
    });
    setConflicts({});
    setSaveErrors({});
  }, [groups, channelContext]);

  // A staged change is asked about before a link, the browser's Back / Forward,
  // a navigation from the shell or a reload drops it — and before "Editing for"
  // re-baselines it, through the same dialog, so a switch asks once.
  const saveAllRef = useRef<() => Promise<boolean>>(async () => false);
  const guard = useUnsavedChangesGuard({
    dirty: totalDirtyCount > 0,
    onSave: () => saveAllRef.current(),
    onDiscard: discardAll,
  });

  const applyChannelContext = useCallback(
    (next: string | null): void => {
      channelContextRef.current = next;
      setChannelContext(next);
      setConflicts({});
      setSaveErrors({});
      // Re-baseline every draft for the new context.
      setDrafts(() => {
        const out: Record<string, SettingDraft> = {};
        for (const g of groupsRef.current) {
          for (const s of g.settings) out[s.code] = baselineDraft(s, next);
        }
        return out;
      });
    },
    [],
  );

  const switchChannelContext = useCallback(
    (next: string | null): void => {
      if (next === channelContext) return;
      guard.confirm(() => applyChannelContext(next), { message: t('context.discardOnSwitch') });
    },
    [applyChannelContext, channelContext, guard, t],
  );

  const findSetting = useCallback(
    (code: string): SettingDto | undefined => {
      for (const g of groups) {
        for (const s of g.settings) if (s.code === code) return s;
      }
      return undefined;
    },
    [groups],
  );

  /** Resolves `true` when every staged change was saved. */
  const saveAll = useCallback(async (): Promise<boolean> => {
    if (allDirtySettings.length === 0) return true;
    // Issue #349, E-349-1 — the owning module may ask before a value is written
    // (switching `mfa.admin.totp_enforced` on signs administrators out). Asked
    // before anything is saved, so declining saves nothing. The setting is
    // re-read first, so the question carries the count in force now rather
    // than the one the screen loaded with; a re-read that asks nothing saves
    // without asking.
    const confirmed: SettingDto[] = [];
    for (const s of allDirtySettings) {
      const draft = drafts[s.code];
      if (!draft || !s.confirmation) continue;
      let value: unknown;
      try {
        value = parseDraft(s, draft.text);
      } catch {
        continue; // the save below reports the unparsable value
      }
      if (JSON.stringify(value) !== JSON.stringify(s.confirmation.whenValue)) continue;
      let fresh: SettingDto;
      try {
        fresh = await settingsClient.getByCode(s.code);
      } catch (err) {
        setError(err instanceof ApiError ? err.envelope.error.message : 'Save failed.');
        return false;
      }
      if (
        !fresh.confirmation ||
        JSON.stringify(value) !== JSON.stringify(fresh.confirmation.whenValue)
      ) {
        continue;
      }
      const question = labels.settingConfirmation(fresh);
      if (question === null) continue;
      const ok = await confirm({ message: question, confirmLabel: t('actions.saveAll') });
      if (!ok) return false;
      confirmed.push(fresh);
    }
    setSaving(true);
    setError(null);
    setInfo(null);
    const newConflicts: Record<string, string> = {};
    const newSaveErrors: Record<string, Readonly<Record<string, string>>> = {};
    const savedCodes = new Set<string>();

    // A setting judged with another one of the same Save (issue #3920: a strategy and its list of
    // warehouses) is tried once more after the rest is saved.
    let pending = allDirtySettings;
    for (let attempt = 0; attempt < 2 && pending.length > 0; attempt += 1) {
      const refused: SettingDto[] = [];
      const savedBefore = savedCodes.size;
      for (const s of pending) {
        const draft = drafts[s.code];
        if (!draft) continue;
        try {
          const value = parseDraft(s, draft.text);
          const expectedVersion = computeVersion(s);
          if (channelContext === null) {
            await settingsClient.setValue(s.code, {
              scope: 'all',
              value,
              expectedVersion,
            });
          } else {
            await settingsClient.setValue(s.code, {
              scope: 'subset',
              salesChannelCodes: [channelContext],
              value,
              expectedVersion,
            });
          }
          savedCodes.add(s.code);
          delete newConflicts[s.code];
        } catch (err) {
          if (err instanceof ApiError && err.envelope.error.code === 'VERSION_CONFLICT') {
            newConflicts[s.code] = err.envelope.error.message;
          } else {
            if (err instanceof ApiError) refused.push(s);
            newConflicts[s.code] =
              err instanceof ApiError ? err.envelope.error.message : 'Save failed.';
          }
          const byPath = fieldErrorsOf(err);
          if (byPath !== null) newSaveErrors[s.code] = byPath;
        }
      }
      pending = savedCodes.size > savedBefore ? refused : [];
    }

    if (savedCodes.size > 0) {
      setDrafts((prev) => {
        const out = { ...prev };
        for (const code of savedCodes) delete out[code];
        return out;
      });
    }

    // A value that is saved now no longer carries what an earlier save said about it.
    setConflicts((prev) => ({
      ...Object.fromEntries(Object.entries(prev).filter(([code]) => !savedCodes.has(code))),
      ...newConflicts,
    }));
    // Every setting this save tried says only what this save said about it.
    setSaveErrors((prev) => ({
      ...Object.fromEntries(Object.entries(prev).filter(([code]) => !allDirtySettings.some((s) => s.code === code))),
      ...newSaveErrors,
    }));
    if (savedCodes.size > 0) {
      // What an accepted confirmation set in motion, in the owner's words
      // (`settingLabels.<code>.confirmed.<token>`): one line, with no count —
      // the sign-out runs after the commit, so no number is known yet. It
      // replaces the saved-count line rather than sitting beside it.
      const followUps = confirmed
        .filter((setting) => savedCodes.has(setting.code))
        .map((setting) => labels.settingConfirmed(setting))
        .filter((line): line is string => line !== null);
      setInfo(
        followUps.length > 0
          ? followUps.join(' ')
          : t('editor.savedNotice', { count: savedCodes.size }),
      );
    }
    if (savedCodes.size > 0) void refreshPresence();
    await refresh();
    setSaving(false);
    return Object.keys(newConflicts).length === 0;
  }, [allDirtySettings, channelContext, drafts, labels, refresh, refreshPresence, t, confirm]);

  saveAllRef.current = saveAll;

  const resetSetting = useCallback(
    async (code: string): Promise<void> => {
      const setting = findSetting(code);
      if (!setting) return;
      const isChannelMode = channelContext !== null;
      const ok = await confirm({
        message: isChannelMode
          ? t('actions.resetConfirm.channel', { code, channel: channelContext ?? '' })
          : t('actions.resetConfirm.global', { code }),
        confirmLabel: t('actions.reset'),
        destructive: true,
      });
      if (!ok) return;
      setResettingCode(code);
      setError(null);
      try {
        await settingsClient.resetValues(
          code,
          isChannelMode ? [channelContext!] : undefined,
        );
        void refreshPresence();
        await refresh();
      } catch (err) {
        setError(err instanceof ApiError ? err.envelope.error.message : 'Reset failed.');
      } finally {
        setResettingCode(null);
      }
    },
    [channelContext, findSetting, refresh, refreshPresence, confirm, t],
  );

  return (
    <>
      <PageHeader title={t('page.title')} />
      <SettingsSectionTabs className="mb-4" />
      {canWrite ? null : (
        <Alert id={READ_ONLY_NOTICE_ID} className="mb-4">
          <AlertDescription>{t('page.readOnly')}</AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {info && (
        <Alert live="polite" className="mb-4">
          <AlertDescription>{info}</AlertDescription>
        </Alert>
      )}

      {/* Issue #1518 (SHELL-09) — one toolbar: the search, the channel the
          screen edits for, and expand/collapse. The channel context used to be
          a card of its own around one select. */}
      <div
        data-settings-toolbar=""
        className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center"
      >
        <div className="relative w-full sm:max-w-sm">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={searchRef}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('search.placeholder')}
            aria-label={t('search.placeholder')}
            aria-keyshortcuts="Control+Shift+K Meta+Shift+K"
            className="pl-8 pr-16"
          />
          <kbd
            aria-hidden="true"
            className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground sm:inline-block"
          >
            {t('search.shortcut')}
          </kbd>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="settings-channel-context" className="shrink-0 text-sm text-muted-foreground">
            {t('context.label')}
          </Label>
          <Select
            id="settings-channel-context"
            className="sm:w-64"
            value={channelContext ?? ''}
            onChange={(e) => switchChannelContext(e.target.value === '' ? null : e.target.value)}
          >
            <option value="">{t('context.allChannels')}</option>
            {channelOptions.map((c) => (
              <option key={c.code} value={c.code}>
                {c.label}
              </option>
            ))}
          </Select>
        </div>
        {filteredGroups.length > 0 && (
          <Button variant="outline" size="sm" className="sm:ml-auto" onClick={toggleAll}>
            {allCollapsed ? t('groups.expandAll') : t('groups.collapseAll')}
          </Button>
        )}
      </div>

      <div className={cn('space-y-4', totalDirtyCount > 0 && 'pb-24')}>
        {loading && (
          <p className="text-sm text-muted-foreground">{t('state.loading')}</p>
        )}
        {!loading && filteredGroups.length === 0 && search && (
          <p className="text-sm text-muted-foreground">{t('search.noResults')}</p>
        )}
        {!loading && filteredGroups.length === 0 && !search && channelContext !== null && (
          <p className="text-sm text-muted-foreground">{t('context.empty')}</p>
        )}
        {!loading &&
          filteredGroups.map((group) => {
            const isCollapsed = !!collapsed[group.code];
            const dirtyCount = dirtyCountFor(group);
            // Issue #1518 (SHELL-09) — a switched-off module's settings are
            // read-only, and the group says why once; each read-only row's
            // control is described by this one sentence.
            // A row read-only for want of the owning module's permission is not
            // one of them: it says which permission on its own line.
            const readOnlyReasonId = group.settings.some(
              (s) =>
                s.editable === false &&
                s.activationControl !== true &&
                s.missingWritePermission === undefined,
            )
              ? `settings-group-${group.code}-read-only`
              : undefined;
            return (
              <Card key={group.code} id={`settings-group-${group.code}`}>
                <CardHeader>
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.code)}
                    className="flex w-full items-center gap-2 text-left"
                    aria-expanded={!isCollapsed}
                  >
                    {isCollapsed ? (
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-muted-foreground" />
                    )}
                    <CardTitle className="flex items-center gap-2">
                      {labels.groupName(group)}
                      <span className="text-xs font-normal text-muted-foreground">
                        ({group.settings.length})
                      </span>
                      {dirtyCount > 0 && (
                        <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900">
                          {tPlural('settings', 'groups.unsavedChanges', dirtyCount)}
                        </span>
                      )}
                    </CardTitle>
                  </button>
                </CardHeader>
                {!isCollapsed && (
                  <CardContent>
                    {readOnlyReasonId !== undefined ? (
                      <p id={readOnlyReasonId} className="mb-1 text-xs text-muted-foreground">
                        {t('editor.readOnlyReason')}
                      </p>
                    ) : null}
                    {group.settings.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        {t('groups.empty')}
                      </p>
                    ) : (
                      // Issue #1437 (DS-03): the group's settings are rows divided by a rule.
                      <div className="divide-y">
                        {group.settings.map((s) => {
                          const draft = drafts[s.code] ?? baselineDraft(s, channelContext);
                          const conflict = conflicts[s.code];
                          // A switched-off module's row is described by the
                          // group's sentence; a row locked for want of
                          // `settings:write` by the page's notice.
                          const rowReasonId =
                            readOnlyReasonId !== undefined &&
                            s.editable === false &&
                            s.missingWritePermission === undefined
                              ? readOnlyReasonId
                              : canWrite
                                ? undefined
                                : READ_ONLY_NOTICE_ID;
                          return (
                            <div key={s.code} className="space-y-2">
                              {conflict && (
                                <ConflictBanner
                                  message={conflict}
                                  onRefresh={() => {
                                    setConflicts((prev) => {
                                      const out = { ...prev };
                                      delete out[s.code];
                                      return out;
                                    });
                                    void refresh();
                                  }}
                                />
                              )}
                              {s.activationControl === true ? (
                                // D-36a: the control itself lives on
                                // `/platform/modules`. What stays here is the
                                // row an operator looks for by name, pointing
                                // at the one surface that can flip it.
                                <ActivationPointerRow setting={s} />
                              ) : (
                                <SettingRowEditor
                                  setting={s}
                                  draft={draft}
                                  channelContext={channelContext}
                                  isCopied={copiedCode === s.code}
                                  resetting={resettingCode === s.code}
                                  readOnly={s.editable === false || !canWrite}
                                  // Only a switched-off module's row is faded.
                                  dimmed={s.editable === false && s.missingWritePermission === undefined}
                                  {...(rowReasonId !== undefined ? { readOnlyReasonId: rowReasonId } : {})}
                                  {...(saveErrors[s.code] !== undefined ? { saveErrors: saveErrors[s.code] } : {})}
                                  onChange={(patch) => patchDraft(s.code, patch)}
                                  onCopyCode={() => void onCopyCode(s.code)}
                                  onReset={() => void resetSetting(s.code)}
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </CardContent>
                )}
              </Card>
            );
          })}
      </div>

      {totalDirtyCount > 0 && (
        <div
          role="region"
          aria-label={tPlural('settings', 'groups.unsavedChanges', totalDirtyCount)}
          className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-end gap-3 border-t bg-background/95 px-4 py-3 shadow-lg backdrop-blur sm:px-6 lg:px-8"
        >
          <span className="mr-auto text-sm text-muted-foreground">
            {channelContext !== null
              ? `${t('context.channelOverride', { code: channelContext })} · ${tPlural('settings', 'groups.unsavedChanges', totalDirtyCount)}`
              : tPlural('settings', 'groups.unsavedChanges', totalDirtyCount)}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={discardAll}
            disabled={saving}
          >
            {t('actions.discard')}
          </Button>
          <Button
            size="sm"
            onClick={() => void saveAll()}
            disabled={saving}
          >
            {saving
              ? t('actions.saveAll') + '…'
              : tPlural('settings', 'actions.saveChanges', totalDirtyCount)}
          </Button>
        </div>
      )}
      {confirmDialog}
      {guard.dialog}
    </>
  );
}

/**
 * Issue #3777 — a `422 VALIDATION_FAILED` refusal's `details[].path` → `issue`,
 * the paths that name a field only; `null` for any other failure, or one that
 * names none.
 */
function fieldErrorsOf(err: unknown): Readonly<Record<string, string>> | null {
  if (!(err instanceof ApiError) || err.envelope.error.code !== 'VALIDATION_FAILED') return null;
  const details = err.envelope.error.details;
  if (!Array.isArray(details)) return null;
  const out: Record<string, string> = {};
  for (const detail of details) {
    if (detail.path === '' || out[detail.path] !== undefined) continue;
    out[detail.path] = detail.issue ?? '';
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** The page's read-only notice, which describes every row it locks (issue #3238). */
const READ_ONLY_NOTICE_ID = 'settings-read-only-notice';

/**
 * Feature 073 — can the generic batch save touch this row?
 *
 * Two rows it must not: one whose module is switched off (the server refuses
 * it, FR-033) and a module's activation control (the audited Command owns it,
 * FR-009). `editable`/`activationControl` are optional on the wire so an older
 * backend keeps working; absent means "ordinary setting", which is the
 * pre-073 behaviour.
 */
function isSaveable(setting: SettingDto): boolean {
  return setting.editable !== false && setting.activationControl !== true;
}

function baselineDraft(
  setting: SettingDto,
  channelContext: string | null,
): SettingDraft {
  const text = deriveDisplayValue(setting, channelContext);
  return { text, initialText: text };
}

/**
 * Re-baseline drafts against the current channel context after a refresh.
 * Dirty drafts keep their `text` so unsaved edits aren't blown away; their
 * `initialText` is rebound to whatever the server now reports for the active
 * context.
 */
function mergeDrafts(
  prev: Record<string, SettingDraft>,
  groups: SettingGroupDto[],
  channelContext: string | null,
): Record<string, SettingDraft> {
  const out: Record<string, SettingDraft> = {};
  for (const g of groups) {
    for (const s of g.settings) {
      const existing = prev[s.code];
      const base = baselineDraft(s, channelContext);
      if (existing && isDraftDirty(existing)) {
        out[s.code] = {
          ...existing,
          initialText: base.initialText,
        };
      } else {
        out[s.code] = base;
      }
    }
  }
  return out;
}

function filterGroupsForContext(
  groups: SettingGroupDto[],
  search: string,
  channelContext: string | null,
  labels: SettingLabels,
): SettingGroupDto[] {
  const q = normalize(search);
  const out: SettingGroupDto[] = [];
  for (const g of groups) {
    if (
      channelContext !== null &&
      g.salesChannelCodes.length > 0 &&
      !g.salesChannelCodes.includes(channelContext)
    ) {
      continue;
    }
    // A query may match the section (group) title itself — e.g. "assistant"
    // matching "Prompt actions (AI assistant)". When it does, surface every
    // channel-passing setting in the group rather than requiring a per-setting
    // match.
    const groupMatches =
      q !== '' &&
      (normalize(labels.groupName(g)).includes(q) ||
        normalize(g.name).includes(q) ||
        normalize(g.code).includes(q));
    const filtered = g.settings.filter((s) => {
      if (
        channelContext !== null &&
        s.salesChannelCodes.length > 0 &&
        !s.salesChannelCodes.includes(channelContext)
      ) {
        return false;
      }
      if (groupMatches) return true;
      if (q && !settingMatches(s, q, labels)) return false;
      return true;
    });
    if (filtered.length === 0 && (q || channelContext !== null)) continue;
    out.push({ ...g, settings: filtered });
  }
  return out;
}

/**
 * A query matches what the row is shown under **and** what its manifest
 * declared. The first is what an operator reads on this screen; the second is
 * what documentation and a colleague working in English quote. Where the owner
 * ships no translation the two are the same string.
 */
function settingMatches(s: SettingDto, q: string, labels: SettingLabels): boolean {
  if (normalize(labels.settingName(s)).includes(q)) return true;
  if (normalize(s.name).includes(q)) return true;
  if (normalize(s.code).includes(q)) return true;
  const shownDescription = labels.settingDescription(s);
  if (shownDescription && normalize(shownDescription).includes(q)) return true;
  if (s.description && normalize(s.description).includes(q)) return true;
  return false;
}

interface ChannelOption {
  code: string;
  label: string;
}

/** A channel's name in the admin's language (issue #2602), then its code in brackets. */
function channelLabel(channel: SalesChannelSummary, adminName: ReturnType<typeof useAdminName>): string {
  return `${adminName(channel.name, channel.code)} (${channel.code})`;
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default SettingsPage;

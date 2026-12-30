/**
 * `@endora-commerce/admin-kit/ui` — The shadcn/Radix primitives — the seventeen `admin/src/components/ui` members
 * admin module code imports, measured.
 *
 * The membership is **derived, never designed**
 * (`specs/091-module-owned-admin-surfaces/contracts/admin-kit-surface.md` §1): every
 * `from '…'` specifier in the admin's module directories that resolves inside the admin
 * source root and outside the importing file's own module directory, plus the transitive
 * closure of those files, which is what has to live in one place for there to be one copy.
 *
 * The barrel is **explicit and holds no `export *`** (R2): a short published set reports
 * more findings than a complete one, and its obvious repair is to widen the barrel
 * silently. `check:admin-surface` refuses one and exits 2.
 *
 * Every binding here is the **only** copy in the process. `admin/src` keeps a re-export
 * shim at each old path, so a `@/…` specifier and this subpath name one module record —
 * proved by reference equality in `admin/test/kit/admin-kit-shims.test.ts`, not by a
 * structural comparison, which a second React context would pass.
 */
export { ALERT_DEFAULT_LIVE, Alert, AlertDescription, AlertTitle, alertRole } from './alert.js';
export type { AlertLive, AlertProps } from './alert.js';
export { Badge } from './badge.js';
export type { BadgeProps } from './badge.js';
export { Button, buttonVariants } from './button.js';
export type { ButtonProps } from './button.js';
export { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from './card.js';
export type { CardProps, CardTitleElement, CardTitleProps } from './card.js';
export { Checkbox } from './checkbox.js';
export { ColorPicker, DEFAULT_COLOR_PRESETS } from './color-picker.js';
// Issue #1881 — a calendar-date field in the admin UI language, `YYYY-MM-DD` in and out.
export { DecimalInput, focusInvalidDecimal } from './decimal-input.js';
export type { DecimalInputProps } from './decimal-input.js';
export { DateInput } from './date-input.js';
export type { DateInputProps } from './date-input.js';
export { Combobox } from './combobox.js';
export type { ComboboxOption, ComboboxProps } from './combobox.js';
// Feature 161 — the price-book grid's *Add lines* menu, the primitive `RowActionMenu` is built on.
export {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  // Issue #1783 — the top-bar language picker's pick-one-of-N menu.
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './dropdown-menu.js';
// Issue #1448 (UX audit DS-15) — the icon / title / one line / one action block for an empty list.
export { EmptyState } from './empty-state.js';
export type { EmptyStateNoDataProps, EmptyStateNoResultsProps, EmptyStateProps } from './empty-state.js';
// Issue #1432 (UX audit DS-08) — the label / control / hint / error wiring every form field uses.
export { FormField } from './form-field.js';
export type { FormFieldControlProps, FormFieldProps } from './form-field.js';
export { HelpTip } from './help-tip.js';
export type { HelpTipProps } from './help-tip.js';
// Issue #1443 (UX audit DS-10) — the always-mounted status region for an action's result.
export { InlineStatus, useInlineStatus } from './inline-status.js';
export type { InlineStatusProps, InlineStatusState, InlineStatusTone } from './inline-status.js';
export { Input } from './input.js';
export { Label } from './label.js';
export { MultiCombobox } from './multi-combobox.js';
export type { MultiComboboxProps } from './multi-combobox.js';
export { MultiSelect } from './multi-select.js';
export type { MultiSelectOption, MultiSelectProps, MultiSelectSearchState } from './multi-select.js';
export { PageHeader } from './page-header.js';
export type { PageHeaderProps } from './page-header.js';
export { RouteTabs, RouteTabLink, activeTabPath } from './route-tabs.js';
export type { RouteTab, RouteTabsProps, RouteTabLinkProps } from './route-tabs.js';
export { SaveButtonGroup } from './save-button-group.js';
export type { SaveButtonGroupProps } from './save-button-group.js';
// Issue #1437 (UX audit DS-03) — an editor's section: heading, one line, a divider; a card only on request.
export {
  EditorSection,
  EditorSectionChromeProvider,
  EditorSectionCollapseProvider,
  EditorSectionWork,
  SECTION_ATTENTION_ATTRIBUTE,
  revealEditorSections,
  useEditorSectionChrome,
  useEditorSectionWork,
} from './editor-section.js';
export type {
  EditorSectionChrome,
  EditorSectionChromeProviderProps,
  EditorSectionCollapseProviderProps,
  EditorSectionWorkProps,
  EditorSectionWorkState,
  EditorSectionHeading,
  EditorSectionProps,
} from './editor-section.js';
export { Section } from './section.js';
export type { SectionProps } from './section.js';
export { Select } from './select.js';
export { Separator } from './separator.js';
// Issue #1447 (UX audit DS-14) — the first-load placeholder; a refresh keeps the content (`useDetailResource`).
export { DetailSkeleton, Skeleton } from './skeleton.js';
export type { DetailSkeletonProps } from './skeleton.js';
// Issue #1442 (UX audit DS-09) — the on/off control and the settings-list row it sits in.
export { SettingRow } from './setting-row.js';
export type { SettingRowProps } from './setting-row.js';
export { Switch } from './switch.js';
export type { SwitchProps } from './switch.js';
// Issue #1445 (UX audit DS-12) — in-page tabs and the record-section frame; no tabs inside tabs.
export { RecordTabs, TabPanel, Tabs, nextTabValue, tabId, tabPanelId } from './tabs.js';
export type { RecordTabsProps, TabItem, TabPanelProps, TabsProps } from './tabs.js';
export { Table, TableBody, TableCaption, TableCell, TableFooter, TableHead, TableHeader, TableRow } from './table.js';
export { Textarea } from './textarea.js';

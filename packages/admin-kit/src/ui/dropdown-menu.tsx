import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from 'react';
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { Check } from 'lucide-react';
import { cn } from '../lib/utils.js';

/**
 * Radix dropdown menu, styled to the admin design system.
 *
 * The reason this exists rather than a hand-rolled `absolute` panel: every
 * admin table renders inside `.b2b-table-scroll`, which sets
 * `overflow-x: auto`. An overflow container clips absolutely-positioned
 * descendants, so a menu opened from a row was drawn *inside* the table and cut
 * off. `DropdownMenuContent` renders through a portal, which takes the panel
 * out of the scrolling subtree entirely, and Radix handles the collision
 * flipping, focus trap, typeahead and Escape-restores-focus behaviour that the
 * hand-rolled version did not.
 *
 * `@radix-ui/react-dropdown-menu` was already a dependency — no new package.
 */

export const DropdownMenu = DropdownMenuPrimitive.Root;
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;
export const DropdownMenuGroup = DropdownMenuPrimitive.Group;
export const DropdownMenuPortal = DropdownMenuPrimitive.Portal;
export const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;

export const DropdownMenuContent = forwardRef<
  ElementRef<typeof DropdownMenuPrimitive.Content>,
  ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content>
>(({ className, sideOffset = 4, align = 'end', ...props }, ref) => (
  <DropdownMenuPrimitive.Portal>
    <DropdownMenuPrimitive.Content
      ref={ref}
      align={align}
      sideOffset={sideOffset}
      className={cn(
        'z-50 min-w-[12rem] overflow-hidden rounded-md border border-border bg-popover p-1',
        'text-popover-foreground shadow-md',
        // Radix drives these from its own open/closed and side data attributes,
        // so the motion matches wherever collision detection put the panel.
        'data-[state=open]:animate-in data-[state=closed]:animate-out',
        'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
        'data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95',
        'data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2',
        'data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
        className,
      )}
      {...props}
    />
  </DropdownMenuPrimitive.Portal>
));
DropdownMenuContent.displayName = DropdownMenuPrimitive.Content.displayName;

// A plain string, not a `cn()` call: a module-level call is an import-time
// side effect, which this package's `sideEffects: false` forbids (#175).
const ITEM_CLASSES =
  'relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 ' +
  'text-sm outline-none transition-colors ' +
  // Radix moves `data-highlighted` with both pointer and keyboard, so the
  // two navigation modes cannot disagree about which item is current.
  'focus:bg-accent focus:text-accent-foreground ' +
  'data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground ' +
  'data-[disabled]:pointer-events-none data-[disabled]:opacity-50 ' +
  // An entry that is `aria-disabled` but still reachable (`RowActionMenuItem`'s `disabledReason`)
  // keeps the pointer, to show its reason; it says it is unavailable without dimming the reason.
  'aria-[disabled=true]:cursor-not-allowed ' +
  '[&_svg]:size-4 [&_svg]:shrink-0';

export const DropdownMenuItem = forwardRef<
  ElementRef<typeof DropdownMenuPrimitive.Item>,
  ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> & { destructive?: boolean }
>(({ className, destructive = false, ...props }, ref) => (
  <DropdownMenuPrimitive.Item
    ref={ref}
    className={cn(
      ITEM_CLASSES,
      destructive &&
        'text-destructive data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive',
      className,
    )}
    {...props}
  />
));
DropdownMenuItem.displayName = DropdownMenuPrimitive.Item.displayName;

/**
 * One choice of a pick-one-of-N menu (issue #1783): a `menuitemradio` whose
 * `aria-checked` Radix keeps in step with the enclosing
 * `DropdownMenuRadioGroup`'s `value`. The check mark at the end is drawn for
 * the checked entry only and is hidden from assistive technology, which hears
 * the state instead. Pass `textValue` when the entry's text does not start with
 * the word a typist would type (a flag, a code before the name).
 */
export const DropdownMenuRadioItem = forwardRef<
  ElementRef<typeof DropdownMenuPrimitive.RadioItem>,
  ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.RadioItem>
>(({ className, children, ...props }, ref) => (
  <DropdownMenuPrimitive.RadioItem ref={ref} className={cn(ITEM_CLASSES, 'pr-8', className)} {...props}>
    {children}
    <span aria-hidden="true" className="absolute right-2 flex size-4 items-center justify-center">
      <DropdownMenuPrimitive.ItemIndicator>
        <Check />
      </DropdownMenuPrimitive.ItemIndicator>
    </span>
  </DropdownMenuPrimitive.RadioItem>
));
DropdownMenuRadioItem.displayName = DropdownMenuPrimitive.RadioItem.displayName;

export const DropdownMenuLabel = forwardRef<
  ElementRef<typeof DropdownMenuPrimitive.Label>,
  ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.Label
    ref={ref}
    className={cn('px-2 py-1.5 text-xs font-medium text-muted-foreground', className)}
    {...props}
  />
));
DropdownMenuLabel.displayName = DropdownMenuPrimitive.Label.displayName;

export const DropdownMenuSeparator = forwardRef<
  ElementRef<typeof DropdownMenuPrimitive.Separator>,
  ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.Separator
    ref={ref}
    className={cn('-mx-1 my-1 h-px bg-border', className)}
    {...props}
  />
));
DropdownMenuSeparator.displayName = DropdownMenuPrimitive.Separator.displayName;

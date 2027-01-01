import { forwardRef, type SelectHTMLAttributes } from 'react';
import { cn } from '../lib/utils.js';

/**
 * Native `<select>` styled to match shadcn's input shape, with its own chevron. We deliberately
 * stay native here — the admin needs sturdy keyboard / accessibility
 * defaults more than custom popover chrome, and most lists are short
 * enums (status, kind, role). For richer pickers (combo / async-search),
 * swap in a Radix Select wrapper later.
 */
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, children, ...props }, ref) => {
    return (
      <select
        ref={ref}
        className={cn(
          'flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm',
          // The chevron is drawn here, not by the browser: the native arrow sits against the
          // border and does not keep to the field's padding. Two diagonal strokes in
          // `currentColor` make a `ChevronDown`-like V, so it follows the theme's text colour;
          // `pr-9` keeps room for it.
          'appearance-none pr-9 bg-no-repeat',
          'bg-[image:linear-gradient(45deg,transparent_calc(50%-0.75px),currentColor_calc(50%-0.75px),currentColor_calc(50%+0.75px),transparent_calc(50%+0.75px)),linear-gradient(-45deg,transparent_calc(50%-0.75px),currentColor_calc(50%-0.75px),currentColor_calc(50%+0.75px),transparent_calc(50%+0.75px))]',
          'bg-[position:calc(100%-18px)_50%,calc(100%-12px)_50%] bg-[size:6px_6px]',
          // A list box (`multiple`) shows its options, not a chevron. In forced colours the
          // background is dropped, so the browser's own arrow comes back.
          '[&[multiple]]:bg-none [&[multiple]]:pr-3 forced-colors:appearance-auto',
          'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
          'disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
        {...props}
      >
        {children}
      </select>
    );
  },
);
Select.displayName = 'Select';

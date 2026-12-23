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
          // border and does not keep to the field's padding. Two half-squares in `currentColor`
          // make it, so it follows the text colour in both themes; `pr-9` keeps room for it.
          'appearance-none pr-9 bg-no-repeat',
          'bg-[image:linear-gradient(45deg,transparent_50%,currentColor_50%),linear-gradient(135deg,currentColor_50%,transparent_50%)]',
          'bg-[position:calc(100%-17px)_50%,calc(100%-12px)_50%] bg-[size:5px_5px]',
          // A list box (`multiple`, or `size` above 1) shows its options, not a chevron.
          '[&[multiple]]:bg-none [&[multiple]]:pr-3',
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

import type { ReactNode } from 'react';

/**
 * The notice in place of a page that cannot be shown right now: what happened, one way to try
 * again, and what has not been lost. Shared by the outage page (`app/service-unavailable`) and the
 * error page (`app/error.tsx`).
 */
export function TryAgainNotice(props: {
  /** The state as a word, beside the icon: colour is never the only signal (WCAG 2.2 AA, 1.4.1). */
  status: string;
  heading: string;
  body: string;
  /** The one primary action; at least 44 px high. */
  action: ReactNode;
  retryHint: string;
  reassurance: string;
  /** Below everything else, e.g. the reference a support conversation can quote. */
  footnote?: ReactNode;
}): ReactNode {
  return (
    <section className="mx-auto flex max-w-[1360px] flex-col items-start px-[24px] pb-[96px] pt-[64px]">
      <div className="max-w-[62ch]">
        {/* Icon **and** word: the amber is a second signal, never the only one. */}
        <p className="m-0 inline-flex items-center gap-[8px] rounded-full border border-warn-soft bg-warn-soft px-[10px] py-[6px] font-mono text-[11px] uppercase tracking-[0.08em] text-warn">
          <svg
            aria-hidden="true"
            focusable="false"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
            <path d="M12 9v4" />
            <path d="M12 17h.01" />
          </svg>
          {props.status}
        </p>

        <h1 className="mb-[12px] mt-[20px] text-[clamp(28px,4vw,40px)] leading-[1.15] tracking-[-0.02em]">
          {props.heading}
        </h1>

        <p className="m-0 text-[15px] leading-[1.55] text-muted">{props.body}</p>

        {/* The single primary action in the view (Von Restorff). `min-h` is
            explicit rather than inherited from `.btn--lg`'s padding, because
            Fitts's floor is a measurement and not a side effect of type size. */}
        <p className="m-0 mt-[28px] flex flex-wrap items-center gap-[12px]">
          {props.action}
          <span className="text-[13px] text-muted">{props.retryHint}</span>
        </p>

        {/* One bounded region for the reassurance, so it reads as a unit rather
            than as a fourth paragraph of the explanation (Law of Common Region).
            This is the "end" of a bad experience and is what the buyer will
            remember of it (Peak-End Rule). */}
        <p className="m-0 mt-[32px] rounded-lg border border-line bg-surface-alt px-[16px] py-[14px] text-[14px] leading-[1.55] text-fg">
          {props.reassurance}
        </p>
        {props.footnote}
      </div>
    </section>
  );
}

/** The arrow on the retry action. */
export function RetryIcon(): ReactNode {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  );
}

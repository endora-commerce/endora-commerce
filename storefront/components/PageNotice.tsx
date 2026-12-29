import type { ReactNode } from 'react';

/**
 * A page that says what happened to the address that was opened, and the ways on: a status word, a
 * heading, one sentence and the actions. Rendered by the pages the middleware rewrites to.
 */
export function PageNotice({
  status,
  heading,
  body,
  children,
}: {
  readonly status: string;
  readonly heading: string;
  readonly body: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section className="mx-auto flex max-w-[1360px] flex-col items-start px-[24px] pb-[96px] pt-[64px]">
      <div className="max-w-[62ch]">
        <p className="m-0 inline-flex items-center gap-[8px] rounded-full border border-line bg-surface-alt px-[10px] py-[6px] font-mono text-[11px] uppercase tracking-[0.08em] text-muted">
          {status}
        </p>
        <h1 className="mb-[12px] mt-[20px] text-[clamp(28px,4vw,40px)] leading-[1.15] tracking-[-0.02em]">{heading}</h1>
        <p className="m-0 text-[15px] leading-[1.55] text-muted">{body}</p>
        <p className="m-0 mt-[28px] flex flex-wrap items-center gap-[12px]">{children}</p>
      </div>
    </section>
  );
}

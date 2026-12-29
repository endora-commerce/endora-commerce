'use client';

import { Component, Suspense, type ReactNode } from 'react';

/**
 * Issue #2681 — one checkout section's failure costs that section and nothing else: it renders
 * nothing in its place.
 *
 * Two boundaries, in the shape the Page Builder's block boundary measured
 * (`page-builder-core/src/contributions/block-boundary.tsx`): on the server a class error boundary is
 * never consulted, while `<Suspense>` makes React emit its fallback and carry on with the siblings;
 * on the client the error boundary **outside** the `<Suspense>` catches the retry's throw. The host
 * calls the section's `render` inside a `try` as well, so a throw at its top level never reaches here.
 */
class SectionErrorBoundary extends Component<{ readonly children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

export function CheckoutSectionBoundary({ children }: { children: ReactNode }): ReactNode {
  return (
    <SectionErrorBoundary>
      <Suspense fallback={null}>{children}</Suspense>
    </SectionErrorBoundary>
  );
}

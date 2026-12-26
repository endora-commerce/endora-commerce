import type { SurfaceChange } from './surface-change.js';

/**
 * Issue #3312 — the category changes of a commit, handed to the pricing generation as one. A
 * categories import announces one `category.updated.v1` per category it changed, and each bump
 * marks the prices of the category's products.
 */
export class CategoryUpdateBatch {
  private readonly ids = new Set<string>();
  private unreadable = false;
  private lastPass: Promise<void> = Promise.resolve();

  constructor(private readonly bump: (change: SurfaceChange) => Promise<void>) {}

  /** `null` for a payload that names no category: every profile is marked. */
  collect(categoryId: string | null): void {
    if (categoryId === null) this.unreadable = true;
    else this.ids.add(categoryId);
  }

  /**
   * Bump once for everything collected. Resolves once every change collected before the call is
   * marked, by this pass or by the one another commit's signal started: passes run one after another.
   */
  markCollected(): Promise<void> {
    this.lastPass = this.lastPass.catch(() => undefined).then(async () => {
      if (this.ids.size === 0 && !this.unreadable) return;
      const change: SurfaceChange = this.unreadable ? { kind: 'all' } : { kind: 'categories', categoryIds: [...this.ids] };
      this.ids.clear();
      this.unreadable = false;
      await this.bump(change);
    });
    return this.lastPass;
  }
}

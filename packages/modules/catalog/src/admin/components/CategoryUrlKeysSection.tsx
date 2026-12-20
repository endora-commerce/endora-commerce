import type { ReactNode } from 'react';
import type { ScopedWriteOp } from '@endora-commerce/contracts';
import type { StagedUrlKeys } from '../lib/category-url-keys.js';

export interface CategoryUrlKeysSectionProps {
  categoryId: string;
  globalKey: string;
  canWrite: boolean;
  staged: StagedUrlKeys;
  onStage(scopeId: string, op: ScopedWriteOp<string> | undefined): void;
  errors: Readonly<Record<string, string>>;
}

export function CategoryUrlKeysSection(_props: CategoryUrlKeysSectionProps): ReactNode {
  return null;
}

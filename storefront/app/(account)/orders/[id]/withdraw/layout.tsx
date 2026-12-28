import type { ReactNode } from 'react';
import { requireModulePresent } from '../../../../../lib/module-gate';

/** The withdrawal function belongs to `returns`; while it is off its pages answer not-found (issue #905). */
export default async function WithdrawalLayout({ children }: { children: ReactNode }): Promise<ReactNode> {
  await requireModulePresent('returns');
  return children;
}

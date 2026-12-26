/**
 * The files a demo reset leaves to remove once it has committed (issue #2700).
 *
 * Object storage takes no part in a database transaction. Removed before the
 * commit, a file would be missing for a row a rollback had brought back;
 * removed after it, the worst outcome is a file left over, and that is
 * reported by name. So nothing here throws: the reset is done.
 */
import type { StoredFileRef, StoredFileRemoval } from '@endora-commerce/contracts';

import type { DemoStoredFiles } from './runner.js';

/** The method every port named by {@link DemoStoredFiles} has. */
interface StoredFileRemover {
  removeStoredFiles(files: readonly StoredFileRef[]): Promise<StoredFileRemoval>;
}

export interface RemoveDemoStoredFilesInput {
  readonly storedFiles: readonly DemoStoredFiles[];
  readonly isPresent: (moduleId: string) => boolean;
  /** The composition's own, not the reset transaction's. */
  readonly contextFor: (moduleId: string) => unknown;
}

async function removeOne(
  group: DemoStoredFiles,
  input: RemoveDemoStoredFilesInput,
): Promise<StoredFileRemoval> {
  const keepAll = (reason: string): StoredFileRemoval => ({
    removed: 0,
    kept: group.files.map((file) => ({ ...file, reason })),
  });
  if (!input.isPresent(group.moduleId)) return keepAll(`'${group.moduleId}' is not present in this instance`);
  try {
    const context = input.contextFor(group.moduleId) as { cradle(): Record<string, unknown> };
    const port = context.cradle()[group.port] as StoredFileRemover;
    return await port.removeStoredFiles(group.files);
  } catch (error) {
    // Reported, whatever it is, a switched-off module included: the rows are
    // gone and committed, and these names are the only record of the files.
    return keepAll(error instanceof Error ? error.message : String(error));
  }
}

/** Remove the files, and answer what the operator reads about them; empty when there were none. */
export async function removeDemoStoredFiles(input: RemoveDemoStoredFilesInput): Promise<string> {
  const lines: string[] = [];
  for (const group of input.storedFiles) {
    if (group.files.length === 0) continue;
    const { removed, kept } = await removeOne(group, input);
    lines.push(`  ${group.moduleId} — ${removed} removed${kept.length === 0 ? '' : `, ${kept.length} left`}`);
    for (const file of kept) lines.push(`      left: ${file.backend} ${file.locator} — ${file.reason}`);
  }
  if (lines.length === 0) return '';
  return `\nFiles in storage:\n${lines.join('\n')}\n`;
}

import type { CategoryChannelUrlKeyWrite, CategoryUrlKeysResponse, ScopedWriteOp } from '@endora-commerce/contracts';

export type CategoryUrlKeys = CategoryUrlKeysResponse['data'];
export type StagedUrlKeys = Readonly<Record<string, ScopedWriteOp<string>>>;
export const GLOBAL_URL_KEY_SCOPE = 'global';

export function urlKeyScopeId(_channelId: string | null, _languageCode: string | null): string {
  return '';
}

export async function getCategoryUrlKeys(_categoryId: string): Promise<CategoryUrlKeys> {
  throw new Error('not implemented');
}

export async function disableFormerSpelling(_categoryId: string, _renameId: string): Promise<void> {
  throw new Error('not implemented');
}

export function channelUrlKeysOf(_staged: StagedUrlKeys): CategoryChannelUrlKeyWrite[] {
  return [];
}

export function categoryWriteBody(
  base: Record<string, unknown>,
  _keys: { staged?: StagedUrlKeys; confirmRedirectShadows?: readonly string[] } = {},
): Record<string, unknown> {
  return base;
}

type Translate = (key: string, params?: Record<string, string>) => string;

export function urlKeyFieldErrors(_err: unknown, _t: Translate): Record<string, string> | null {
  return null;
}

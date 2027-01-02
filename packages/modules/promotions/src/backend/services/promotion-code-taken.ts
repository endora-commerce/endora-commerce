import { UniqueConstraintViolationException } from '@mikro-orm/core';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/** `promotionCode`, because `details.code` is the envelope's refusal-token slot (issue #628). */
export const codeTaken = (code: string): HttpError =>
  new HttpError(409, ERROR_CODES.PROMOTION_CODE_TAKEN, `Another promotion has the code ${code}.`, { promotionCode: code });

/**
 * Whether the database refused the code of a promotion, and not another unique value: a hook module
 * writes on the same transaction.
 */
function isCodeUniqueViolation(error: unknown): boolean {
  if (!(error instanceof UniqueConstraintViolationException)) return false;
  let cursor: unknown = error;
  for (let depth = 0; cursor !== null && typeof cursor === 'object' && depth < 5; depth += 1) {
    const named = (cursor as { constraint?: unknown }).constraint;
    if (typeof named === 'string') return named === 'promotions_code_unique';
    const wrapped = cursor as { previous?: unknown; cause?: unknown };
    cursor = wrapped.previous ?? wrapped.cause;
  }
  return false;
}

/** Runs a write; a code another write took since the check is refused as the check refuses it (issue #4014). */
export async function refusingTakenCode<T>(input: { code?: string | null }, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (input.code && isCodeUniqueViolation(error)) throw codeTaken(input.code);
    throw error;
  }
}

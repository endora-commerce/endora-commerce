import type { FastifyRequest } from 'fastify';

/**
 * Issue #2143 — each line a cart left out with its reason worded for the reader, from this
 * module's bundle. Added to the answer only: the lines a basket keeps in its metadata stay codes.
 */
export async function withDroppedLineMessages<T extends { reason: string; minimum?: number | undefined }>(
  request: Pick<FastifyRequest, 'responseMessage'>,
  lines: readonly T[],
): Promise<Array<T & { message?: string }>> {
  return Promise.all(
    lines.map(async (line) => {
      const message = await request.responseMessage({
        moduleId: 'carts',
        key: `droppedLine.${line.reason}`,
        ...(line.minimum !== undefined ? { params: { minimum: line.minimum } } : {}),
      });
      return message === null ? line : { ...line, message };
    }),
  );
}

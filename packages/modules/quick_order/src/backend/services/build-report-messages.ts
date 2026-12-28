import type { FastifyRequest } from 'fastify';
import type { QuickOrderBuildReportLine, QuickOrderBuildResponse } from '@endora-commerce/contracts';

type MessageRef = Parameters<FastifyRequest['responseMessage']>[0];

/**
 * The sentence of a line the build did not add. A `refused` line is worded by the code's owner; a
 * `product_not_found` one says only that, so the causes it stands for cannot be told apart.
 */
function sentenceOf(line: QuickOrderBuildReportLine): MessageRef {
  if (line.reason === 'refused') return { code: line.code };
  if (line.reason === 'product_not_found') return { moduleId: 'quick_order', key: 'buildReport.product_not_found' };
  const { minimum, packagingUnitName: unit } = line;
  if (line.kind === 'pieces') return { moduleId: 'quick_order', key: 'buildReport.belowMinimumPieces', params: { minimum } };
  return unit
    ? { moduleId: 'quick_order', key: 'buildReport.belowMinimumUnits', params: { minimum, unit } }
    : { moduleId: 'quick_order', key: 'buildReport.belowMinimumUnitsUnnamed', params: { minimum } };
}

/** Issue #2143 — a build's answer with each line it did not add worded for the reader. */
export async function withBuildReportMessages(
  request: Pick<FastifyRequest, 'responseMessage'>,
  response: QuickOrderBuildResponse,
): Promise<QuickOrderBuildResponse> {
  if (!response.rejected) return response;
  const rejected = await Promise.all(
    response.rejected.map(async (line) => {
      const message = await request.responseMessage(sentenceOf(line));
      return message === null ? line : { ...line, message };
    }),
  );
  return { ...response, rejected };
}

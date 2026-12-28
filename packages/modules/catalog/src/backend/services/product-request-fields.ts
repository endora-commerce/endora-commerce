import type { FastifyRequest } from 'fastify';
import { ERROR_CODES, PRODUCT_FIELDS_WRITTEN_ELSEWHERE } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

import type { Product } from '../entities/product.entity.js';
import { findLinkableAsset, type LinkableAssetReader } from './linkable-asset.js';
import { assertVirtualDownloadFields, ProductTypeValidationError } from './product-type-validations.js';

/**
 * Issue #3600 — a product request field is written or refused, never ignored. This file holds the
 * refusal of the fields that have an endpoint of their own, and the one check of a changed download,
 * shared by the product update and the scoped save.
 */

type ElsewhereField = keyof typeof PRODUCT_FIELDS_WRITTEN_ELSEWHERE;

const asksForNothing = (value: unknown): boolean =>
  value === undefined || value === null || (Array.isArray(value) && value.length === 0);

function fieldWrittenElsewhere(body: unknown): ElsewhereField | undefined {
  if (body === null || typeof body !== 'object') return undefined;
  const named = body as Readonly<Record<string, unknown>>;
  return (Object.keys(PRODUCT_FIELDS_WRITTEN_ELSEWHERE) as ElsewhereField[]).find((field) => !asksForNothing(named[field]));
}

/** Refuses a request that names a field a product write does not take, saying where it is written. */
export function refuseFieldsWrittenElsewhere(body: unknown): void {
  const field = fieldWrittenElsewhere(body);
  if (field === undefined) return;
  const endpoint = PRODUCT_FIELDS_WRITTEN_ELSEWHERE[field];
  throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, `"${field}" is not written with the product. Use ${endpoint}.`, {
    field,
    endpoint,
  });
}

/**
 * The bodies as they were sent. The request schemas strip names they do not declare, so
 * `preValidation` keeps the body and the handler — after the permission check — refuses it.
 */
const sentBodies = new WeakMap<FastifyRequest, unknown>();
export const noteSentBody = async (request: FastifyRequest): Promise<void> => {
  sentBodies.set(request, request.body);
};
export function refuseNotedFieldsWrittenElsewhere(request: FastifyRequest): void {
  refuseFieldsWrittenElsewhere(sentBodies.get(request));
}

export type DownloadProblem =
  | { readonly kind: 'rule'; readonly message: string }
  | { readonly kind: 'file'; readonly assetId: string };

/**
 * What is wrong with a product's download after `change`, or `null`: a virtual product has exactly
 * one of file and address, any other type neither (feature 002, T047), and a file the library does
 * not show the caller answers as a missing one (feature 166, FR-006). An absent member keeps the
 * stored value; the file is looked up only when it changes. A change that names neither is not
 * judged, so a row that broke the rule earlier can still be edited.
 */
export async function downloadProblem(
  assets: LinkableAssetReader | undefined,
  product: Pick<Product, 'type' | 'downloadAssetId' | 'downloadUrl'>,
  change: { readonly downloadAssetId?: string | null | undefined; readonly downloadUrl?: string | null | undefined },
): Promise<DownloadProblem | null> {
  if (change.downloadAssetId === undefined && change.downloadUrl === undefined) return null;
  const stored = product.downloadAssetId ?? null;
  const downloadAssetId = change.downloadAssetId === undefined ? stored : change.downloadAssetId;
  const downloadUrl = change.downloadUrl === undefined ? (product.downloadUrl ?? null) : change.downloadUrl;
  try {
    assertVirtualDownloadFields({ type: product.type, downloadAssetId, downloadUrl });
  } catch (error) {
    if (error instanceof ProductTypeValidationError) return { kind: 'rule', message: error.message };
    throw error;
  }
  if (downloadAssetId === null || downloadAssetId === stored) return null;
  const asset = assets ? await findLinkableAsset(assets, downloadAssetId) : null;
  return asset ? null : { kind: 'file', assetId: downloadAssetId };
}

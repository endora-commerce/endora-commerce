import { apiClient } from '@endora-commerce/admin-kit/lib';
import type {
  FormLayoutDetail,
  FormLayoutFieldInput,
  FormLayoutListResponse,
  FormLayoutUndoResponse,
  FormLayoutWriteResponse,
} from '@endora-commerce/contracts';

const BASE = '/api/v1/admin/custom-fields/forms';
const formPath = (formId: string): string => `${BASE}/${encodeURIComponent(formId)}`;

/**
 * The operator form layout's admin API (`specs/193-admin-form-extensions/`
 * `contracts/operator-form-layout.md` §2). Its answers are bare, not wrapped
 * in `{ data }`: the shapes are `FormLayout*Schema` in contracts.
 */
export const formLayoutClient = {
  /** `custom_fields:read`. */
  list: (): Promise<FormLayoutListResponse> => apiClient.get<FormLayoutListResponse>(BASE),
  /** `custom_fields:read`; `404` for a form nobody declares (D-300.46). */
  get: (formId: string): Promise<FormLayoutDetail> => apiClient.get<FormLayoutDetail>(formPath(formId)),
  /** `custom_fields:forms` — each entry is its row's whole operator state (D-300.44). */
  set: (formId: string, fields: readonly FormLayoutFieldInput[]): Promise<FormLayoutWriteResponse> =>
    apiClient.put<FormLayoutWriteResponse>(formPath(formId), { fields }),
  /** `custom_fields:forms` — absent `keys`: every row of the form. */
  reset: (formId: string, keys?: readonly string[]): Promise<FormLayoutWriteResponse> =>
    apiClient.post<FormLayoutWriteResponse>(`${formPath(formId)}/reset`, keys === undefined ? {} : { keys }),
  /** `custom_fields:forms` — the server keeps the revert state; only the id travels (D-300.43). */
  undo: (operationId: string): Promise<FormLayoutUndoResponse> =>
    apiClient.post<FormLayoutUndoResponse>(`${BASE}/operations/${encodeURIComponent(operationId)}/undo`, {}),
};

import type { FormExtensionsResponse } from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * The *Form extensions* screen's backend (`specs/193-admin-form-extensions/`
 * FR-072, `contracts/form-extensions-screen.md` §1): every declared form and
 * what each module declares on it, switched-off modules included. Behind
 * `platform.modules.read`, as the command-hook plan is.
 */

export const FORM_EXTENSIONS_READ = 'platform.modules.read';

export async function getFormExtensions(): Promise<FormExtensionsResponse> {
  return apiClient.get<FormExtensionsResponse>('/api/v1/admin/form-extensions');
}

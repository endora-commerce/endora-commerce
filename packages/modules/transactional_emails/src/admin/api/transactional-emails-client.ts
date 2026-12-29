import { apiClient } from '@endora-commerce/admin-kit/lib';
import type {
  CreateEmailBlockRequest,
  CreateEmailTemplateRequest,
  EmailBlockDetail,
  EmailBlockSummary,
  EmailBranding,
  EmailBrandingField,
  EmailEmbedPreview,
  EmailEmbedPreviewQuery,
  EmailPageBuilderDescriptor,
  EmailTemplateDetail,
  EmailTemplateSummary,
  PatchEmailBlockRequest,
  PatchEmailTemplateRequest,
  PreviewEmailResponse,
  PutEmailBlockContentRequest,
  PutEmailBrandingRequest,
  PutEmailContentRequest,
  ResolvedEmailContent,
  SetTransactionalEmailActiveRequest,
  TransactionalEmailDetail,
  TransactionalEmailSummary,
} from '@endora-commerce/contracts';

type Wrap<T> = { data: T };
const unwrap = <T>(p: Promise<Wrap<T>>): Promise<T> => p.then((r) => r.data);

const BASE = '/api/v1/admin/transactional-emails';

function scopeQs(salesChannelId: string | null, language?: string): string {
  const params = new URLSearchParams();
  if (salesChannelId) params.set('salesChannelId', salesChannelId);
  if (language) params.set('language', language);
  const s = params.toString();
  return s ? `?${s}` : '';
}

/** Typed admin client for the transactional_emails module (feature 047). */
export const transactionalEmailsClient = {
  pageBuilderConfig: (): Promise<EmailPageBuilderDescriptor> =>
    unwrap(apiClient.get<Wrap<EmailPageBuilderDescriptor>>(`${BASE}/page-builder/config`)),

  // Definitions
  list: (): Promise<{ items: TransactionalEmailSummary[] }> =>
    unwrap(apiClient.get<Wrap<{ items: TransactionalEmailSummary[] }>>(BASE)),

  get: (code: string, salesChannelId: string | null, language?: string): Promise<TransactionalEmailDetail> =>
    unwrap(apiClient.get<Wrap<TransactionalEmailDetail>>(`${BASE}/${encodeURIComponent(code)}${scopeQs(salesChannelId, language)}`)),

  saveContent: (
    code: string,
    salesChannelId: string | null,
    language: string,
    body: PutEmailContentRequest,
  ): Promise<ResolvedEmailContent> =>
    unwrap(
      apiClient.put<Wrap<ResolvedEmailContent>>(
        `${BASE}/${encodeURIComponent(code)}/content${scopeQs(salesChannelId, language)}`,
        body,
      ),
    ),

  resetContent: (code: string, salesChannelId: string | null, language: string): Promise<ResolvedEmailContent> =>
    unwrap(
      apiClient.delete<Wrap<ResolvedEmailContent>>(
        `${BASE}/${encodeURIComponent(code)}/content${scopeQs(salesChannelId, language)}`,
      ),
    ),

  /**
   * Issue #89 — switch one email on or off. No optimistic update: the server's
   * recomputed summary is what the list re-renders from, so a refusal or a
   * protection the client did not know about cannot leave a stale toggle on
   * screen.
   */
  setActive: (code: string, active: boolean): Promise<TransactionalEmailSummary> =>
    unwrap(
      apiClient.post<Wrap<TransactionalEmailSummary>>(
        `${BASE}/${encodeURIComponent(code)}/activation`,
        { active } satisfies SetTransactionalEmailActiveRequest,
      ),
    ),

  preview: (
    code: string,
    body: { salesChannelId?: string; language?: string; draftSubject?: string; draftContent?: unknown },
  ): Promise<PreviewEmailResponse> =>
    unwrap(apiClient.post<Wrap<PreviewEmailResponse>>(`${BASE}/${encodeURIComponent(code)}/preview`, body)),

  /** Issue #3776 — every block and template as a send would draw it, for the editor's preview. */
  previewEmbeds: (query: EmailEmbedPreviewQuery): Promise<EmailEmbedPreview> => {
    const params = new URLSearchParams({ language: query.language });
    if (query.salesChannelId) params.set('salesChannelId', query.salesChannelId);
    if (query.fallbackLanguage) params.set('fallbackLanguage', query.fallbackLanguage);
    return unwrap(apiClient.get<Wrap<EmailEmbedPreview>>(`${BASE}/embeds?${params.toString()}`));
  },

  // Branding (read + write)
  branding: (salesChannelId: string | null): Promise<EmailBranding> =>
    unwrap(apiClient.get<Wrap<EmailBranding>>(`${BASE}/branding${scopeQs(salesChannelId)}`)),
  putBranding: (salesChannelId: string | null, body: PutEmailBrandingRequest): Promise<EmailBranding> =>
    unwrap(apiClient.put<Wrap<EmailBranding>>(`${BASE}/branding${scopeQs(salesChannelId)}`, body)),
  /** Issue #1588 — the channel inherits the all-channels value of each field again. */
  resetBranding: (salesChannelId: string, fields: readonly EmailBrandingField[]): Promise<EmailBranding> => {
    const params = new URLSearchParams({ salesChannelId, fields: fields.join(',') });
    return unwrap(apiClient.delete<Wrap<EmailBranding>>(`${BASE}/branding?${params.toString()}`));
  },

  // Blocks
  listBlocks: (salesChannelId?: string): Promise<{ items: EmailBlockSummary[] }> =>
    unwrap(apiClient.get<Wrap<{ items: EmailBlockSummary[] }>>(`${BASE}/blocks${scopeQs(salesChannelId ?? null)}`)),
  getBlock: (id: string): Promise<EmailBlockDetail> =>
    unwrap(apiClient.get<Wrap<EmailBlockDetail>>(`${BASE}/blocks/${encodeURIComponent(id)}`)),
  createBlock: (body: CreateEmailBlockRequest): Promise<EmailBlockDetail> =>
    unwrap(apiClient.post<Wrap<EmailBlockDetail>>(`${BASE}/blocks`, body)),
  patchBlock: (id: string, body: PatchEmailBlockRequest): Promise<EmailBlockDetail> =>
    unwrap(apiClient.patch<Wrap<EmailBlockDetail>>(`${BASE}/blocks/${encodeURIComponent(id)}`, body)),
  putBlockContent: (id: string, language: string, body: PutEmailBlockContentRequest): Promise<EmailBlockDetail> =>
    unwrap(apiClient.put<Wrap<EmailBlockDetail>>(`${BASE}/blocks/${encodeURIComponent(id)}/content/${language}`, body)),
  deleteBlock: (id: string): Promise<void> =>
    apiClient.delete(`${BASE}/blocks/${encodeURIComponent(id)}`).then(() => undefined),

  // Templates
  listTemplates: (salesChannelId?: string): Promise<{ items: EmailTemplateSummary[] }> =>
    unwrap(apiClient.get<Wrap<{ items: EmailTemplateSummary[] }>>(`${BASE}/templates${scopeQs(salesChannelId ?? null)}`)),
  getTemplate: (id: string): Promise<EmailTemplateDetail> =>
    unwrap(apiClient.get<Wrap<EmailTemplateDetail>>(`${BASE}/templates/${encodeURIComponent(id)}`)),
  createTemplate: (body: CreateEmailTemplateRequest): Promise<EmailTemplateDetail> =>
    unwrap(apiClient.post<Wrap<EmailTemplateDetail>>(`${BASE}/templates`, body)),
  patchTemplate: (id: string, body: PatchEmailTemplateRequest): Promise<EmailTemplateDetail> =>
    unwrap(apiClient.patch<Wrap<EmailTemplateDetail>>(`${BASE}/templates/${encodeURIComponent(id)}`, body)),
  putTemplateContent: (id: string, language: string, body: PutEmailBlockContentRequest): Promise<EmailTemplateDetail> =>
    unwrap(apiClient.put<Wrap<EmailTemplateDetail>>(`${BASE}/templates/${encodeURIComponent(id)}/content/${language}`, body)),
  deleteTemplate: (id: string): Promise<void> =>
    apiClient.delete(`${BASE}/templates/${encodeURIComponent(id)}`).then(() => undefined),
};

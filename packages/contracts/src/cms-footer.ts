import { z } from 'zod';
import { cmsPageStatusSchema } from './cms.js';

/**
 * The CMS pages a sales channel's footer links to, chosen by an operator (issue #3044).
 *
 * - `support` is the storefront's own choice until the operator makes one: `null` keeps the default
 *   links, an empty list links no page, and a list replaces the default.
 * - `legal` only adds and orders. The storefront links the terms, the privacy policy and the cookies
 *   page whenever they are published, whatever is chosen here.
 *
 * Links the shop itself needs, such as the contact page, are no part of either.
 */

/** The most pages one group may hold. */
export const CMS_FOOTER_PAGES_MAX = 10;

const pageIdsSchema = z.array(z.string().uuid()).max(CMS_FOOTER_PAGES_MAX);

/** `PUT /api/v1/admin/cms/footer-pages/:salesChannelId`. `support: null` with no legal page goes back to the default. */
export const putCmsFooterPagesRequestSchema = z
  .object({
    support: pageIdsSchema.nullable(),
    legal: pageIdsSchema,
    /** The `version` last read; 0 when nothing was ever saved. */
    expectedVersion: z.number().int().min(0),
  })
  .superRefine(({ support, legal }, ctx) => {
    // One page, one place in the footer.
    const seen = new Set<string>();
    for (const [group, ids] of [['support', support ?? []], ['legal', legal]] as const) {
      ids.forEach((id, index) => {
        if (seen.has(id)) ctx.addIssue({ code: 'custom', path: [group, index], message: 'The page is chosen twice.' });
        seen.add(id);
      });
    }
  });
export type PutCmsFooterPagesRequest = z.infer<typeof putCmsFooterPagesRequestSchema>;

/** A chosen page as the admin screen shows it. */
export const cmsFooterPageChoiceSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  status: cmsPageStatusSchema,
  /** Published on this sales channel, so the footer links it. */
  linked: z.boolean(),
});
export type CmsFooterPageChoice = z.infer<typeof cmsFooterPageChoiceSchema>;

/** What `GET` and `PUT /api/v1/admin/cms/footer-pages/:salesChannelId` answer. A deleted page is left out. */
export const cmsFooterPagesAdminReadSchema = z.object({
  salesChannelId: z.string().uuid(),
  support: z.array(cmsFooterPageChoiceSchema).nullable(),
  legal: z.array(cmsFooterPageChoiceSchema),
  version: z.number().int().min(0),
});
export type CmsFooterPagesAdminRead = z.infer<typeof cmsFooterPagesAdminReadSchema>;

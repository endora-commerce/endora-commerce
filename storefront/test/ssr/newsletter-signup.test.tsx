import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { PublicNewsletterConsent } from '@endora-commerce/contracts';
import { CatalogPreviewProvider } from '@endora-commerce/cms-components/components/catalog-preview-context';
import { blockDataKey, newsletterConsentsDataRequest, type BlockData } from '@endora-commerce/cms-components/utils/block-data';
import { CmsRenderProvider } from '@endora-commerce/cms-components/components/render-context';
import { BlockRenderScope } from '../../components/BlockRenderScope';
import { PageBuilderRender } from '../../components/PageBuilderRender';
import { cmsRenderLocation } from '../../lib/page-builder/render-location';

/**
 * `newsletter.Signup` on a storefront page (`specs/163-page-builder-marketing-pages/`
 * US7, FR-029, research R-17): the form, its topics and its consent are in the
 * server HTML and post to the storefront's `/newsletter/subscribe`; the outcome
 * the handler put on the URL is shown without JavaScript; and while the
 * newsletter module is absent, customers see nothing in its place (US7
 * acceptance 2, Principle XVII).
 *
 * Harness: `renderToString`, as `blog-latest-posts.test.tsx`.
 *
 * Feature 196 (`specs/196-newsletter-consents/` T042, FR-015, FR-017): the consents are the
 * newsletter's definitions, resolved on the server as block data through the storefront's own
 * reader (`getNewsletterConsents`, stubbed here), so the server HTML — what a visitor without
 * JavaScript gets — holds one checkbox per applicable definition; the block's legacy
 * `consentLabel` is not shown.
 */

const consents: PublicNewsletterConsent[] = [];
let unread = false;
const consentReads: unknown[] = [];

vi.mock('../../lib/api/newsletter', () => ({
  getNewsletterConsents: async (ctx: unknown) => {
    consentReads.push(ctx);
    return unread ? null : consents;
  },
}));

const { resolveBlockDataFor } = await import('../../lib/page-builder/block-data');

function definition(code: string, required: boolean, words: string): PublicNewsletterConsent {
  return {
    code,
    type: 'marketing',
    required,
    position: 0,
    text: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: words }] }] },
    language: 'en-US',
  };
}

// The sign-up inside a top-level `cms.Section`, whose anchor is the way back
// (plan § Owner ruling 2026-10-23: anchors live on the Section).
const DOCUMENT = {
  root: { props: {} },
  content: [
    {
      type: 'cms.Section',
      props: {
        id: 'section-newsletter',
        anchor: 'newsletter',
        content: [
          {
            type: 'newsletter.Signup',
            props: {
              id: 'signup',
              heading: 'Stay in the loop',
              buttonLabel: 'Sign up',
              topics: [{ label: 'Offers', tagCode: 'offers' }],
              consentLabel: 'I accept the newsletter terms.',
              messages: { pending: 'Check your inbox to confirm.' },
            },
          },
        ],
      },
    },
  ],
  zones: {},
};

/** The channel asks for no consent. */
const NO_CONSENTS: BlockData = { [blockDataKey(newsletterConsentsDataRequest())]: { items: [] } };

function ssr(options: { absent?: readonly string[]; query?: Record<string, string>; data?: BlockData } = {}): string {
  return renderToString(
    <BlockRenderScope presence={{ absent: [...(options.absent ?? [])] }} language="en-US">
      <CmsRenderProvider
        embeds={{ blocks: {}, templates: {} }}
        location={cmsRenderLocation('/landing', options.query ?? {})}
      >
        <CatalogPreviewProvider data={options.data ?? NO_CONSENTS}>
          <PageBuilderRender data={DOCUMENT} />
        </CatalogPreviewProvider>
      </CmsRenderProvider>
    </BlockRenderScope>,
  );
}

describe('newsletter.Signup on a storefront page', () => {
  it('server-renders the form posting to /newsletter/subscribe, with its topics, consent and way back', () => {
    const html = ssr();
    expect(html).toContain('action="/newsletter/subscribe"');
    expect(html).toContain('method="post"');
    expect(html).toContain('name="returnTo" value="/landing"');
    expect(html).toContain('name="anchor" value="newsletter"');
    expect(html).toContain('name="topics" value="offers"');
    expect(html).toContain('name="blockId" value="pb-signup-signup"');
    // Feature 196 (FR-021): the legacy label is kept in storage and never shown.
    expect(html).not.toContain('I accept the newsletter terms.');
    expect(html).toContain('id="newsletter"');
  });

  it('server-renders one checkbox per applicable definition from the resolved block data (T042)', async () => {
    consents.splice(0, consents.length, definition('newsletter_marketing', true, 'Send me the newsletter'), definition('partner_offers', false, 'Partner offers'));
    consentReads.length = 0;
    const ctx = { salesChannelCode: 'b2c', locale: 'pl-PL' };
    const data = await resolveBlockDataFor([DOCUMENT], ctx, { isPresent: () => true } as never);
    expect(consentReads).toEqual([ctx]);
    const html = ssr({ data });
    // The required definition, unselected by the block, is rendered; the optional one is not (FR-015).
    expect(html).toContain('name="consents" value="newsletter_marketing"');
    expect(html).toContain('Send me the newsletter');
    expect(html).not.toContain('value="partner_offers"');
  });

  it('marks the missing consent of a no-JS refusal in the server HTML (FR-017)', async () => {
    consents.splice(0, consents.length, definition('newsletter_marketing', true, 'Send me the newsletter'));
    const data = await resolveBlockDataFor([DOCUMENT], { locale: 'en-US' }, { isPresent: () => true } as never);
    const html = ssr({ data, query: { newsletter: 'error', reason: 'consent', missing: 'newsletter_marketing', nlBlock: 'pb-signup-signup' } });
    expect(html).toMatch(/value="newsletter_marketing"[^>]*aria-invalid="true"|aria-invalid="true"[^>]*value="newsletter_marketing"/);
  });

  it('says that signing up is not possible when the definitions cannot be read (issue #3178)', async () => {
    unread = true;
    const data = await resolveBlockDataFor([DOCUMENT], { locale: 'en-US' }, { isPresent: () => true } as never);
    unread = false;
    const html = ssr({ data });
    expect(html).toContain('Stay in the loop');
    expect(html).not.toContain('<form');
    expect(html).toContain('The sign-up is not available right now.');
  });

  it('does not read the consents while the newsletter is absent', async () => {
    consentReads.length = 0;
    const data = await resolveBlockDataFor([DOCUMENT], { locale: 'en-US' }, { isPresent: (id: string) => id !== 'newsletter' } as never);
    expect(consentReads).toEqual([]);
    expect(data).toEqual({});
  });

  it('shows the outcome on the URL without JavaScript, and drops it from the way back', () => {
    const html = ssr({ query: { newsletter: 'pending', ref: 'mail' } });
    expect(html).toContain('Check your inbox to confirm.');
    expect(html).toContain('name="returnTo" value="/landing?ref=mail"');
  });

  it('renders nothing of the sign-up while the newsletter module is absent', () => {
    const html = ssr({ absent: ['newsletter'] });
    expect(html).not.toContain('/newsletter/subscribe');
    expect(html).not.toContain('Stay in the loop');
  });
});

import { tForLocale } from '../../lib/i18n/messages';
import { visibleText } from './assertions';

/**
 * SC-003 of `specs/215-product-reviews/`: on a product page with reviews, the number stated, the
 * reviews listed and the structured data agree.
 *
 * It reads the served HTML and nothing else, so one judgement serves a page rendered in a unit test
 * and a page of a running storefront (`test/conformance-writes/product-reviews.spec.ts`).
 */

interface ReviewLd {
  readonly author?: { readonly name?: string };
  readonly name?: string;
  readonly reviewBody?: string;
}
interface ProductLd {
  readonly '@type'?: string;
  readonly aggregateRating?: { readonly ratingCount?: number; readonly ratingValue?: number };
  readonly review?: readonly ReviewLd[];
}

const withoutScripts = (html: string): string => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, ' ');

function productsOf(html: string): readonly ProductLd[] {
  return [...html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/giu)]
    .map((block) => JSON.parse(block[1]!) as ProductLd)
    .filter((data) => data['@type'] === 'Product');
}

/** What is wrong with a page that has reviews to show; empty when its three statements agree. */
export function reviewDisagreements(html: string, locale: string): readonly string[] {
  const t = tForLocale(locale);
  const products = productsOf(html);
  if (products.length !== 1) return [`the page states ${products.length} Product objects, not one`];
  const { aggregateRating, review: stated = [] } = products[0]!;
  const count = aggregateRating?.ratingCount;
  const average = aggregateRating?.ratingValue;
  if (count === undefined || average === undefined) return ['the structured data states no rating'];

  const markup = withoutScripts(html);
  const summary = /<a\b[^>]*href="#reviews"[^>]*>([\s\S]*?)<\/a>/iu.exec(markup)?.[1];
  const section = /<section\b[^>]*id="reviews"[^>]*>([\s\S]*?)<\/section>/iu.exec(markup)?.[1];
  if (summary === undefined) return ['the page shows no rating beside the product’s number'];
  if (section === undefined) return ['the page shows no reviews section'];

  const wrong: string[] = [];
  const text = t.plural('reviews.section.count', count);
  if (visibleText(summary) !== text) {
    wrong.push(`the structured data counts ${count} and the summary reads “${visibleText(summary)}”`);
  }
  const figures = visibleText(section.split('<ul')[0]!);
  const shownAverage = average.toLocaleString(locale, { minimumFractionDigits: 1 });
  if (!figures.includes(` ${shownAverage} `) || !figures.endsWith(` ${text}`)) {
    wrong.push(`the structured data states ${shownAverage} from ${text} and the section reads “${figures}”`);
  }

  const listed = [...section.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/giu)].map((article) => visibleText(article[1]!));
  if (listed.length === 0) wrong.push('the section lists no review');
  if (listed.length > count) wrong.push(`the section lists ${listed.length} reviews and states ${count}`);
  // A review needs an author in structured data, so an anonymous one is counted and listed only.
  const named = listed.filter((review) => !review.includes(t('reviews.anonymous')));
  if (named.length !== stated.length) {
    wrong.push(`the section lists ${named.length} named reviews and the structured data ${stated.length}`);
    return wrong;
  }
  stated.forEach((review, index) => {
    for (const part of [review.author?.name, review.name, review.reviewBody]) {
      if (part !== undefined && !named[index]!.includes(part.replace(/\s+/gu, ' ').trim())) {
        wrong.push(`review ${index + 1} of the structured data says “${part}”, which the listed one does not`);
      }
    }
  });
  return wrong;
}

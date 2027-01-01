// The product and category links of an e-mail (issue #3269). A block stores which product or
// category it shows; its link is built when the e-mail is sent, for the message's sales channel and
// language. Pure: the caller supplies the addresses.

/** The address of a product or category page by id; none for one with no page in that shop. */
export interface EmailCatalogLinks {
  readonly products: Pick<ReadonlyMap<string, string>, 'get'>;
  readonly categories: Pick<ReadonlyMap<string, string>, 'get'>;
}

export interface EmailCatalogIds {
  readonly productIds: string[];
  readonly categoryIds: string[];
}

type Props = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * Whether a product card's link is the product's own page and not one the author typed. An e-mail
 * saved before issue #3269 holds the address the builder wrote, the product's Global key on the
 * admin's shop address; it reads as the product's page, unless the author typed it since
 * (`hrefTyped`).
 */
export function isAutomaticProductHref(props: Props): boolean {
  const href = text(props['href']).trim();
  if (href === '') return true;
  const slug = text(props['productSlug']);
  if (props['hrefTyped'] === true || slug === '') return false;
  try {
    const url = new URL(href, 'http://localhost');
    return url.search === '' && url.hash === '' && decodeURIComponent(url.pathname) === `/p/${slug}`;
  } catch {
    return false;
  }
}

/** A copy of `node` in which `visit` has replaced the props of every catalog block. */
function mapBlocks(node: unknown, visit: (type: string, props: Props) => Props): unknown {
  if (Array.isArray(node)) return node.map((child) => mapBlocks(child, visit));
  if (!node || typeof node !== 'object') return node;
  const copy = Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, mapBlocks(value, visit)]),
  );
  const { type, props } = copy;
  if (typeof type !== 'string' || !props || typeof props !== 'object') return copy;
  return { ...copy, props: visit(type, props as Props) };
}

function linkItems(props: Props, idKey: string, link: (id: string) => string): Props {
  if (!Array.isArray(props['items'])) return props;
  return {
    ...props,
    items: props['items'].map((item: unknown) => {
      const id = item && typeof item === 'object' ? text((item as Props)[idKey]) : '';
      return id === '' ? item : { ...(item as Props), href: link(id) };
    }),
  };
}

/**
 * `tree` with the link of every product and category block taken from `links`. One with no page is
 * left without a link. A link the author typed stays, and so does a block saved with no id.
 */
export function withCatalogLinks<T>(tree: T, links: EmailCatalogLinks): T {
  const product = (id: string): string => links.products.get(id) ?? '';
  const category = (id: string): string => links.categories.get(id) ?? '';
  return mapBlocks(tree, (type, props) => {
    switch (type) {
      case 'catalog.EmailProductCard': {
        const id = text(props['productId']);
        return id !== '' && isAutomaticProductHref(props) ? { ...props, href: product(id) } : props;
      }
      case 'catalog.EmailProductGrid':
        return linkItems(props, 'productId', product);
      case 'catalog.EmailCategoryGrid':
        return linkItems(props, 'categoryId', category);
      default:
        return props;
    }
  }) as T;
}

/** The products and categories whose links {@link withCatalogLinks} asks for in `tree`. */
export function catalogIdsIn(tree: unknown): EmailCatalogIds {
  const products = new Set<string>();
  const categories = new Set<string>();
  const collect = (into: Set<string>): { get: (id: string) => undefined } => ({
    get: (id) => {
      into.add(id);
      return undefined;
    },
  });
  withCatalogLinks(tree, { products: collect(products), categories: collect(categories) });
  return { productIds: [...products], categoryIds: [...categories] };
}

/** Where the links of an e-mail come from: the catalogue, for the message's channel and language. */
export type EmailCatalogLinkResolver = (
  input: EmailCatalogIds & { readonly salesChannelId: string | null; readonly language: string | null },
) => Promise<EmailCatalogLinks>;

/**
 * An e-mail's parts (its body and the blocks it embeds) with their product and category links for one
 * sales channel and language. Asks nothing for an e-mail that shows neither.
 */
export async function resolveCatalogLinks<T>(
  parts: T,
  scope: { readonly salesChannelId: string | null; readonly language: string | null },
  resolve: EmailCatalogLinkResolver | undefined,
): Promise<T> {
  if (!resolve) return parts;
  const ids = catalogIdsIn(parts);
  if (ids.productIds.length === 0 && ids.categoryIds.length === 0) return parts;
  return withCatalogLinks(parts, await resolve({ ...ids, ...scope }));
}

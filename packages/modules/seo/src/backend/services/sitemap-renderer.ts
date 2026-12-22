import { createHash } from 'node:crypto';
import {
  SITEMAP_MAX_BYTES,
  SITEMAP_MAX_URLS,
  escapeSitemapXml,
  sitemapDateTime,
  type SitemapEntity,
  type SitemapEntry,
} from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';

/**
 * One `<urlset>` file — step 6 of the sitemap pipeline (`specs/217-sitemap-index/research.md` R-6).
 *
 * It writes what it is given and decides nothing about crawler policy: redirects, indexability and
 * duplicates were settled before an entity arrives here. It reads no clock, so the same entities
 * always give the same bytes, which is what lets a re-render that changed nothing write nothing.
 */

/** sitemaps.org: a `<loc>` is at most this long, counted after percent-encoding. */
export const SITEMAP_MAX_LOC_LENGTH = 2_048;

/** The file would break a protocol limit, or an address could not be written. */
export class SitemapRenderError extends Error {
  override readonly name = 'SitemapRenderError';
}

/** The absolute, percent-encoded address of a storefront path. An already encoded path is not encoded again. */
export function sitemapLoc(origin: string, path: string): string {
  try {
    return new URL(`${origin}${path}`).href;
  } catch (cause) {
    throw new SitemapRenderError(`"${origin}${path}" is not a valid sitemap address.`, { cause });
  }
}

export interface RenderedSitemapFile {
  readonly payload: string;
  readonly urlCount: number;
  readonly byteSize: number;
  /** SHA-256 of the payload, hex. */
  readonly contentHash: string;
}

export interface SitemapFileBuilderOptions {
  /** The storefront origin, no trailing slash. */
  readonly origin: string;
  readonly log: Pick<PlatformLogger, 'warn'>;
  readonly maxUrls?: number;
  readonly maxBytes?: number;
}

const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
const XHTML_NS = '\n        xmlns:xhtml="http://www.w3.org/1999/xhtml"';
const IMAGE_NS = '\n        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"';
const TAIL = '</urlset>\n';

export class SitemapFileBuilder {
  private readonly blocks: string[] = [];
  private readonly maxUrls: number;
  private readonly maxBytes: number;
  private urls = 0;
  private bytes = Buffer.byteLength(`${HEAD}${XHTML_NS}${IMAGE_NS}>\n${TAIL}`, 'utf8');
  private hasImages = false;

  constructor(private readonly options: SitemapFileBuilderOptions) {
    this.maxUrls = options.maxUrls ?? SITEMAP_MAX_URLS;
    this.maxBytes = options.maxBytes ?? SITEMAP_MAX_BYTES;
  }

  get urlCount(): number {
    return this.urls;
  }

  /** Write every listable version of one entity, side by side. Throws past a protocol limit. */
  add(entity: SitemapEntity): void {
    const written = entity.entries.flatMap((entry) => {
      const loc = this.listableLoc(entity, entry.path);
      return loc === null ? [] : [{ entry, loc }];
    });
    if (written.length === 0) return;
    if (this.urls + written.length > this.maxUrls) {
      throw new SitemapRenderError(`A sitemap file may list at most ${this.maxUrls} addresses.`);
    }
    const alternates = written.length < 2 ? '' : this.alternates(entity, written);
    const block = written.map(({ entry, loc }) => this.url(entity, entry, loc, alternates)).join('');
    this.bytes += Buffer.byteLength(block, 'utf8');
    if (this.bytes > this.maxBytes) {
      throw new SitemapRenderError(`A sitemap file may be at most ${this.maxBytes} bytes.`);
    }
    this.urls += written.length;
    this.blocks.push(block);
  }

  finish(): RenderedSitemapFile {
    const payload = `${HEAD}${XHTML_NS}${this.hasImages ? IMAGE_NS : ''}>\n${this.blocks.join('')}${TAIL}`;
    return {
      payload,
      urlCount: this.urls,
      byteSize: Buffer.byteLength(payload, 'utf8'),
      contentHash: createHash('sha256').update(payload, 'utf8').digest('hex'),
    };
  }

  /** The address to list, or `null` for one that may not be: with a query or fragment, or too long. */
  private listableLoc(entity: SitemapEntity, path: string): string | null {
    const refuse = (reason: string): null => {
      this.options.log.warn(
        { module: 'seo', entityId: entity.entityId, path: path.slice(0, 200), reason },
        'seo: an address was left out of the sitemap',
      );
      return null;
    };
    if (/[?#]/.test(path)) return refuse('has a query or a fragment');
    const loc = sitemapLoc(this.options.origin, path);
    return loc.length > SITEMAP_MAX_LOC_LENGTH ? refuse(`longer than ${SITEMAP_MAX_LOC_LENGTH} characters`) : loc;
  }

  private alternates(entity: SitemapEntity, written: readonly { entry: SitemapEntry; loc: string }[]): string {
    const links = written.map(({ entry, loc }) => alternate(entry.languageCode, loc));
    if (entity.xDefaultPath !== null) {
      const loc = this.listableLoc(entity, entity.xDefaultPath);
      if (loc !== null) links.push(alternate('x-default', loc));
    }
    return links.join('');
  }

  private url(entity: SitemapEntity, entry: SitemapEntry, loc: string, alternates: string): string {
    const lastmod = entry.lastModified === null ? '' : `    <lastmod>${sitemapDateTime(entry.lastModified)}</lastmod>\n`;
    const images = (entry.images ?? []).map((image) => this.image(entity, image)).join('');
    return `  <url>\n    <loc>${escapeSitemapXml(loc)}</loc>\n${lastmod}${alternates}${images}  </url>\n`;
  }

  private image(entity: SitemapEntity, image: string): string {
    if (!/^https?:\/\//i.test(image) || !URL.canParse(image)) {
      this.options.log.warn(
        { module: 'seo', entityId: entity.entityId, image: image.slice(0, 200) },
        'seo: an image that is not an absolute address was left out of the sitemap',
      );
      return '';
    }
    this.hasImages = true;
    return `    <image:image><image:loc>${escapeSitemapXml(new URL(image).href)}</image:loc></image:image>\n`;
  }
}

/**
 * At least what {@link SitemapFileBuilder.add} writes for the entity, in bytes: a file is cut by this
 * before it is filtered, so it reaches no protocol limit whatever the filters leave.
 */
export function sitemapEntityBytes(origin: string, entity: SitemapEntity): number {
  const locOf = (path: string): number => {
    try {
      return escapeSitemapXml(origin + encodeURI(path)).length;
    } catch {
      return origin.length + 3 * Buffer.byteLength(path, 'utf8');
    }
  };
  const { entries, xDefaultPath } = entity;
  let own = 0;
  let links = xDefaultPath === null ? 0 : LINK_BYTES + locOf(xDefaultPath);
  for (const { languageCode, path, images } of entries) {
    const loc = locOf(path);
    own += URL_BYTES + loc;
    links += LINK_BYTES + languageCode.length + loc;
    for (const image of images ?? []) own += IMAGE_BYTES + escapeSitemapXml(encodeImage(image)).length;
  }
  return entries.length < 2 ? own : own + links * entries.length;
}

/** The markup around one address, its `lastmod` included; around one alternate; around one image. */
const URL_BYTES = 100;
const LINK_BYTES = 80;
const IMAGE_BYTES = 80;

function encodeImage(image: string): string {
  return URL.canParse(image) ? new URL(image).href : '';
}

function alternate(hreflang: string, loc: string): string {
  return `    <xhtml:link rel="alternate" hreflang="${escapeSitemapXml(hreflang)}" href="${escapeSitemapXml(loc)}"/>\n`;
}

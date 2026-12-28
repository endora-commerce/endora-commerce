import { randomUUID } from 'node:crypto';
import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';

/** One file of a generation. `payload` is megabytes long and lazy: name it to read it. */
@GlobalEntity()
@Entity({ tableName: 'sitemap_file' })
@Unique({ name: 'sitemap_file_part_unique', properties: ['salesChannelId', 'generation', 'type', 'part'] })
@Index({ name: 'sitemap_file_first_key_idx', properties: ['salesChannelId', 'generation', 'type', 'firstKey'] })
export class SitemapFile {
  [OptionalProps]?: 'id';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  salesChannelId!: string;

  @Property({ type: 'integer' })
  generation!: number;

  @Property({ type: 'string', length: 24 })
  type!: string;

  /** Whose source produced the file: withheld while that module is off, kept by every build. */
  @Property({ type: 'string', length: 64 })
  contributorModuleId!: string;

  @Property({ type: 'integer' })
  part!: number;

  /** Inclusive lower bound of the entity keys in the file; `''` for part 1. */
  @Property({ type: 'text' })
  firstKey!: string;

  @Property({ type: 'integer' })
  urlCount!: number;

  @Property({ type: 'integer' })
  byteSize!: number;

  /** SHA-256 of the payload; the HTTP `ETag`. */
  @Property({ type: 'character', length: 64 })
  contentHash!: string;

  /** Moves only when the bytes do; the index's `lastmod`. */
  @Property({ type: 'datetime' })
  contentChangedAt!: Date;

  @Property({ type: 'datetime' })
  renderedAt!: Date;

  @Property({ type: 'text', lazy: true })
  payload!: string;
}

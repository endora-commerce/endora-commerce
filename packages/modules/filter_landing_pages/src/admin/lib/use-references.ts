import { useCallback, useEffect, useState } from 'react';
import { useAdminName } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { listCategories, listChannels, listFilterableAttributes, type FilterableAttribute, type LandingCategory, type LandingChannel } from './api.js';

/**
 * What both landing page screens name a page's parts by: the channels, the categories and the
 * filterable attributes with their options. Each is read once per screen, and keeps three things
 * apart: still loading (the screen says nothing), failed (it shows the stored id or key and says the
 * name could not be read) and read (a missing name is then really missing).
 */
export type ReadStatus = 'loading' | 'failed' | 'ready';

export interface LandingReferences {
  readonly channels: readonly LandingChannel[];
  readonly categories: readonly LandingCategory[];
  readonly attributes: readonly FilterableAttribute[];
  readonly read: { readonly channels: ReadStatus; readonly categories: ReadStatus; readonly attributes: ReadStatus };
  /** Reads the channels again, after a failed read. */
  rereadChannels(): void;
  channelName(id: string): string | null;
  categoryName(id: string): string | null;
  /** What to show where `channelName` is `null`: nothing, the id with a note, or "Unknown channel". */
  channelFallback(id: string): string;
  categoryFallback(id: string): string;
  attribute(key: string): FilterableAttribute | undefined;
  /**
   * "Brand: Bosch, Makita" — a key or a value no longer offered reads as itself. Empty while the
   * attributes are loading; the stored keys with a note when they could not be read.
   */
  describeFilter(filter: { readonly attributeKey: string; readonly values: readonly string[] }): string;
}

export function useLandingReferences(attributeLanguage: string): LandingReferences {
  const name = useAdminName();
  const t = useTranslation('filter_landing_pages');
  const [channels, setChannels] = useState<readonly LandingChannel[]>([]);
  const [categories, setCategories] = useState<readonly LandingCategory[]>([]);
  const [attributes, setAttributes] = useState<readonly FilterableAttribute[]>([]);
  const [read, setRead] = useState<LandingReferences['read']>({ channels: 'loading', categories: 'loading', attributes: 'loading' });

  const [channelReads, setChannelReads] = useState(0);
  useEffect(() => {
    let live = true;
    const settle = (status: ReadStatus): void => {
      if (live) setRead((current) => ({ ...current, channels: status }));
    };
    settle('loading');
    listChannels().then(
      (list) => {
        if (live) setChannels(list);
        settle('ready');
      },
      () => settle('failed'),
    );
    return () => {
      live = false;
    };
  }, [channelReads]);

  useEffect(() => {
    let live = true;
    const settle = (status: ReadStatus): void => {
      if (live) setRead((current) => ({ ...current, categories: status }));
    };
    listCategories().then(
      (list) => {
        if (live) setCategories(list);
        settle('ready');
      },
      () => settle('failed'),
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    const settle = (status: ReadStatus): void => {
      if (live) setRead((current) => ({ ...current, attributes: status }));
    };
    settle('loading');
    listFilterableAttributes(attributeLanguage).then(
      (list) => {
        if (live) setAttributes(list);
        settle('ready');
      },
      () => settle('failed'),
    );
    return () => {
      live = false;
    };
  }, [attributeLanguage]);

  const channelName = useCallback(
    (id: string): string | null => {
      const channel = channels.find((candidate) => candidate.id === id);
      return channel === undefined ? null : name(channel.name, channel.code, channel.defaultLanguage);
    },
    [channels, name],
  );
  const categoryName = useCallback(
    (id: string): string | null => {
      const category = categories.find((candidate) => candidate.id === id);
      return category === undefined ? null : name(category.name, category.slug);
    },
    [categories, name],
  );
  const fallback = (status: ReadStatus, stored: string, missing: string): string =>
    status === 'loading' ? '' : status === 'failed' ? t('reference.unread', { value: stored }) : missing;
  const attribute = useCallback((key: string) => attributes.find((candidate) => candidate.attributeKey === key), [attributes]);
  const describeFilter = useCallback(
    (filter: { readonly attributeKey: string; readonly values: readonly string[] }): string => {
      if (read.attributes === 'loading') return '';
      const known = attribute(filter.attributeKey);
      const values = filter.values.map((value) => known?.options.find((option) => option.value === value)?.label ?? value);
      const text = `${known?.label ?? filter.attributeKey}: ${values.join(', ')}`;
      return read.attributes === 'failed' ? t('reference.unread', { value: text }) : text;
    },
    [attribute, read.attributes, t],
  );

  return {
    channels,
    categories,
    attributes,
    read,
    rereadChannels: () => setChannelReads((n) => n + 1),
    channelName,
    categoryName,
    channelFallback: (id) => fallback(read.channels, id, t('list.channelUnknown')),
    categoryFallback: (id) => fallback(read.categories, id, t('list.categoryUnknown')),
    attribute,
    describeFilter,
  };
}

import { useCallback, useEffect, useState } from 'react';
import { useAdminName } from '@endora-commerce/admin-kit/lib';
import { listCategories, listChannels, listFilterableAttributes, type FilterableAttribute, type LandingCategory, type LandingChannelSummary } from './api.js';

/**
 * What both landing page screens name a page's parts by: the channels, the categories and the
 * filterable attributes with their options. Each is read once per screen; one that cannot be read
 * leaves the screen showing the stored ids and keys instead of failing it.
 */
export interface LandingReferences {
  readonly channels: readonly LandingChannelSummary[];
  readonly categories: readonly LandingCategory[];
  readonly attributes: readonly FilterableAttribute[];
  /** `false` until each read has answered, so a missing name is not called unknown too early. */
  readonly ready: boolean;
  channelName(id: string): string | null;
  categoryName(id: string): string | null;
  attribute(key: string): FilterableAttribute | undefined;
  /** "Brand: Bosch, Makita" — a key or a value no longer offered reads as itself. */
  describeFilter(filter: { readonly attributeKey: string; readonly values: readonly string[] }): string;
}

export function useLandingReferences(attributeLanguage: string): LandingReferences {
  const name = useAdminName();
  const [channels, setChannels] = useState<readonly LandingChannelSummary[]>([]);
  const [categories, setCategories] = useState<readonly LandingCategory[]>([]);
  const [attributes, setAttributes] = useState<readonly FilterableAttribute[]>([]);
  const [read, setRead] = useState({ channels: false, categories: false, attributes: false });

  useEffect(() => {
    let live = true;
    listChannels()
      .then((list) => live && setChannels(list))
      .catch(() => undefined)
      .finally(() => live && setRead((current) => ({ ...current, channels: true })));
    listCategories()
      .then((list) => live && setCategories(list))
      .catch(() => undefined)
      .finally(() => live && setRead((current) => ({ ...current, categories: true })));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    listFilterableAttributes(attributeLanguage)
      .then((list) => live && setAttributes(list))
      .catch(() => undefined)
      .finally(() => live && setRead((current) => ({ ...current, attributes: true })));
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
  const attribute = useCallback((key: string) => attributes.find((candidate) => candidate.attributeKey === key), [attributes]);
  const describeFilter = useCallback(
    (filter: { readonly attributeKey: string; readonly values: readonly string[] }): string => {
      const known = attribute(filter.attributeKey);
      const values = filter.values.map((value) => known?.options.find((option) => option.value === value)?.label ?? value);
      return `${known?.label ?? filter.attributeKey}: ${values.join(', ')}`;
    },
    [attribute],
  );

  return {
    channels,
    categories,
    attributes,
    ready: read.channels && read.categories && read.attributes,
    channelName,
    categoryName,
    attribute,
    describeFilter,
  };
}

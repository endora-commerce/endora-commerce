import { useMemo } from 'react';
import type { Config, Dictionary, Viewports } from '@puckeditor/core';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/** What the canvas holds: Puck names it in its header and at the top of the field panel. */
export type PuckSubject = 'page' | 'email' | 'document';

/**
 * Every message of Puck's own dictionary. Puck does not export its keys, so a
 * test compares this list with the package's: an upgrade that adds a message
 * turns it red instead of showing one English label.
 */
export const PUCK_DICTIONARY_KEYS = [
  'header-publish',
  'header-undo',
  'header-redo',
  'header-toggle-leftsidebar',
  'header-toggle-rightsidebar',
  'header-toggle-menubar',
  'action-selectparent',
  'action-duplicate',
  'action-delete',
  'label-page',
  'label-component',
  'outline-empty',
  'outline-item-collapse',
  'outline-item-expand',
  'outline-header-title',
  'outline-header-collapseall',
  'outline-item-duplicate',
  'outline-item-delete',
  'drawer-category-collapse',
  'drawer-category-expand',
  'drawer-category-other',
  'canvas-noconfig',
  'field-readonly',
  'field-arrayitem-summary',
  'field-arrayitem-duplicate',
  'field-arrayitem-delete',
  'field-external-selectdata',
  'field-external-search',
  'field-external-togglefilters',
  'field-external-item',
  'field-external-result-singular',
  'field-external-result-plural',
  'field-richtext-bold',
  'field-richtext-italic',
  'field-richtext-underline',
  'field-richtext-strikethrough',
  'field-richtext-blockquote',
  'field-richtext-code-inline',
  'field-richtext-code-block',
  'field-richtext-list-bullet',
  'field-richtext-list-ordered',
  'field-richtext-horizontalrule',
  'field-richtext-align-left',
  'field-richtext-align-center',
  'field-richtext-align-right',
  'field-richtext-align-justify',
  'field-richtext-select',
  'field-richtext-headingselect-1',
  'field-richtext-headingselect-2',
  'field-richtext-headingselect-3',
  'field-richtext-headingselect-4',
  'field-richtext-headingselect-5',
  'field-richtext-headingselect-6',
  'field-richtext-alignselect-left',
  'field-richtext-alignselect-center',
  'field-richtext-alignselect-right',
  'field-richtext-alignselect-justify',
  'field-richtext-listselect-bullet',
  'field-richtext-listselect-ordered',
  'viewport-zoom-in',
  'viewport-zoom-out',
  'viewport-zoom-auto',
  'viewport-toggle-menu',
  'viewport-switch',
  'viewport-switch-default',
  'plugin-blocks',
  'plugin-outline',
  'plugin-fields',
  'plugin-components',
  'layout-maximize',
  'layout-minimize',
  'loader-loading',
] as const;

/** Puck fills a template itself, so its placeholders pass through the bundle unchanged. */
const PLACEHOLDERS = Object.fromEntries(
  ['title', 'type', 'index', 'count', 'zoom', 'label'].map((name) => [name, `{${name}}`]),
);

/** The widths every builder previews, narrowest first. */
const VIEWPORT_TIERS = ['base', 'tablet', 'desktop'] as const;

export interface PuckChrome {
  /** `<Puck dictionary>`: Puck's own words in the admin's language. */
  dictionary: Dictionary;
  /** The name of the side bar, for `withPuckLegacySideBar`. */
  sideBarLabel: string;
  /** The label of the canvas' own name, for {@link withRootNameLabel}. */
  rootNameLabel: string;
  /** The builder's three preview widths, named in the admin's language. */
  nameViewports: (viewports: Viewports) => Viewports;
}

/** The words a builder's `<Puck>` shows, from the `core` bundle (issue #3135). */
export function usePuckChrome(subject: PuckSubject = 'page'): PuckChrome {
  const t = useTranslation('core');
  return useMemo(() => {
    const dictionary: Dictionary = Object.fromEntries(
      PUCK_DICTIONARY_KEYS.map((key) => [key, t(`pageBuilder.puck.${key}`, PLACEHOLDERS)]),
    );
    if (subject !== 'page') dictionary['label-page'] = t(`pageBuilder.puckSubject.${subject}`);
    return {
      dictionary,
      sideBarLabel: t('pageBuilder.sideBar'),
      rootNameLabel: t('pageBuilder.rootName'),
      nameViewports: (viewports) =>
        viewports.map((viewport, index) => {
          const tier = VIEWPORT_TIERS[index];
          return tier ? { ...viewport, label: t(`pageBuilder.fieldText.tier.${tier}`) } : viewport;
        }),
    };
  }, [t, subject]);
}

/**
 * Without root fields of its own a config gets Puck's one, `title`, labelled by
 * its raw name. It names the canvas in the editor only and is not the title of
 * the page, so that is what its label says. A config with root fields keeps them.
 */
export function withRootNameLabel(config: Config, label: string): Config {
  if (config.root?.fields) return config;
  return { ...config, root: { ...config.root, fields: { title: { type: 'text', label } } } };
}

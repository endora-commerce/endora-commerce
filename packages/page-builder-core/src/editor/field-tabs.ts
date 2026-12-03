import type { Field, Fields } from '@puckeditor/core';
import { EDITOR_NAME_FIELD_KEY } from '../types/editor-chrome.js';
import { isDataField, isItemsField, isResponsiveField } from '../types/responsive.js';
import type { SettingsTab } from './settings-tab-store.js';

/** Feature 195: the per-block custom CSS, which `withHideOn` adds to every block. */
export const CUSTOM_CSS_FIELD_KEY = 'customCss';

export function fieldTabForName(fieldName: string, field: Field | undefined): SettingsTab {
  if (fieldName === EDITOR_NAME_FIELD_KEY || fieldName === 'hideOn') return 'general';
  if (fieldName === CUSTOM_CSS_FIELD_KEY) return 'advanced';
  if (field && isItemsField(field)) return 'items';
  if (field && isDataField(field)) return 'data';
  if (field && isResponsiveField(field)) return 'responsive';
  return 'general';
}

export function componentHasResponsiveFields(fields: Fields | undefined): boolean {
  if (!fields) return false;
  return Object.entries(fields).some(([name, field]) => fieldTabForName(name, field) === 'responsive');
}

export function componentHasDataFields(fields: Fields | undefined): boolean {
  if (!fields) return false;
  return Object.entries(fields).some(([name, field]) => fieldTabForName(name, field) === 'data');
}

export function componentHasItemsFields(fields: Fields | undefined): boolean {
  if (!fields) return false;
  return Object.entries(fields).some(([name, field]) => fieldTabForName(name, field) === 'items');
}

export function componentHasAdvancedFields(fields: Fields | undefined): boolean {
  if (!fields) return false;
  return Object.entries(fields).some(([name, field]) => fieldTabForName(name, field) === 'advanced');
}

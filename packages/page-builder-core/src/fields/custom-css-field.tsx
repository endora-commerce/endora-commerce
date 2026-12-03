'use client';

import type { ReactElement } from 'react';
import type { Field } from '@puckeditor/core';
import { BLOCK_CSS_MAX_LENGTH, scopeBlockCss } from '../block-css/scope.js';
import { PB_FIELD_HINT_CLASS, PB_FIELD_INPUT_CLASS } from './field-classes.js';
import { useFieldText } from './field-text.js';
import { PuckFieldLabel } from './puck-field-label.js';

/**
 * The control of a block's custom CSS (`specs/195-page-builder-styling-gaps/`
 * FR-001, FR-007, research R-01 / R-05): a monospace text area with a character
 * count, a hint on what the text applies to, and a notice while the text would
 * not be rendered — the canvas shows the block without it, and saving says why.
 */
function CustomCssControl({
  value,
  onChange,
  readOnly,
  label,
}: {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  readOnly?: boolean | undefined;
  label: string;
}): ReactElement {
  const text = useFieldText();
  const current = value ?? '';
  const notApplied = current.trim() !== '' && scopeBlockCss(current) === null;
  return (
    <div className="space-y-1">
      <textarea
        className={PB_FIELD_INPUT_CLASS}
        aria-label={label}
        style={{ width: '100%', boxSizing: 'border-box', minHeight: '9rem', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '12px' }}
        spellCheck={false}
        readOnly={readOnly}
        maxLength={BLOCK_CSS_MAX_LENGTH}
        value={current}
        placeholder={text('customCss.placeholder')}
        aria-invalid={notApplied || undefined}
        onChange={(e): void => onChange(e.target.value.trim() === '' ? undefined : e.target.value)}
      />
      <p className={PB_FIELD_HINT_CLASS}>{text('customCss.hint')}</p>
      <p className={PB_FIELD_HINT_CLASS}>
        {text('customCss.counter', { count: String(current.length), max: String(BLOCK_CSS_MAX_LENGTH) })}
      </p>
      {notApplied ? (
        <p className={PB_FIELD_HINT_CLASS} role="status">
          {text('customCss.notApplied')}
        </p>
      ) : null}
    </div>
  );
}

export function createCustomCssField(): Field<string | undefined, Record<string, unknown>> {
  return {
    type: 'custom',
    label: 'Custom CSS',
    metadata: { pageBuilder: { sharedLabel: { key: 'customCss' as const, en: 'Custom CSS' } } },
    render: ({ value, onChange, readOnly, field }): ReactElement => (
      <PuckFieldLabel label={field.label ?? 'Custom CSS'} {...(readOnly === true ? { readOnly: true } : {})}>
        <CustomCssControl value={value} onChange={onChange} readOnly={readOnly} label={field.label ?? 'Custom CSS'} />
      </PuckFieldLabel>
    ),
  };
}

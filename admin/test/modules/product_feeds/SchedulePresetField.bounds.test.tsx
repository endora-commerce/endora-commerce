import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CRON_EXPRESSION_PROBLEM_MESSAGES } from '@endora-commerce/contracts';
import { SchedulePresetField } from '../../../../packages/modules/product_feeds/src/admin/components/SchedulePresetField';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import { expectNoAxeViolations } from '../../helpers/axe';

/**
 * Issue #3271 — a schedule that can never run says which field is wrong, and a
 * feed already stored with one says so the moment its settings open.
 */

const FEEDS_EN = shippedModuleBundle('product_feeds', 'en').product_feeds!;
const FEEDS_PL = shippedModuleBundle('product_feeds', 'pl').product_feeds!;
const BUNDLE_EN = { ...shippedCoreBundle('en'), ...shippedModuleBundle('product_feeds', 'en') };
const BUNDLE_PL = { ...shippedCoreBundle('pl'), ...shippedModuleBundle('product_feeds', 'pl') };

describe('SchedulePresetField — a schedule that can never run (issue #3271)', () => {
  it('names the field on blur, in the operator’s language', async () => {
    const onChange = vi.fn();
    renderWithI18n(<SchedulePresetField value={{ cron: '*/7 * * * *', timezone: 'UTC' }} onChange={onChange} />, BUNDLE_PL, {
      language: 'pl',
    });
    const input = screen.getByLabelText(FEEDS_PL['feeds.schedule.custom']!);
    const user = userEvent.setup();
    await user.clear(input);
    await user.type(input, '0 24 * * *');
    await user.tab();
    expect(screen.getByRole('alert')).toHaveTextContent('Godzina musi mieć wartość od 0 do 23.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows a stored schedule that can never run as invalid on load, and why', async () => {
    const { container } = renderWithI18n(
      <SchedulePresetField value={{ cron: '99 * * * *', timezone: 'UTC' }} onChange={vi.fn()} />,
      BUNDLE_EN,
    );
    const input = screen.getByLabelText(FEEDS_EN['feeds.schedule.custom']!);
    expect(input).toHaveValue('99 * * * *');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('The minute must be between 0 and 59.')).toBeTruthy();
    expect(screen.getByText(FEEDS_EN['feeds.schedule.storedInvalid']!)).toBeTruthy();
    // It does not promise a run once saved: it is saved, and it never runs.
    expect(screen.queryByText(FEEDS_EN['feeds.schedule.nextRun.unknown']!)).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('shows a refusal the server sent on the field', () => {
    renderWithI18n(
      <SchedulePresetField
        value={{ cron: '0 3 * * *', timezone: 'UTC' }}
        onChange={vi.fn()}
        serverError="The hour must be between 0 and 23."
      />,
      BUNDLE_EN,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('The hour must be between 0 and 23.');
  });

  it('says nothing about a valid stored schedule', () => {
    renderWithI18n(<SchedulePresetField value={{ cron: '*/90 * * * 7', timezone: 'UTC' }} onChange={vi.fn()} />, BUNDLE_EN);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(FEEDS_EN['feeds.schedule.storedInvalid']!)).toBeNull();
  });
});

describe('the schedule refusal sentences (issue #3271)', () => {
  it('ships every problem in English, word for word what the API answers, and in Polish', () => {
    for (const [code, message] of Object.entries(CRON_EXPRESSION_PROBLEM_MESSAGES)) {
      const key = `errors.PRODUCT_FEED_SCHEDULE_INVALID.${code}`;
      expect(FEEDS_EN[key], key).toBe(message);
      expect(FEEDS_PL[key], key).toBeTruthy();
      expect(FEEDS_PL[key], key).not.toBe(message);
    }
  });
});

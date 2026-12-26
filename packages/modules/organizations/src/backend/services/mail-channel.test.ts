import { describe, expect, it } from 'vitest';
import { ownMailChannelId } from './mail-channel.js';

const on = (id: string, active = true) => ({ id, active });

describe('ownMailChannelId', () => {
  it.each([
    ['the registered channel, wherever it stands in the list', 'b', [on('a'), on('b')], 'b'],
    ['none when the registered channel is no longer connected', 'b', [on('a'), on('c')], null],
    ['none when the registered channel is switched off', 'b', [on('a'), on('b', false)], null],
    ['the only channel when none was recorded', null, [on('a')], 'a'],
    ['none of several when none was recorded', null, [on('a'), on('b')], null],
    ['none without a connection', null, [], null],
  ])('answers %s', (_what, registeredSalesChannelId, connected, expected) => {
    expect(ownMailChannelId({ registeredSalesChannelId }, connected)).toBe(expected);
  });
});

import { describe, expect, it } from 'vitest';
import { ownMailChannelId } from './mail-channel.js';

const on = (id: string, active = true) => ({ id, active });

describe('ownMailChannelId', () => {
  it.each([
    ['the registered channel, wherever it stands in the list', 'b', [on('a'), on('b')], 'b'],
    ['the only channel left when the registered one is no longer connected', 'b', [on('a')], 'a'],
    ['the only other channel when the registered one is switched off', 'b', [on('a'), on('b', false)], 'a'],
    ['none when the registered channel is gone and two others are connected', 'b', [on('a'), on('c')], null],
    ['none when the registered channel is switched off and alone', 'b', [on('b', false)], null],
    ['the only channel when none was recorded', null, [on('a')], 'a'],
    ['the only active channel when none was recorded', null, [on('a'), on('c', false)], 'a'],
    ['none of several when none was recorded', null, [on('a'), on('b')], null],
    ['none without a connection', null, [], null],
  ])('answers %s', (_what, registeredSalesChannelId, connected, expected) => {
    expect(ownMailChannelId({ registeredSalesChannelId }, connected)).toBe(expected);
  });
});

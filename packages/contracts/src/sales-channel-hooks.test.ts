import { describe, expect, it } from 'vitest';
import { toHookableActionDeclaration } from './command-hooks.js';
import { SALES_CHANNEL_HOOKABLE_ACTIONS } from './sales-channel-hooks.js';

describe('SALES_CHANNEL_HOOKABLE_ACTIONS (issue #3268)', () => {
  it('declares the channel update for beforeCommit', () => {
    expect(Object.values(SALES_CHANNEL_HOOKABLE_ACTIONS).map(toHookableActionDeclaration)).toEqual([
      { action: 'sales_channel.update', objectType: 'sales_channel', phases: ['beforeCommit'] },
    ]);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { adminSession, modulePresence, renderWithSession } from '../helpers/render-with-session';

/**
 * `AdminZone`'s `onSettled` (issue #3099): a host that must not act before a contribution has had
 * its say is told when every visible one has rendered or failed. Until then a contribution still
 * loading looks exactly like none.
 */

interface Chunk {
  readonly load: () => Promise<{ default: unknown }>;
  arrive(): void;
  fail(): void;
}

function chunk(text: string): Chunk {
  let done: (value: { default: unknown }) => void = () => undefined;
  let refuse: (reason: unknown) => void = () => undefined;
  const promise = new Promise<{ default: unknown }>((resolve, reject) => {
    done = resolve;
    refuse = reject;
  });
  return {
    load: () => promise,
    arrive: () => done({ default: (): ReactElement => <p>{text}</p> }),
    fail: () => refuse(new Error('chunk')),
  };
}

function renderZone(entries: Record<string, Chunk>, onSettled: (settlement: unknown) => void): void {
  const contributions = Object.entries(entries).map(([moduleId, { load }]) => ({
    moduleId,
    contributions: { zones: [{ zone: 'order.detail.after', weight: 0, component: load }] } as unknown as AdminContributions,
  }));
  renderWithSession(<AdminZone name="order.detail.after" props={{ orderId: 'o' }} onSettled={onSettled} />, {
    session: adminSession({ permissions: [] }),
    presence: modulePresence({ present: Object.keys(entries) }),
    contributions,
  });
}

describe("AdminZone's onSettled", () => {
  it('answers at once for a zone nobody fills', async () => {
    const onSettled = vi.fn();
    renderZone({}, onSettled);
    await waitFor(() => expect(onSettled).toHaveBeenCalledWith({ failed: [] }));
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('waits for the last contribution, and names the module that failed', async () => {
    const noise = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onSettled = vi.fn();
    const one = chunk('one');
    const two = chunk('two');
    renderZone({ alpha: one, beta: two }, onSettled);
    await act(async () => one.arrive());
    expect(await screen.findByText('one')).toBeInTheDocument();
    expect(onSettled).not.toHaveBeenCalled();

    await act(async () => two.fail());
    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(onSettled).toHaveBeenCalledWith({ failed: ['beta'] });
    expect(screen.getByText('one')).toBeInTheDocument();
    noise.mockRestore();
  });
});

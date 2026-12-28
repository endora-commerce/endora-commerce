import { describe, expect, it, vi } from 'vitest';
import type { SitemapChangeNotify, SitemapSource } from '@endora-commerce/contracts';
import { SitemapSourceRegistry } from './sitemap-source-registry.js';

/** `specs/217-sitemap-index/tasks.md` T007 (FR-081): the registry is the only place types come from. */

function source(type: string, contributorModuleId = 'sitemap_fixture'): SitemapSource & { notify: SitemapChangeNotify | null; connects: number } {
  return {
    type,
    contributorModuleId,
    notify: null,
    connects: 0,
    list: async () => ({ entities: [], next: null }),
    connect(notify) {
      this.notify = notify;
      this.connects += 1;
    },
  };
}

function setup() {
  const present = new Set(['sitemap_fixture', 'other']);
  const onChange = vi.fn();
  const error = vi.fn();
  const registry = new SitemapSourceRegistry({ isPresent: (id) => present.has(id), onChange, log: { error } });
  return { registry, present, onChange, error };
}

describe('SitemapSourceRegistry', () => {
  it('enumerates by type code and leaves out a contributor that is not present', () => {
    const { registry, present } = setup();
    registry.register(source('widgets'));
    registry.register(source('gadgets', 'other'));
    expect(registry.present().map((s) => s.type)).toEqual(['gadgets', 'widgets']);
    present.delete('other');
    expect(registry.present().map((s) => s.type)).toEqual(['widgets']);
    expect(registry.all().map((s) => s.type)).toEqual(['gadgets', 'widgets']);
  });

  it.each(['widgets', 'pages', 'Widgets', 'wid-gets', 'w'])('refuses %s without throwing, says so, and never connects it', (type) => {
    const { registry, error } = setup();
    const first = source('widgets');
    registry.register(first);
    const refused = source(type, 'other');
    expect(() => registry.register(refused)).not.toThrow();
    expect(refused.connects).toBe(0);
    expect(registry.all()).toEqual([first]);
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type, contributorModuleId: 'other' }), expect.any(String));
  });

  it('does not let a source whose connect throws break the boot, nor stay registered', () => {
    const { registry, error } = setup();
    const broken = { ...source('widgets'), connect: () => { throw new Error('boom'); } };
    expect(() => registry.register(broken)).not.toThrow();
    expect(registry.all()).toEqual([]);
    expect(error).toHaveBeenCalledOnce();
  });

  it('connects each accepted source once, with a notify bound to its own type', () => {
    const { registry, onChange } = setup();
    const widgets = source('widgets');
    const gadgets = source('gadgets', 'other');
    registry.register(widgets);
    registry.register(gadgets);
    expect([widgets.connects, gadgets.connects]).toEqual([1, 1]);
    const change = { salesChannelIds: null, entityIds: ['1'] };
    widgets.notify!(change);
    expect(onChange).toHaveBeenCalledExactlyOnceWith('widgets', change);
  });

  it('derives the contributors, and the types of each, from what was registered', () => {
    const { registry } = setup();
    registry.register(source('widgets'));
    registry.register(source('gizmos'));
    registry.register(source('gadgets', 'other'));
    expect(registry.contributorModuleIds()).toEqual(new Set(['sitemap_fixture', 'other']));
    expect(registry.registeredTypesOf('sitemap_fixture')).toEqual(['gizmos', 'widgets']);
    expect(registry.registeredTypesOf('nobody')).toEqual([]);
  });
});

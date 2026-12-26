import { describe, expect, it, vi } from 'vitest';
import { formatDemoReport } from './report.js';
import { runDemo } from './runner.js';
import { removeDemoStoredFiles } from './stored-files.js';

/** Issue #2700 — the files of rows a demo reset deleted, removed after its commit. */
const A = { backend: 'local', locator: 'returns/org/a' };
const B = { backend: 's3', locator: 'returns/guest/b' };
const group = { moduleId: 'returns', port: 'returnStoredFilePort', files: [A, B] };
const withPort = (removeStoredFiles: unknown) => () => ({
  cradle: () => ({ returnStoredFilePort: { removeStoredFiles } }),
});
const present = () => true;

describe('removeDemoStoredFiles', () => {
  it('hands the files to the port the composition named, and says how many went', async () => {
    const remove = vi.fn(async () => ({ removed: 2, kept: [] }));
    const said = await removeDemoStoredFiles({ storedFiles: [group], isPresent: present, contextFor: withPort(remove) });
    expect(remove).toHaveBeenCalledExactlyOnceWith([A, B]);
    expect(said).toBe('\nFiles in storage:\n  returns — 2 removed\n');
  });

  it('names each file that was left, with its reason', async () => {
    const remove = async () => ({ removed: 1, kept: [{ ...B, reason: 'timeout' }] });
    expect(await removeDemoStoredFiles({ storedFiles: [group], isPresent: present, contextFor: withPort(remove) })).toBe(
      '\nFiles in storage:\n  returns — 1 removed, 1 left\n      left: s3 returns/guest/b — timeout\n',
    );
  });

  it('builds no context for a module that is not present, and names every file', async () => {
    const contextFor = vi.fn();
    const said = await removeDemoStoredFiles({ storedFiles: [group], isPresent: () => false, contextFor });
    expect(contextFor).not.toHaveBeenCalled();
    expect(said).toContain('0 removed, 2 left');
    expect(said).toContain('returns/org/a');
    expect(said).toContain('returns/guest/b');
  });

  it('reports a port that throws or is not registered, and never throws itself', async () => {
    const thrown = await removeDemoStoredFiles({
      storedFiles: [group],
      isPresent: present,
      contextFor: withPort(async () => Promise.reject(new Error('no storage'))),
    });
    expect(thrown).toContain('left: local returns/org/a — no storage');
    const missing = await removeDemoStoredFiles({
      storedFiles: [group],
      isPresent: present,
      contextFor: () => ({ cradle: () => ({}) }),
    });
    expect(missing).toContain('0 removed, 2 left');
  });

  it('says nothing when no file was named', async () => {
    const input = { isPresent: present, contextFor: withPort(vi.fn()) };
    expect(await removeDemoStoredFiles({ ...input, storedFiles: [] })).toBe('');
    expect(await removeDemoStoredFiles({ ...input, storedFiles: [{ ...group, files: [] }] })).toBe('');
  });
});

describe('runDemo', () => {
  it('carries the files of both withdrawal phases, and removes none itself', async () => {
    const phase = (step: string) => async () => ({ applied: [step], skipped: [], storedFiles: [group] });
    const result = await runDemo({
      mode: 'reset',
      entries: [],
      isPresent: present,
      contextFor: () => ({}),
      composition: { apply: phase('x'), withdraw: phase('a'), withdrawFoundation: phase('b') },
    });
    expect(result.composition?.storedFiles).toEqual([group, group]);
    expect(formatDemoReport(result)).not.toContain('Files in storage');
  });
});

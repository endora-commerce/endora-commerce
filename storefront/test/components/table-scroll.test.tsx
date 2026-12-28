// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TableScroll } from '../../components/TableScroll';

/** A table wider than the phone scrolls in its own frame; the page itself never scrolls sideways. */

const ROOT = join(__dirname, '..', '..');
const table = (
  <table>
    <tbody>
      <tr>
        <td>Open</td>
      </tr>
    </tbody>
  </table>
);

let host: HTMLDivElement;
let root: Root;
let width = 0;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => 358);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('TableScroll', () => {
  it('is a named region that takes the focus while the table is wider than the frame', () => {
    width = 746;
    act(() => root.render(<TableScroll label="Organization carts">{table}</TableScroll>));
    const frame = host.querySelector('.table-scroll')!;
    expect(frame.getAttribute('role')).toBe('region');
    expect(frame.getAttribute('aria-label')).toBe('Organization carts');
    expect(frame.getAttribute('tabindex')).toBe('0');
  });

  it('adds no tab stop and no landmark while the table fits', () => {
    width = 358;
    act(() => root.render(<TableScroll label="Organization carts">{table}</TableScroll>));
    const frame = host.querySelector('.table-scroll')!;
    expect(frame.hasAttribute('role')).toBe(false);
    expect(frame.hasAttribute('tabindex')).toBe(false);
  });

  it('carries the scrolling class in the server markup, before any script runs', () => {
    expect(renderToString(<TableScroll label="Orders">{table}</TableScroll>)).toContain('class="table-scroll"');
    expect(readFileSync(join(ROOT, 'app', 'globals.css'), 'utf8')).toMatch(/\.table-scroll \{ @apply overflow-x-auto; \}/);
  });
});

describe('the tables of the account area', () => {
  const files = ['app', 'components'].flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.tsx'))
      .map((name) => join(ROOT, dir, name)),
  );
  const TABLE = /<table className="(?:b2b-account__table|industria-orders)\b/;

  it('are found', () => {
    expect(files.filter((file) => TABLE.test(readFileSync(file, 'utf8'))).length).toBeGreaterThan(20);
  });

  it('each stand directly in a TableScroll', () => {
    const bare = files.flatMap((file) => {
      const lines = readFileSync(file, 'utf8').split('\n');
      return lines.flatMap((line, i) =>
        TABLE.test(line) && !(lines[i - 1] ?? '').includes('<TableScroll ') ? [`${relative(ROOT, file)}:${i + 1}`] : [],
      );
    });
    expect(bare).toEqual([]);
  });
});

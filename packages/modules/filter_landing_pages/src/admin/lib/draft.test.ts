import { describe, expect, it } from 'vitest';
import { EMPTY_DRAFT, checkRequest, clientProblems, createBody, emptyVersion, filterRow, offeredVersions, updateBody, versionHasContent, type LandingDraft } from './draft.js';

/**
 * The editor's requests, as `specs/218-filter-landing-pages/contracts/admin-api.md` §2 takes them
 * (T033): what the live check is sent — never a document, only versions with an address, in the
 * order its `languages.<i>` refers to — and what a save is sent.
 */

const CHANNEL = '00000000-0000-4000-8000-0000000000c1';
const CATEGORY = '00000000-0000-4000-8000-0000000000d1';
const PAGE = '00000000-0000-4000-8000-0000000000a1';

const draft: LandingDraft = {
  ...EMPTY_DRAFT,
  salesChannelId: CHANNEL,
  categoryId: CATEGORY,
  code: 'drills-bosch',
  filters: [filterRow('brand', ['bosch', 'bosch']), filterRow('', []), filterRow('colour', [])],
  versions: [
    { ...emptyVersion('pl-PL'), slug: 'bosch', heading: '', title: 'Wiertarki Bosch' },
    { ...emptyVersion('de-DE'), heading: 'Bosch-Bohrer' },
    { ...emptyVersion('en-US'), slug: 'bosch', heading: 'Bosch drills', title: 'Bosch drills', metaDescription: ' Drills ' },
  ],
};

describe('the live check request', () => {
  it('sends the versions with an address, in order, with no document and the address in place of an empty heading', () => {
    const request = checkRequest(draft, PAGE);
    expect(request?.languages).toEqual(['pl-PL', 'en-US']);
    expect(request?.body).toMatchObject({ id: PAGE, filters: [{ attributeKey: 'brand', values: ['bosch'] }] });
    expect(request?.body.languages[0]).toEqual({
      languageCode: 'pl-PL',
      slug: 'bosch',
      title: 'Wiertarki Bosch',
      metaDescription: null,
      heading: 'bosch',
      introContent: null,
      footerContent: null,
    });
    expect(request?.body.languages[1]).toMatchObject({ metaDescription: 'Drills', introContent: null, footerContent: null });
  });

  it('is not sent while the page does not say enough to judge', () => {
    expect(checkRequest({ ...draft, salesChannelId: '' }, null)).toBeNull();
    expect(checkRequest({ ...draft, code: 'Not A Code' }, null)).toBeNull();
    expect(checkRequest({ ...draft, filters: [filterRow('brand', [])] }, null)).toBeNull();
    expect(checkRequest({ ...draft, versions: [emptyVersion('pl-PL')] }, null)).toBeNull();
    expect(checkRequest({ ...draft, filters: [filterRow('a', ['1', '2', '3', '4', '5', '6', '7', '8', '9'])] }, null)).toBeNull();
  });
});

describe('the save', () => {
  it('sends every version with its documents, and an update without the fixed channel and category', () => {
    const documents = new Map([['en-US', { intro: { root: {} }, footer: 'not a document' }]]);
    const body = createBody(draft, documents);
    expect(body.languages.map((version) => version.languageCode)).toEqual(['pl-PL', 'de-DE', 'en-US']);
    expect(body.languages[2]).toMatchObject({ introContent: { root: {} }, footerContent: null });
    const update = updateBody(draft, documents, 7);
    expect(update).toMatchObject({ expectedVersion: 7, code: 'drills-bosch' });
    expect(update).not.toHaveProperty('salesChannelId');
    expect(update).not.toHaveProperty('categoryId');
  });

  it('names each required input the form refuses itself', () => {
    expect(clientProblems(draft)).toEqual([
      { kind: 'version', languageCode: 'pl-PL', field: 'heading', key: 'form.required' },
      { kind: 'version', languageCode: 'de-DE', field: 'slug', key: 'form.required' },
      { kind: 'version', languageCode: 'de-DE', field: 'title', key: 'form.required' },
    ]);
    expect(clientProblems({ ...EMPTY_DRAFT, code: 'x y', position: '-1' }).map((problem) => problem.kind === 'page' && problem.field)).toEqual([
      'salesChannelId',
      'categoryId',
      'code',
      'filters',
      'position',
    ]);
  });
});

describe('a channel change (T038 S6)', () => {
  it('keeps the versions whose language the new channel offers, matched without regard to case', () => {
    expect(offeredVersions(draft.versions, ['en-us', 'pl-PL']).map((version) => version.languageCode)).toEqual(['pl-PL', 'en-US']);
    expect(offeredVersions(draft.versions, [])).toEqual([]);
  });

  it('counts a version as holding work when any field or content area was filled', () => {
    expect(versionHasContent(emptyVersion('pl-PL'), undefined)).toBe(false);
    expect(versionHasContent({ ...emptyVersion('pl-PL'), slug: '  ' }, { intro: null, footer: null })).toBe(false);
    expect(versionHasContent({ ...emptyVersion('pl-PL'), metaDescription: 'x' }, undefined)).toBe(true);
    expect(versionHasContent(emptyVersion('pl-PL'), { intro: { root: {}, content: [] }, footer: null })).toBe(true);
  });
});

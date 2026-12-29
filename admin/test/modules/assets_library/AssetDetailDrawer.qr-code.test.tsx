import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expectNoAxeViolations } from '../../helpers/axe';
import {
  ASSET_ID,
  CHANNEL_ID,
  accessCounts,
  core,
  detail,
  en,
  mockClient,
  qrState,
  refusal,
  renderDrawer,
} from './drawer-fixtures';

/** The QR code and the openings in the asset detail drawer (`specs/225-asset-qr-codes/`). */

const client = vi.hoisted(() => ({ current: null as ReturnType<typeof mockClient> | null }));
vi.mock('../../../../packages/modules/assets_library/src/admin/api/assets-library-client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    assetsLibraryClient: new Proxy({}, { get: (_t, prop: string) => (client.current as unknown as Record<string, unknown>)[prop] }),
  };
});

const { AssetDetailDrawer } = await import(
  '../../../../packages/modules/assets_library/src/admin/components/AssetDetailDrawer'
);

const CODE = '2345abcdefgh';
const SECOND = '6b1d0f3e-9c2b-4d7a-8b6e-0f1e2d3c4b5a';
const address = (over: object = {}) => ({ ...qrState().addresses[0]!, url: `https://shop.example.test/q/${CODE}`, ...over });
const coded = (addresses = [address()]) => qrState({ code: CODE, createdAt: '2026-12-28T10:00:00.000Z', addresses });
const saved: string[] = [];

function render(permissions: readonly string[] = ['assets.read', 'assets.write']) {
  return renderDrawer(<AssetDetailDrawer assetId={ASSET_ID} onChanged={vi.fn()} onClose={vi.fn()} />, permissions);
}

beforeEach(() => {
  client.current = mockClient();
  client.current.getAsset.mockResolvedValue(detail());
  saved.length = 0;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push(this.download);
  });
  URL.createObjectURL = vi.fn(() => 'blob:qr');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

const qrRegion = () => screen.findByRole('region', { name: en('detail.section.qr') });

describe('making a code', () => {
  it('shows the code, its address and what a print depends on', async () => {
    client.current!.createQrCode.mockResolvedValue(coded());
    const user = userEvent.setup();
    const { container } = render();
    await user.click(await screen.findByRole('button', { name: en('detail.qr.make') }));
    expect(client.current!.createQrCode).toHaveBeenCalledWith(ASSET_ID);
    const region = await qrRegion();
    expect(await within(region).findByText(`https://shop.example.test/q/${CODE}`)).toBeInTheDocument();
    expect(within(region).getByText(en('detail.qr.domainNotice', { domain: 'shop.example.test' }))).toBeInTheDocument();
    expect(
      await within(region).findByRole('img', { name: en('detail.qr.imageAlt', { url: `https://shop.example.test/q/${CODE}` }) }),
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('says why it cannot: a private file, no shop address, only browsing', async () => {
    client.current!.getAsset.mockResolvedValue(detail({ visibility: 'private' }));
    const first = render();
    expect(await screen.findByText(en('detail.qr.needsPublic'))).toBeInTheDocument();
    first.unmount();

    client.current!.getAsset.mockResolvedValue(detail());
    client.current!.getQrCode.mockResolvedValue(qrState({ addresses: [address({ url: null })] }));
    const second = render();
    expect(await screen.findByText(en('detail.qr.noShopAddress'))).toBeInTheDocument();
    second.unmount();

    client.current!.getQrCode.mockResolvedValue(qrState());
    render(['assets.read']);
    expect(await screen.findByText(en('detail.qr.none'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en('detail.qr.make') })).toBeNull();
  });

  it('shows the sentence of a refusal', async () => {
    client.current!.createQrCode.mockRejectedValue(refusal(409, 'ASSET_QR_CODE_NOT_PUBLIC', 'The server’s sentence.'));
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole('button', { name: en('detail.qr.make') }));
    expect(await screen.findByText('The server’s sentence.')).toBeInTheDocument();
  });
});

describe('downloading a code', () => {
  it('asks the shop once before the first download and saves the file', async () => {
    client.current!.getQrCode.mockResolvedValue(coded());
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole('button', { name: en('detail.qr.download.svg') }));
    await waitFor(() => expect(saved).toEqual(['qr-2345abcdefgh.svg']));
    await user.click(screen.getByRole('button', { name: en('detail.qr.download.png') }));
    await waitFor(() => expect(saved).toEqual(['qr-2345abcdefgh.svg', 'qr-2345abcdefgh.png']));
    expect(client.current!.checkQrCode.mock.calls).toEqual([[ASSET_ID, CHANNEL_ID]]);
    expect(client.current!.getQrCodeImage).toHaveBeenLastCalledWith(ASSET_ID, CHANNEL_ID, 'png');
    for (const key of ['not_available', 'not_served', 'unreachable']) {
      expect(screen.queryByText(en(`detail.qr.check.${key}`))).toBeNull();
    }
  });

  it.each(['not_available', 'not_served', 'unreachable'])('warns and still downloads when the shop answers %s', async (result) => {
    client.current!.getQrCode.mockResolvedValue(coded());
    client.current!.checkQrCode.mockResolvedValue(result);
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole('button', { name: en('detail.qr.download.svg') }));
    expect(await screen.findByText(en(`detail.qr.check.${result}`))).toBeInTheDocument();
    await waitFor(() => expect(saved).toHaveLength(1));
  });

  it('prints the domain of the channel that is picked, asked for each channel', async () => {
    client.current!.getQrCode.mockResolvedValue(
      coded([
        address(),
        address({ channelId: SECOND, channelCode: 'b2c', channelName: {}, url: `https://second.example.test/q/${CODE}` }),
        address({ channelId: 'x', channelCode: 'none', url: null }),
      ]),
    );
    const user = userEvent.setup();
    render();
    const select = await screen.findByLabelText(en('detail.qr.channel'));
    // A channel without a shop address has nothing to print; one without a name shows its code.
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Wholesale', 'b2c']);
    await user.click(screen.getByRole('button', { name: en('detail.qr.download.svg') }));
    await waitFor(() => expect(saved).toHaveLength(1));
    await user.selectOptions(select, SECOND);
    expect(await screen.findByText(`https://second.example.test/q/${CODE}`)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: en('detail.qr.download.svg') }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(client.current!.checkQrCode.mock.calls.map((call) => call[1])).toEqual([CHANNEL_ID, SECOND]);
  });
});

describe('the openings', () => {
  const days = [
    { day: '2026-12-27', qr: 0, direct: 0 },
    { day: '2026-12-28', qr: 3, direct: 2 },
  ];
  const cells = (region: HTMLElement, row: string) =>
    within(within(region).getByRole('row', { name: new RegExp(`^${row}`) })).getAllByRole('cell').map((cell) => cell.textContent);
  const region = () => screen.findByRole('region', { name: en('detail.section.openings') });

  it('shows the total and the last 30 days, by code and by direct link, and the time zone', async () => {
    client.current!.getAccessCounts.mockResolvedValue(
      accessCounts({ timeZone: 'Europe/Warsaw', totals: { qr: 1234, direct: 9 }, days }),
    );
    render();
    const shown = await region();
    expect(cells(shown, en('detail.openings.total'))).toEqual(['1,234', '9']);
    expect(cells(shown, en('detail.openings.last30'))).toEqual(['3', '2']);
    expect(cells(shown, 'Dec 28, 2026')).toEqual(['3', '2']);
    expect(within(shown).getByText(en('detail.openings.help', { timeZone: 'Europe/Warsaw' }))).toBeInTheDocument();
  });

  it('says "not counted", never zero, when the direct link leads past the platform', async () => {
    client.current!.getAccessCounts.mockResolvedValue(
      accessCounts({ totals: { qr: 3, direct: 0 }, days, directCoverage: 'none' }),
    );
    render();
    const shown = await region();
    expect(cells(shown, en('detail.openings.total'))).toEqual(['3', en('detail.openings.notCounted')]);
    expect(within(shown).getByText(en('detail.openings.coverage.none'))).toBeInTheDocument();
  });

  it.each(['front_address', 'permalink_only'] as const)('says what is missing: %s', async (directCoverage) => {
    client.current!.getAccessCounts.mockResolvedValue(accessCounts({ directCoverage }));
    render();
    expect(await screen.findByText(en(`detail.openings.coverage.${directCoverage}`))).toBeInTheDocument();
  });
});

describe('taking the file away', () => {
  const warning = en('detail.qr.warning.stops', { count: 41 });

  it('warns before a delete that a printed code stops, with its openings, and deletes only then', async () => {
    client.current!.getQrCode.mockResolvedValue(coded());
    client.current!.getAccessCounts.mockResolvedValue(accessCounts({ totals: { qr: 41, direct: 0 } }));
    client.current!.softDeleteAsset.mockResolvedValue({});
    const user = userEvent.setup();
    render();
    await screen.findByRole('button', { name: en('detail.qr.download.svg') });
    await user.click(screen.getByRole('button', { name: new RegExp(en('detail.softDelete')) }));
    const dialog = await screen.findByRole('dialog', { name: en('detail.delete.qrTitle') });
    expect(within(dialog).getByText(warning)).toBeInTheDocument();
    expect(client.current!.softDeleteAsset).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: new RegExp(en('detail.softDelete')) }));
    await waitFor(() => expect(client.current!.softDeleteAsset).toHaveBeenCalledWith(ASSET_ID));
  });

  it('waits for the answer while it loads, and says neither "could not be checked" nor "0 times"', async () => {
    let answer: (state: ReturnType<typeof coded>) => void = () => undefined;
    client.current!.getQrCode.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    client.current!.getAccessCounts.mockResolvedValue(accessCounts({ totals: { qr: 41, direct: 0 } }));
    const user = userEvent.setup();
    render();
    const remove = await screen.findByRole('button', { name: new RegExp(en('detail.softDelete')) });
    const change = screen.getByRole('button', { name: `${core('common.statusChange.change')} ${en('detail.visibility')}` });
    expect(remove).toBeDisabled();
    expect(change).toBeDisabled();
    expect(screen.getByText(en('detail.qr.warning.loading'))).toBeInTheDocument();
    answer(coded());
    await waitFor(() => expect(remove).toBeEnabled());
    expect(change).toBeEnabled();
    await user.click(remove);
    expect(await screen.findByText(warning)).toBeInTheDocument();
  });

  it('says it could not tell when the code could not be read', async () => {
    client.current!.getQrCode.mockRejectedValue(new Error('offline'));
    const user = userEvent.setup();
    render();
    await screen.findByText(en('detail.qr.loadFailed'));
    await user.click(screen.getByRole('button', { name: new RegExp(en('detail.softDelete')) }));
    expect(await screen.findByText(en('detail.qr.warning.unknown'))).toBeInTheDocument();
  });

  it('warns before the file is made private', async () => {
    client.current!.getQrCode.mockResolvedValue(coded());
    client.current!.getAccessCounts.mockResolvedValue(accessCounts({ totals: { qr: 41, direct: 0 } }));
    const user = userEvent.setup();
    render();
    await screen.findByRole('button', { name: en('detail.qr.download.svg') });
    await user.click(screen.getByRole('button', { name: `${core('common.statusChange.change')} ${en('detail.visibility')}` }));
    const choice = await screen.findByRole('dialog', { name: en('detail.visibilityChangeTitle') });
    await user.click(within(choice).getByRole('button', { name: core('common.statusChange.continue') }));
    const dialog = await screen.findByRole('dialog', { name: core('common.statusChange.confirmTitle') });
    expect(within(dialog).getByText(new RegExp(warning.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument();
  });
});

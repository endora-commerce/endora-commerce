// The QR code and the openings of an asset (`specs/225-asset-qr-codes/`): two sections of the detail
// drawer. The code is made once, shown with the domain of the channel the operator picks, and
// downloaded for a print; the shop is asked first whether it answers the code, and a shop that does
// not is a warning beside the downloads, never a block.

import { useEffect, useId, useState, type ReactNode } from 'react';
import { Download } from 'lucide-react';
import { pickLocalized, type AssetQrCodeAddress, type AssetQrCodeCheckResult, type AssetQrCodeFormat } from '@endora-commerce/contracts';
import { Alert, AlertDescription, Button, EditorSection, Label, Select } from '@endora-commerce/admin-kit/ui';
import { formatDate } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { assetsLibraryClient } from '../api/assets-library-client.js';
import type { AssetQrCodeRead } from '../lib/use-asset-qr-code.js';

export interface AssetQrCodeSectionProps {
  assetId: string;
  qr: AssetQrCodeRead;
  fileIsPublic: boolean;
  canWrite: boolean;
  /** The sentence to show for a refused request. */
  sentenceOf: (error: unknown) => string;
}

export function AssetQrCodeSection({ assetId, qr, fileIsPublic, canWrite, sentenceOf }: AssetQrCodeSectionProps): ReactNode {
  const t = useTranslation('assets_library');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const make = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await qr.create();
    } catch (e) {
      setError(sentenceOf(e));
    } finally {
      setBusy(false);
    }
  };

  const printable = qr.state?.addresses.filter((address) => address.url !== null) ?? [];
  let body: ReactNode;
  if (qr.failed) {
    body = <Note>{t('detail.qr.loadFailed')}</Note>;
  } else if (qr.state === null) {
    body = <Note>{t('common.loading')}</Note>;
  } else if (printable.length === 0) {
    body = <Note>{t('detail.qr.noShopAddress')}</Note>;
  } else if (qr.state.code !== null) {
    body = <PrintedCode assetId={assetId} code={qr.state.code} addresses={printable} fileIsPublic={fileIsPublic} sentenceOf={sentenceOf} />;
  } else if (!fileIsPublic) {
    body = <Note>{t('detail.qr.needsPublic')}</Note>;
  } else if (!canWrite) {
    body = <Note>{t('detail.qr.none')}</Note>;
  } else {
    body = (
      <>
        <Note>{t('detail.qr.intro')}</Note>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={(): void => void make()}>
          {t('detail.qr.make')}
        </Button>
      </>
    );
  }

  return (
    <EditorSection as="h3" title={t('detail.section.qr')}>
      {body}
      {error !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </EditorSection>
  );
}

function Note({ children }: { children: ReactNode }): ReactNode {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

/** Saves a file the browser holds under a name. */
function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function PrintedCode({
  assetId,
  code,
  addresses,
  fileIsPublic,
  sentenceOf,
}: {
  assetId: string;
  code: string;
  addresses: readonly AssetQrCodeAddress[];
  fileIsPublic: boolean;
  sentenceOf: (error: unknown) => string;
}): ReactNode {
  const t = useTranslation('assets_library');
  const { language } = useTranslationContext();
  const selectId = useId();
  const [channelId, setChannelId] = useState(addresses[0]!.channelId);
  const [image, setImage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What the shop of each channel answered, asked before the first download with its domain. */
  const [checks, setChecks] = useState<Readonly<Record<string, AssetQrCodeCheckResult>>>({});
  const address = addresses.find((each) => each.channelId === channelId) ?? addresses[0]!;
  const nameOf = (each: AssetQrCodeAddress): string =>
    pickLocalized(each.channelName, language) || each.channelCode;

  useEffect(() => {
    let active = true;
    let url: string | null = null;
    setImage(null);
    assetsLibraryClient
      .getQrCodeImage(assetId, address.channelId, 'svg')
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setImage(url);
      })
      .catch((e: unknown) => {
        if (active) setError(sentenceOf(e));
      });
    return (): void => {
      active = false;
      if (url !== null) URL.revokeObjectURL(url);
    };
    // `sentenceOf` only words a refusal; a new one is no reason to draw the code again.
  }, [assetId, address.channelId]); // eslint-disable-line react-hooks/exhaustive-deps

  const download = async (format: AssetQrCodeFormat): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      if (checks[address.channelId] === undefined) {
        const result = await assetsLibraryClient
          .checkQrCode(assetId, address.channelId)
          .catch((): AssetQrCodeCheckResult => 'unreachable');
        setChecks((held) => ({ ...held, [address.channelId]: result }));
      }
      // Named here: a panel on another origin than the API cannot read the name the answer carries.
      saveBlob(await assetsLibraryClient.getQrCodeImage(assetId, address.channelId, format), `qr-${code}.${format}`);
    } catch (e) {
      setError(sentenceOf(e));
    } finally {
      setBusy(false);
    }
  };

  const check = checks[address.channelId];
  // A private file is not opened by its code, which the note above the downloads says already.
  const warning = check === undefined || check === 'opens' || !fileIsPublic ? null : check;

  return (
    <div className="space-y-2">
      {fileIsPublic ? null : <Note>{t('detail.qr.notPublicNow')}</Note>}
      {addresses.length > 1 ? (
        <div className="space-y-1">
          <Label htmlFor={selectId}>{t('detail.qr.channel')}</Label>
          <Select id={selectId} value={address.channelId} disabled={busy} onChange={(e): void => setChannelId(e.target.value)}>
            {addresses.map((each) => (
              <option key={each.channelId} value={each.channelId}>
                {nameOf(each)}
              </option>
            ))}
          </Select>
          <Note>{t('detail.qr.channelHelp')}</Note>
        </div>
      ) : null}
      {/* White whatever the theme: a code is read by its contrast. */}
      <div className="flex size-44 items-center justify-center rounded border bg-white">
        {image !== null ? <img src={image} alt={t('detail.qr.imageAlt', { url: address.url ?? '' })} className="size-full" /> : null}
      </div>
      <p className="break-all font-mono text-xs">{address.url}</p>
      <div className="flex flex-wrap gap-2">
        {(['svg', 'png'] as const).map((format) => (
          <Button key={format} type="button" size="sm" variant="outline" disabled={busy} onClick={(): void => void download(format)}>
            <Download className="mr-1 size-4" aria-hidden="true" /> {t(`detail.qr.download.${format}`)}
          </Button>
        ))}
      </div>
      <Note>{t('detail.qr.domainNotice', { domain: new URL(address.url!).host })}</Note>
      <div role="status" aria-live="polite">
        {warning !== null ? (
          <Alert variant="warning">
            <AlertDescription>{t(CHECK_WARNINGS[warning] ?? CHECK_WARNINGS.unreachable)}</AlertDescription>
          </Alert>
        ) : null}
      </div>
      {error !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

const CHECK_WARNINGS: Readonly<Record<Exclude<AssetQrCodeCheckResult, 'opens'>, string>> = {
  not_available: 'detail.qr.check.not_available',
  not_served: 'detail.qr.check.not_served',
  unreachable: 'detail.qr.check.unreachable',
};

const COVERAGE_NOTES = {
  front_address: 'detail.openings.coverage.front_address',
  permalink_only: 'detail.openings.coverage.permalink_only',
  none: 'detail.openings.coverage.none',
} as const;

/** How many times the file was opened, by its code and by its direct link. */
export function AssetOpeningsSection({ qr }: { qr: AssetQrCodeRead }): ReactNode {
  const t = useTranslation('assets_library');
  const { language } = useTranslationContext();
  const { counts } = qr;
  if (counts === null) return null;
  const number = (value: number): string => new Intl.NumberFormat(language).format(value);
  // A figure is not made up: a link that leads past the platform has none, unless it once had.
  const uncounted = counts.directCoverage === 'none' && counts.totals.direct === 0;
  const direct = (value: number): string => (uncounted ? t('detail.openings.notCounted') : number(value));
  const last30 = (kind: 'qr' | 'direct'): number => counts.days.reduce((sum, day) => sum + day[kind], 0);
  const opened = counts.days.filter((day) => day.qr > 0 || day.direct > 0).reverse();
  const note = counts.directCoverage === 'all' ? undefined : COVERAGE_NOTES[counts.directCoverage];

  return (
    <EditorSection as="h3" title={t('detail.section.openings')}>
      <table className="w-full table-fixed text-xs">
        <thead>
          <tr className="text-muted-foreground">
            <td />
            <th scope="col" className="py-1 text-right font-medium">{t('detail.openings.qr')}</th>
            <th scope="col" className="py-1 text-right font-medium">{t('detail.openings.direct')}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row" className="py-1 text-left font-normal">{t('detail.openings.total')}</th>
            <td className="text-right tabular-nums">{number(counts.totals.qr)}</td>
            <td className="text-right tabular-nums">{direct(counts.totals.direct)}</td>
          </tr>
          <tr>
            <th scope="row" className="py-1 text-left font-normal">{t('detail.openings.last30')}</th>
            <td className="text-right tabular-nums">{number(last30('qr'))}</td>
            <td className="text-right tabular-nums">{direct(last30('direct'))}</td>
          </tr>
        </tbody>
      </table>
      {opened.length > 0 ? (
        <details className="text-xs">
          <summary className="cursor-pointer">{t('detail.openings.byDay')}</summary>
          <table className="mt-1 w-full table-fixed">
            <thead className="sr-only">
              <tr>
                <th scope="col">{t('detail.openings.day')}</th>
                <th scope="col">{t('detail.openings.qr')}</th>
                <th scope="col">{t('detail.openings.direct')}</th>
              </tr>
            </thead>
            <tbody>
              {opened.map((day) => (
                <tr key={day.day}>
                  <th scope="row" className="py-1 text-left font-normal">{formatDate(day.day, language)}</th>
                  <td className="text-right tabular-nums">{number(day.qr)}</td>
                  <td className="text-right tabular-nums">{direct(day.direct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}
      <Note>{t('detail.openings.help', { timeZone: counts.timeZone })}</Note>
      {note !== undefined ? <Note>{t(note)}</Note> : null}
    </EditorSection>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AssetAccessCounts, AssetQrCodeState } from '@endora-commerce/contracts';
import { assetsLibraryClient } from '../api/assets-library-client.js';

/** An asset's QR code as the drawer reads it: what its section shows and its dialogs warn about. */
export interface AssetQrCodeRead {
  /** `null` while it loads and when it could not be read. */
  readonly state: AssetQrCodeState | null;
  readonly counts: AssetAccessCounts | null;
  readonly failed: boolean;
  readonly create: () => Promise<void>;
}

/** Reads the code and the counts of one asset; `create` makes the code and rejects when refused. */
export function useAssetQrCode(assetId: string): AssetQrCodeRead {
  const [state, setState] = useState<AssetQrCodeState | null>(null);
  const [counts, setCounts] = useState<AssetAccessCounts | null>(null);
  const [failed, setFailed] = useState(false);
  const alive = useRef(false);

  useEffect(() => {
    alive.current = true;
    Promise.all([assetsLibraryClient.getQrCode(assetId), assetsLibraryClient.getAccessCounts(assetId)])
      .then(([nextState, nextCounts]) => {
        if (!alive.current) return;
        setState(nextState);
        setCounts(nextCounts);
      })
      .catch(() => {
        if (alive.current) setFailed(true);
      });
    return (): void => {
      alive.current = false;
    };
  }, [assetId]);

  const create = useCallback(async (): Promise<void> => {
    const next = await assetsLibraryClient.createQrCode(assetId);
    if (alive.current) setState(next);
  }, [assetId]);

  return { state, counts, failed, create };
}

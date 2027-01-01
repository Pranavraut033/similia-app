import React, { useEffect, useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import type { UiStrings } from '@similia/core';
import { withSystemUi } from '../security/system-ui';
import type { Extra } from '../text';
import { Notice, Sheet, T, Waiting } from '../ui/kit';

/** Reads the computer's code. Stays open and says why when a code does not work. */
export function Scan({ s, x, onCode, onClose }: { s: UiStrings; x: Extra; onCode: (raw: string) => Promise<void>; onClose: () => void }) {
  const [permission, , read] = useCameraPermissions();
  const [, ask] = useCameraPermissions();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const last = useRef('');
  useEffect(() => {
    withSystemUi(ask).then(read).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const scanned = async (raw: string) => {
    // The camera reports the same code many times a second.
    if (busy || raw === last.current) return;
    last.current = raw;
    setBusy(true);
    setError('');
    try {
      await onCode(raw);
    } catch (e) {
      setError(e instanceof Error ? e.message : s.common.error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={s.sync.scan} sub={s.sync.codeWorks} onClose={onClose} closeLabel={s.common.close}>
      {permission?.granted ? (
        <View style={{ height: 320, borderRadius: 14, overflow: 'hidden' }}>
          <CameraView style={{ flex: 1 }} barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={({ data }) => scanned(data)} />
        </View>
      ) : permission && !permission.canAskAgain ? (
        <Notice text={x.camera} action={s.recording.openSettings} onAction={() => Linking.openSettings()} />
      ) : (
        <Waiting />
      )}
      {busy ? <T live>{s.sync.syncing}</T> : null}
      {error ? <Notice tone="stop" text={error} /> : null}
    </Sheet>
  );
}

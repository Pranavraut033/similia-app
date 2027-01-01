import React, { useState } from 'react';
import { Modal, View } from 'react-native';
import { File } from 'expo-file-system';
import type { UiStrings } from '@similia/core';
import SimiliaNative from '../../modules/similia-native';
import { useColors } from '../shell/context';
import { restoreBackup } from '../backup/archive';
import { withSystemUi } from '../security/system-ui';
import type { Extra } from '../text';
import { Button, Field, Notice, T, Waiting } from '../ui/kit';
import { useRecordingId } from '../voice/session';

/** `onDone` opens the records again, whether or not the restore worked. */
export function Restore({ s, x, onDone, replaces }: { s: UiStrings; x: Extra; onDone: (restored: boolean) => Promise<void>; replaces?: boolean }) {
  const c = useColors();
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const recording = useRecordingId();

  const restore = async () => {
    setError('');
    const picked = await withSystemUi(() => File.pickFileAsync());
    if (picked.canceled) return;
    setRunning(true);
    let ok = false;
    try {
      await restoreBackup(picked.result.uri, passphrase);
      ok = true;
    } catch (e) {
      setError((e as { code?: string }).code === 'already_recording' ? s.login.recordingOn : s.backup.wrong);
    } finally {
      await onDone(ok).catch(() => {});
      setRunning(false);
    }
  };

  return (
    <View style={{ gap: 12 }}>
      {/* Covers everything, so nothing can be written while the records are being swapped. */}
      <Modal visible={running} onRequestClose={() => {}} statusBarTranslucent navigationBarTranslucent>
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: c.paper }}>
          <Waiting />
          <T size={18} weight="bold" live>{s.backup.restoring}</T>
        </View>
      </Modal>
      {recording ? <Notice text={s.login.recordingOn} action={s.login.stopRecording} onAction={() => SimiliaNative.stopRecording()} /> : null}
      {replaces ? <Notice tone="stop" text={s.backup.restoreBody} /> : null}
      <Field name={s.backup.passphrase} value={passphrase} onChangeText={setPassphrase} secureTextEntry autoCapitalize="none" autoCorrect={false} error={error} />
      <Button title={x.chooseFile} kind={replaces ? 'danger' : 'primary'} disabled={!passphrase || !!recording} onPress={restore} />
    </View>
  );
}

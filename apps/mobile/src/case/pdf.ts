import * as FileSystem from 'expo-file-system/legacy';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import type * as SQLite from 'expo-sqlite';
import { renderPrescriptionHtml, type Locale, type Patient, type Prescription, type PrescriptionItem, type Visit } from '@similia/core';
import { getClinic, getDoctor } from '../db/repository';
import { withSystemUi } from '../security/system-ui';

export interface PrintableRx {
  rx: Prescription & { items: PrescriptionItem[]; replaced: number };
  patient: Patient;
  visit: Pick<Visit, 'visit_date' | 'next_followup_at'>;
}

/** Null while the letterhead has no address or registration number: such a page must not leave the clinic. */
export async function prescriptionHtml(db: SQLite.SQLiteDatabase, { rx, patient, visit }: PrintableRx, locale: Locale): Promise<string | null> {
  const clinic = await getClinic(db);
  const doctor = await getDoctor(db, rx.doctor_id);
  if (!clinic?.address.trim() || !doctor || !(doctor.reg_no || clinic.doctor_reg_no).trim()) return null;
  const html = renderPrescriptionHtml(
    { clinic, doctor, patient, visit, prescription: rx, items: rx.items },
    locale,
  );
  // Android's fonts have no such sign: it prints as an empty box.
  return html.replaceAll('℞', 'Rx');
}

export const printHtml = (html: string): Promise<void> => withSystemUi(() => Print.printAsync({ html, width: 420, height: 595 }));

/** A5 at 72 dots an inch. The readable file is deleted once the other app has had it. */
export async function shareHtml(html: string, name: string): Promise<void> {
  const { uri } = await Print.printToFileAsync({ html, width: 420, height: 595 });
  const named = `${FileSystem.cacheDirectory}${name.replace(/[^\w-]+/g, '-')}.pdf`;
  await FileSystem.moveAsync({ from: uri, to: named });
  await withSystemUi(() => Sharing.shareAsync(named, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf' }));
}

/** Prescriptions that were shared stay readable in the cache until here: an app may still be reading one. */
export async function removePlainPdfs(): Promise<void> {
  const dir = FileSystem.cacheDirectory!;
  for (const path of [dir, `${dir}Print/`]) {
    const names = await FileSystem.readDirectoryAsync(path).catch(() => []);
    for (const n of names) if (n.endsWith('.pdf')) await FileSystem.deleteAsync(`${path}${n}`, { idempotent: true });
  }
}

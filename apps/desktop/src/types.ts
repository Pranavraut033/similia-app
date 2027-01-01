import type { Appointment, FeeLedgerEntry, Patient, Prescription, PrescriptionItem, RecordingConsent, StaffMember, StaffRole, Visit, VoiceRecording, ClinicConfig, Reminder } from '@similia/core';

// The rows of packages/core with what the commands in src-tauri add to them.
export interface Me { id: string; name: string; role: StaffRole }
export interface Status {
  stage: 'new' | 'waiting' | 'ready';
  /** The last phone that tried to bring its clinic did not hold the admin's PIN. */
  joinRefused: boolean;
  clinicName: string;
  locale: 'en' | 'hi' | null;
  lockMinutes: number;
  people: { id: string; name: string; role: StaffRole; can_sign_in: 0 | 1 }[];
  me: Me | null;
  resetAdminPin: boolean;
  books: boolean;
}
/** The front desk's rows come without the clinical columns. */
export type PatientRow = Omit<Patient, 'allergies' | 'medical_history' | 'family_history' | 'past_treatment'> &
  Partial<Pick<Patient, 'allergies' | 'medical_history' | 'family_history' | 'past_treatment'>> & { pending_paise: number; last_seen?: string | null; changed_by?: string | null };
export type AppointmentRow = Appointment & { patient_name: string; clinic_uid: string; patient_phone: string; staff_name: string | null; moved_from: string | null };
export type RxRow = Prescription & { doctor_name: string | null; doctor_reg_no: string | null; replaced: 0 | 1; items: PrescriptionItem[] };
export type RecordingRow = VoiceRecording & { audio_here: boolean };
export type VisitRow = Visit & { doctor_name?: string | null };
export interface Chart {
  patient: PatientRow;
  visits: VisitRow[];
  prescriptions: RxRow[];
  recordings: RecordingRow[];
  consents: (RecordingConsent & { staff_name: string | null })[];
}
export type FeeRow = FeeLedgerEntry & { staff_name: string | null; reversed: 0 | 1 };
export type FollowUpRow = Reminder & { patient_name: string; patient_phone: string; clinic_uid: string };
export type StaffRow = StaffMember & { can_sign_in: 0 | 1 };
export interface ClinicInfo { clinic: ClinicConfig; staff: StaffRow[] }
export interface BookHit { kind: 'mm' | 'rubric'; id: string; title: string; subtitle: string; snippet: string; remedyId: string | null; remedies: string[] }

/** What a screen needs to know about the place it is in. */
export interface Place { screen: Screen; patientId: string | null; patientName: string }
export type Screen = 'today' | 'patients' | 'followUps' | 'fees' | 'books' | 'sync' | 'backup' | 'clinic';
export type Go = (screen: Screen, patient?: { id: string; name: string }) => void;
export const isDoctor = (me: Me): boolean => me.role !== 'receptionist';

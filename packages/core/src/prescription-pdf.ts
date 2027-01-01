import type {
  ClinicConfig,
  Locale,
  Patient,
  Prescription,
  PrescriptionItem,
  StaffMember,
  Visit,
} from './types.ts';
import { localDateTime } from './validation.ts';

export interface PrescriptionPdfData {
  clinic: Pick<ClinicConfig, 'clinic_name' | 'address' | 'phone' | 'doctor_reg_no'>;
  doctor: Pick<StaffMember, 'name' | 'reg_no'>;
  patient: Pick<Patient, 'clinic_uid' | 'full_name' | 'dob_or_age' | 'sex' | 'allergies'>;
  visit: Pick<Visit, 'visit_date' | 'next_followup_at'>;
  /** `replaced`: a newer prescription took its place, which the page then says. */
  prescription: Pick<Prescription, 'id' | 'issued_at' | 'notes'> & { replaced: boolean | number };
  items: readonly Pick<
    PrescriptionItem,
    'remedy_name' | 'potency' | 'dose' | 'frequency' | 'duration_days' | 'instructions'
  >[];
}

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const LABELS: Record<Locale, Record<string, string>> = {
  en: {
    regNo: 'Reg. No.',
    patient: 'Patient',
    id: 'ID',
    ageSex: 'Age / Sex',
    date: 'Date',
    allergies: 'Allergies',
    remedy: 'Remedy',
    potency: 'Potency',
    doseFreq: 'Dose & Frequency',
    days: 'Days',
    instructions: 'Instructions',
    notes: 'Notes',
    followUp: 'Next Follow-up',
    signature: "Doctor's Signature",
    generatedBy: 'Printed offline with Similia',
    daysUnit: 'd',
    replaced: 'Replaced by a newer prescription',
  },
  hi: {
    regNo: 'पंजी. सं.',
    patient: 'रोगी',
    id: 'आईडी',
    ageSex: 'आयु / लिंग',
    date: 'तिथि',
    allergies: 'एलर्जी',
    remedy: 'औषधि (Remedy)',
    potency: 'पोटेंसी',
    doseFreq: 'खुराक व समय',
    days: 'दिन',
    instructions: 'निर्देश',
    notes: 'टिप्पणी',
    followUp: 'अगली जांच (Follow-up)',
    signature: 'चिकित्सक के हस्ताक्षर',
    generatedBy: 'Similia द्वारा ऑफ़लाइन मुद्रित',
    daysUnit: ' दिन',
    replaced: 'इसकी जगह नया पर्चा जारी हो चुका है',
  },
};

/** The clinic's own day. Stored times are UTC, a day behind before 5:30 in India. */
const dayOf = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : localDateTime(iso).date);

export function renderPrescriptionHtml(data: PrescriptionPdfData, locale: Locale = 'en'): string {
  const t = LABELS[locale];
  const regNo = data.doctor.reg_no || data.clinic.doctor_reg_no;
  const rows = data.items
    .map(
      (item, idx) => `
      <tr>
        <td class="num">${idx + 1}</td>
        <td class="remedy">${escapeHtml(item.remedy_name)}</td>
        <td class="mono">${escapeHtml(item.potency)}</td>
        <td>${escapeHtml([item.dose, item.frequency].filter(Boolean).join(' · '))}</td>
        <td class="num">${item.duration_days ? `${Number(item.duration_days)}${t.daysUnit}` : '—'}</td>
        <td>${escapeHtml(item.instructions)}</td>
      </tr>`,
    )
    .join('');

  return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8" />
  <title>Rx — ${escapeHtml(data.patient.full_name)}</title>
  <style>
    @page { size: A5 portrait; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      font-family: "Instrument Sans", "Noto Sans Devanagari", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #16201D;
      margin: 0;
      padding: 0;
      font-size: 11px;
      line-height: 1.45;
    }
    .header {
      border-bottom: 1.5px solid #1E4D3B;
      padding-bottom: 8px;
      margin-bottom: 10px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
    }
    .clinic { font-size: 15px; font-weight: 700; color: #1E4D3B; margin: 0 0 2px; }
    .meta { font-size: 10px; color: #4A5854; margin: 0; }
    .doctor { text-align: right; }
    .doctor-name { font-size: 12px; font-weight: 600; margin: 0; }
    .patient-box {
      display: grid;
      grid-template-columns: 1.5fr 1fr 1fr;
      gap: 6px 10px;
      padding: 7px 9px;
      border: 1px solid #D8DDD9;
      background: #F8F7F4;
      margin-bottom: 12px;
    }
    .label { font-size: 9px; text-transform: uppercase; letter-spacing: 0.04em; color: #4A5854; display: block; }
    .rx-mark { font-size: 20px; font-weight: 700; color: #A8580C; margin: 4px 0 6px; font-family: Georgia, serif; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
    th {
      text-align: left;
      font-size: 9px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #4A5854;
      border-bottom: 1px solid #16201D;
      padding: 5px 4px;
    }
    td { border-bottom: 1px solid #D8DDD9; padding: 6px 4px; vertical-align: top; }
    .remedy { font-weight: 600; }
    .mono { font-family: "IBM Plex Mono", ui-monospace, monospace; font-weight: 600; color: #1E4D3B; }
    .num { width: 28px; text-align: center; }
    .replaced { border: 1.5px solid #16201D; padding: 5px 9px; margin: 0 0 10px; font-size: 12px; font-weight: 700; text-align: center; }
    .notes { border-left: 2px solid #A8580C; padding-left: 8px; margin: 10px 0; color: #16201D; }
    .footer {
      margin-top: 22px;
      padding-top: 8px;
      border-top: 1px solid #D8DDD9;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      font-size: 10px;
      color: #4A5854;
    }
    .sig { border-top: 1px solid #16201D; padding-top: 4px; min-width: 130px; text-align: center; color: #16201D; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <p class="clinic">${escapeHtml(data.clinic.clinic_name)}</p>
      <p class="meta">${escapeHtml(data.clinic.address)}</p>
      ${data.clinic.phone ? `<p class="meta">${escapeHtml(data.clinic.phone)}</p>` : ''}
    </div>
    <div class="doctor">
      <p class="doctor-name">${escapeHtml(data.doctor.name)}</p>
      ${regNo ? `<p class="meta">${t.regNo}: ${escapeHtml(regNo)}</p>` : ''}
    </div>
  </div>

  ${data.prescription.replaced ? `<p class="replaced">${t.replaced}</p>` : ''}
  <div class="patient-box">
    <div><span class="label">${t.patient}</span><strong>${escapeHtml(data.patient.full_name)}</strong></div>
    <div><span class="label">${t.id}</span>${escapeHtml(data.patient.clinic_uid)}</div>
    <div><span class="label">${t.date}</span>${escapeHtml(dayOf(data.prescription.issued_at))}</div>
    <div><span class="label">${t.ageSex}</span>${escapeHtml(data.patient.dob_or_age)} / ${escapeHtml(data.patient.sex)}</div>
    ${data.patient.allergies ? `<div style="grid-column: span 2"><span class="label">${t.allergies}</span>${escapeHtml(data.patient.allergies)}</div>` : ''}
  </div>

  <div class="rx-mark">℞</div>
  <table>
    <thead>
      <tr>
        <th class="num">#</th>
        <th>${t.remedy}</th>
        <th>${t.potency}</th>
        <th>${t.doseFreq}</th>
        <th class="num">${t.days}</th>
        <th>${t.instructions}</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>

  ${data.prescription.notes ? `<div class="notes"><span class="label">${t.notes}</span>${escapeHtml(data.prescription.notes)}</div>` : ''}

  <div class="footer">
    <div>
      ${data.visit.next_followup_at ? `<strong>${t.followUp}:</strong> ${escapeHtml(dayOf(data.visit.next_followup_at))}<br/>` : ''}
      <span>${t.generatedBy}</span>
    </div>
    <div class="sig">${t.signature}</div>
  </div>
</body>
</html>`;
}

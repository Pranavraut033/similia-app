import type { AppointmentStatus, CustomField, FeeLedgerEntry, PairingQrPayload, Sex, SpeechLanguageHint, StaffRole } from './types.ts';

export type RbacResource =
  | 'patients_demographics'
  | 'patients_clinical_history'
  | 'appointments'
  | 'visits_clinical'
  | 'voice_recordings'
  | 'prescriptions'
  | 'fees'
  | 'books'
  | 'staff_management'
  | 'sync_pairing'
  | 'backup_export'
  | 'audit_log';

// Receptionist handles front-desk operations only; blocked from voice recordings & clinical notes.
const ROLE_MATRIX: Readonly<Record<StaffRole, ReadonlySet<RbacResource>>> = {
  admin_doctor: new Set<RbacResource>([
    'patients_demographics',
    'patients_clinical_history',
    'appointments',
    'visits_clinical',
    'voice_recordings',
    'prescriptions',
    'fees',
    'books',
    'staff_management',
    'sync_pairing',
    'backup_export',
    'audit_log',
  ]),
  doctor: new Set<RbacResource>([
    'patients_demographics',
    'patients_clinical_history',
    'appointments',
    'visits_clinical',
    'voice_recordings',
    'prescriptions',
    'fees',
    'books',
  ]),
  receptionist: new Set<RbacResource>([
    'patients_demographics',
    'appointments',
    'fees',
  ]),
};

export function canAccess(role: StaffRole, resource: RbacResource): boolean {
  return ROLE_MATRIX[role].has(resource);
}

/**
 * Who may scan a pairing code. The admin cannot sign in on a device paired for a doctor or the front desk, so there
 * anyone may: the admin's say is the code itself, which only the admin can show on the computer.
 */
export function canScanPairingCode(role: StaffRole, deviceRole: StaffRole | null): boolean {
  return canAccess(role, 'sync_pairing') || (deviceRole !== null && deviceRole !== 'admin_doctor');
}

export interface FeeBalance {
  totalChargesPaise: number;
  totalPaymentsPaise: number;
  totalWaiversPaise: number;
  totalRefundsPaise: number;
  pendingPaise: number;
}

export function computeFeeBalance(entries: readonly FeeLedgerEntry[]): FeeBalance {
  let totalChargesPaise = 0;
  let totalPaymentsPaise = 0;
  let totalWaiversPaise = 0;
  let totalRefundsPaise = 0;

  for (const e of entries) {
    if (e.deleted_at) continue;
    if (!Number.isInteger(e.amount_paise) || e.amount_paise <= 0) {
      throw new Error(`Invalid fee amount_paise: ${e.amount_paise}`);
    }
    const amount = e.reverses_id ? -e.amount_paise : e.amount_paise;
    switch (e.entry_type) {
      case 'charge':
        totalChargesPaise += amount;
        break;
      case 'payment':
        totalPaymentsPaise += amount;
        break;
      case 'waiver':
        totalWaiversPaise += amount;
        break;
      case 'refund':
        totalRefundsPaise += amount;
        break;
    }
  }

  return {
    totalChargesPaise,
    totalPaymentsPaise,
    totalWaiversPaise,
    totalRefundsPaise,
    pendingPaise: totalChargesPaise - totalPaymentsPaise - totalWaiversPaise + totalRefundsPaise,
  };
}

export function formatInr(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(Math.trunc(paise));
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const formattedRupees = rupees.toLocaleString('en-IN');
  const body = rem === 0 ? `₹${formattedRupees}` : `₹${formattedRupees}.${String(rem).padStart(2, '0')}`;
  return neg ? `-${body}` : body;
}

export function parseRupeesToPaise(input: string): number {
  const cleaned = input.trim().replace(/[₹,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    throw new Error('Enter a valid amount (e.g. 500 or 500.50)');
  }
  const [rupeePart, paisePart = ''] = cleaned.split('.') as [string, string?];
  const rupees = Number.parseInt(rupeePart, 10);
  const paise = Number.parseInt(paisePart.padEnd(2, '0'), 10);
  const total = rupees * 100 + paise;
  if (total <= 0 || !Number.isSafeInteger(total)) {
    throw new Error('Amount must be greater than zero');
  }
  return total;
}

export function isValidPin(pin: string): boolean {
  return /^\d{4,8}$/.test(pin);
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export function parsePairingQr(raw: string, nowMs: number = Date.now()): PairingQrPayload {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    throw new Error('Invalid pairing QR code format');
  }
  if (!obj || typeof obj !== 'object') {
    throw new Error('Invalid pairing QR payload');
  }
  const p = obj as Record<string, unknown>;
  if (p.v !== 2) throw new Error('Unsupported pairing QR version');
  if (typeof p.host !== 'string' || p.host.trim().length === 0) throw new Error('Missing host');
  if (typeof p.port !== 'number' || !Number.isInteger(p.port) || p.port < 1 || p.port > 65535) {
    throw new Error('Invalid port');
  }
  if (typeof p.certSha256 !== 'string' || !SHA256_HEX_RE.test(p.certSha256)) {
    throw new Error('Invalid certificate SHA-256 fingerprint');
  }
  if (typeof p.pairToken !== 'string' || p.pairToken.length < 16) {
    throw new Error('Invalid pairing token');
  }
  if (typeof p.clinicId !== 'string') {
    throw new Error('Missing clinic ID');
  }
  if (typeof p.clinicName !== 'string') {
    throw new Error('Missing clinic name');
  }
  if (typeof p.expiresAt !== 'number' || !Number.isFinite(p.expiresAt)) {
    throw new Error('Missing expiry timestamp');
  }
  if (p.expiresAt < nowMs) {
    throw new Error('Pairing QR code has expired — generate a new code on desktop');
  }

  return {
    v: 2,
    host: p.host.trim(),
    port: p.port,
    certSha256: p.certSha256.toLowerCase(),
    pairToken: p.pairToken,
    clinicId: p.clinicId,
    clinicName: p.clinicName,
    expiresAt: p.expiresAt,
  };
}

export interface RxDraft {
  remedy: string;
  remedyId: string | null;
  potency: string;
  dose: string;
  frequency: string;
  days: string;
  instructions: string;
}

export interface RxItemInput {
  remedy_name: string;
  remedy_id: string | null;
  potency: string;
  dose: string;
  frequency: string;
  /** 0 means no duration was written. */
  duration_days: number;
  instructions: string;
}

/** Turns what was typed into a prescription item. Never fills in a value that was left blank. */
export function buildRxItem(d: RxDraft): { item: RxItemInput | null; missing: string[] } {
  const missing = (['remedy', 'potency', 'dose', 'frequency'] as const).filter((k) => !d[k].trim()) as string[];
  const days = d.days.trim();
  if (days && !/^[1-9][0-9]{0,2}$/.test(days)) missing.push('days (a whole number)');
  if (missing.length) return { item: null, missing };
  return {
    item: {
      remedy_name: d.remedy.trim(),
      remedy_id: d.remedyId,
      potency: d.potency.trim(),
      dose: d.dose.trim(),
      frequency: d.frequency.trim(),
      duration_days: days ? Number(days) : 0,
      instructions: d.instructions.trim(),
    },
    missing,
  };
}

const NEXT: Readonly<Record<AppointmentStatus, readonly AppointmentStatus[]>> = {
  scheduled: ['checked_in', 'cancelled', 'no_show'],
  checked_in: ['in_consultation', 'cancelled', 'scheduled'],
  in_consultation: ['completed', 'checked_in'],
  completed: ['in_consultation'],
  cancelled: ['scheduled', 'checked_in'],
  no_show: ['scheduled', 'checked_in'],
};

/** Forward moves, plus the one step back that undoes a mistap. */
export function canMoveAppointment(from: AppointmentStatus, to: AppointmentStatus): boolean {
  return NEXT[from].includes(to);
}

/** A stored UTC time as the device's own date (YYYY-MM-DD) and clock (HH:MM). */
export function localDateTime(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return { date: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`, time: `${two(d.getHours())}:${two(d.getMinutes())}` };
}

/** The device's local day containing `at`, as the UTC bounds stored times compare against. */
export function localDayRange(at: Date): { from: string; to: string } {
  const start = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  const end = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1);
  return { from: start.toISOString(), to: end.toISOString() };
}

/** Numbers carry the device that issued them, so two offline devices never make the same one. */
export function nextPatientUid(deviceTag: string, existing: readonly string[]): string {
  const prefix = `SIM-${deviceTag.slice(0, 4).toUpperCase()}-`;
  const last = existing.filter((u) => u.startsWith(prefix)).reduce((max, u) => Math.max(max, Number(u.slice(prefix.length)) || 0), 0);
  return `${prefix}${String(last + 1).padStart(4, '0')}`;
}

/** Trims, drops untitled or empty fields and refuses a repeated title, so none overwrites another. */
export function cleanCustomFields(fields: readonly CustomField[]): CustomField[] {
  const seen = new Set<string>();
  const out: CustomField[] = [];
  for (const f of fields) {
    const title = f.title.trim();
    const value = f.value.trim();
    if (!value) continue;
    if (!title) throw new Error('Give every added field a title.');
    if (seen.has(title.toLowerCase())) throw new Error(`Two fields are called "${title}".`);
    seen.add(title.toLowerCase());
    out.push({ group: f.group, title, value });
  }
  return out;
}

/** What Whisper is told. It has no mixed language, so it detects one itself. */
export function whisperLanguage(hint: SpeechLanguageHint): 'auto' | 'hi' | 'en' | 'gu' | 'mr' {
  return hint === 'mixed' ? 'auto' : hint;
}

/** Same name and, where both have one, same phone: worth asking "is this the same person?" before saving. */
export function looksLikeSamePatient(a: { full_name: string; phone: string }, b: { full_name: string; phone: string }): boolean {
  const name = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const phone = (s: string) => s.replace(/\D/g, '').slice(-10);
  if (name(a.full_name) !== name(b.full_name)) return false;
  return !phone(a.phone) || !phone(b.phone) || phone(a.phone) === phone(b.phone);
}

/** Reads "Ravi Example 41 m 98765 43210". A part it is not sure of stays null, to be asked for. */
export function parsePatientLine(line: string): { full_name: string; age: string | null; sex: Sex | null; phone: string | null } {
  const tel = /\s((?:\+\d{1,3}[ -]?|0)?\d{5}[ -]?\d{5})(?=\s|$)/.exec(line);
  const words = (tel ? `${line.slice(0, tel.index)} ${line.slice(tel.index + tel[0].length)}` : line).trim().split(/\s+/).filter(Boolean);
  let age: string | null = null;
  let sex: Sex | null = null;
  // Only from the end, so a name is never eaten.
  while (words.length > 1) {
    const w = words[words.length - 1]!.toLowerCase().replace(/[.,]$/, '');
    const joined = /^(\d{1,3})([mf])$/.exec(w);
    if (sex === null && age === null && joined && Number(joined[1]) <= 120) {
      age = joined[1]!;
      sex = joined[2] === 'm' ? 'male' : 'female';
    } else if (sex === null && ['m', 'male'].includes(w)) sex = 'male';
    else if (sex === null && ['f', 'female'].includes(w)) sex = 'female';
    else if (age === null && /^\d{1,3}$/.test(w) && Number(w) <= 120) age = w;
    else break;
    words.pop();
  }
  return { full_name: words.join(' ').replace(/,$/, ''), age, sex, phone: tel?.[1] ?? null };
}

const N = '(?:\\d{1,2}|one|two|three|four|five|six)';
const RANGE = `${N}(?: ?(?:to|or|-) ?${N})?`;
const TIMES = `(?:once|twice|thrice|${RANGE} times)(?: (?:(?:in )?(?:a|the)|in|per|every|each) (?:day|night|week|month|hour))?`;
const EVERY = `every (?:(?:other|alternate|second|third|${RANGE}(?:st|nd|rd|th)?) )?(?:hours?|hrs?|days?|nights?|weeks?|months?|mornings?|evenings?)`;
const WORD = 'oa|od|bd|tds|qds|pid|sos|hs|stat|mornings?|noon|afternoons?|evenings?|nights?|bedtime|everyday|nightly|daily|weekly|fortnightly|monthly';
const UNIT = `(?:${TIMES}|${EVERY}|alternate (?:days?|nights?)|${WORD})`;
/** Everything side by side that says how often: "twice daily", "daily twice", "morning and night". Never the first word. */
const OFTEN = new RegExp(`(?<=\\S) ((?:(?:at|in the|on) )?${UNIT}(?:(?: (?:,|and|&|or|at|in the|on))* ${UNIT})*)(?= )`, 'gi');
// Beside one of these, a frequency was read only in part: "3x daily", "every sunday night", "once yearly".
const UNCLEAR_BEFORE = new RegExp(`^(?:x?\\d{1,2}x?|\\d{1,2}-\\d{1,2}|${N}|to|or|every|each|per|alternate|other|second|third|not|no|then|times|\\w+day)$`, 'i');
const UNCLEAR_AFTER = /^(?:x?\d{1,2}x|hours?|hourly|days?|weeks?|months?|years?|yearly|times)$/i;
const COUNT = new RegExp(`^(?:x?\\d{1,2}x?|${N})$`, 'i');
const POTENCY = /^(\d{1,4}(c|x|ch|m)?|cm|mm|q|lm\x01?\d{1,2})$/i;

/**
 * Reads "Lyc 200 4 globules twice daily 7 days" into a draft. Anything it is not sure of stays blank, and
 * buildRxItem then names it as missing. The remedy is kept as typed: a short name is never expanded.
 */
export function parseRxLine(line: string): RxDraft {
  const draft: RxDraft = { remedy: '', remedyId: null, potency: '', dose: '', frequency: '', days: '', instructions: '' };
  // A part that was read leaves a mark, so what stood next to it is still known.
  const often: string[] = [];
  let rest = ` ${line.replace(/[.,;\s]+$/, '').replace(/\s*[,;]\s*/g, ' , ').trim().replace(/\s+/g, ' ')} `;
  rest = rest.replace(OFTEN, (_, text: string) => ` \0F${often.push(text) - 1}`);
  const take = (re: RegExp, mark: string): string => {
    const m = re.exec(rest);
    // "2 to 3 pills", "repeat after 3 days": the number alone would be wrong.
    if (!m || /^(?:to|or|after|every|each|within|in|first|next|last)$/i.test(m[1] ?? '')) return '';
    rest = `${rest.slice(0, m.index)} ${m[1] && !/^(?:for|x)$/i.test(m[1]) ? `${m[1]} ` : ''}${mark} ${rest.slice(m.index + m[0].length)}`;
    return m[2]!;
  };
  draft.days = take(/(?: (\S+))? ([1-9]\d{0,2}) days? /i, '\0T');
  draft.dose = take(/(?: (\S+))? (\d{1,2} (?:globules?|pills?|drops?|tablets?|tabs?|doses?)) /i, '\0D');
  // "LM 1" is one potency.
  const words = rest.replace(/ (lm) (\d{1,2})(?= )/i, ' $1\x01$2').trim().split(/\s+/).filter(Boolean);
  const isMark = (w: string | undefined) => !!w?.startsWith('\0');
  const beside = (i: number, step: 1 | -1) => {
    let at = i + step;
    while (words[at] === ',') at += step;
    return at;
  };

  let p = words.findIndex((w, i) => i > 0 && POTENCY.test(w));
  const dose = words.indexOf('\0D');
  let clear = true;
  words.forEach((w, i) => {
    if (!w.startsWith('\0F')) return;
    const [before, after] = [beside(i, -1), beside(i, 1)];
    // In "Lyc 4 pills 3x daily" the 3x is how often, and the potency was forgotten.
    if (before === p && p > dose && dose >= 0 && COUNT.test(words[p]!)) {
      p = -1;
      clear = false;
    } else if ((before !== p && before > 0 && UNCLEAR_BEFORE.test(words[before]!)) || UNCLEAR_AFTER.test(words[after] ?? '')) clear = false;
  });
  const tidy = (list: string[]) => list.join(' ').replace(/(?: ?,)+/g, ',').replace(/^[, ]+|[, ]+$/g, '');
  const text = (w: string) => (w.startsWith('\0F') ? (clear ? '' : often[Number(w.slice(2))]!) : isMark(w) ? '' : w);
  const plain = (list: string[]) => tidy(list.map(text).filter(Boolean));
  if (clear) draft.frequency = tidy(often.join(' , ').split(' '));

  // The remedy is every word before the potency, or before the first part that was read.
  const mark = words.findIndex(isMark);
  const end = [p, mark].filter((i) => i > 0).reduce((a, b) => Math.min(a, b), words.length);
  draft.remedy = plain(words.slice(0, end));
  if (p > 0) draft.potency = words[p]!.replace('\x01', ' ');
  draft.instructions = plain(words.slice(end).filter((_, i) => i + end !== p));
  return draft;
}

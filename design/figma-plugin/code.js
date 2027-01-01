// Draws the Similia v2 review mocks. Local development plugin: Plugins > Development > Import plugin from manifest.
// Re-running replaces only what it drew before. All people shown are made up.
// Rubrics and remedy names are copied from books.db (Kent 1897). That data carries no grades.

const TAG = 'similia-mock';
// Same names and light values as apps/mobile/src/theme/tokens.ts and apps/desktop/src/styles/app.css.
const LIGHT = { paper: '#F8F7F4', paperAlt: '#EFECE5', surface: '#FFFFFF', ink: '#16201D', inkMuted: '#4A5854', forest: '#1E4D3B', forestSoft: '#E6EFE9', onForest: '#FFFFFF', amber: '#9E500A', amberSoft: '#F6E7D6', rule: '#D4DAD5', danger: '#A62B2B', dangerSoft: '#FCEBEB' };
const DARK = { paper: '#111614', paperAlt: '#1A211E', surface: '#1F2724', ink: '#EDF1EE', inkMuted: '#A9B7B1', forest: '#86C7A8', forestSoft: '#21382E', onForest: '#0C1A14', amber: '#F0A35C', amberSoft: '#3A2A18', rule: '#35413C', danger: '#FF9A92', dangerSoft: '#3D2222' };

let theme = 'light';
const VARS = { light: {}, dark: {} };
const FONT = {};
const C = {}; // components

const rgb = (h) => ({ r: parseInt(h.slice(1, 3), 16) / 255, g: parseInt(h.slice(3, 5), 16) / 255, b: parseInt(h.slice(5, 7), 16) / 255 });

function paint(name) {
  const base = { type: 'SOLID', color: rgb((theme === 'dark' ? DARK : LIGHT)[name]) };
  return figma.variables.setBoundVariableForPaint(base, 'color', VARS[theme][name]);
}

async function setupVariables() {
  const all = await figma.variables.getLocalVariableCollectionsAsync();
  let col = all.find((c) => c.name === 'Similia') || figma.variables.createVariableCollection('Similia');
  const mode = col.modes[0].modeId;
  const existing = await figma.variables.getLocalVariablesAsync('COLOR');
  // Two sets instead of two modes: the Starter plan allows one mode.
  for (const [set, values] of [['light', LIGHT], ['dark', DARK]]) {
    for (const key of Object.keys(values)) {
      const name = `${set}/${key}`;
      const v = existing.find((x) => x.name === name && x.variableCollectionId === col.id) || figma.variables.createVariable(name, col, 'COLOR');
      v.setValueForMode(mode, rgb(values[key]));
      VARS[set][key] = v;
    }
  }
}

async function setupFonts() {
  const list = await figma.listAvailableFontsAsync();
  const find = (families, weight) => {
    for (const family of families) {
      const hit = list.find((f) => f.fontName.family === family && f.fontName.style.replace(/\s/g, '').toLowerCase() === weight);
      if (hit) return hit.fontName;
    }
    return null;
  };
  const ui = ['Instrument Sans', 'Inter'];
  FONT.regular = find(ui, 'regular');
  FONT.medium = find(ui, 'medium');
  FONT.bold = find(ui, 'bold') || find(ui, 'semibold');
  FONT.mono = find(['IBM Plex Mono', 'Roboto Mono'], 'regular');
  FONT.hi = find(['Noto Sans Devanagari'], 'regular');
  FONT.hiBold = find(['Noto Sans Devanagari'], 'bold');
  const missing = Object.keys(FONT).filter((k) => !FONT[k]);
  if (missing.length) throw new Error('Missing fonts for: ' + missing.join(', '));
  await Promise.all(Object.values(FONT).map((f) => figma.loadFontAsync(f)));
}

// ---- primitives ----

function box(parent, o = {}) {
  const f = o.component ? figma.createComponent() : figma.createFrame();
  f.name = o.name || 'box';
  f.layoutMode = o.row ? 'HORIZONTAL' : 'VERTICAL';
  f.itemSpacing = o.gap || 0;
  const p = o.pad === undefined ? 0 : o.pad;
  const [t, r, b, l] = Array.isArray(p) ? [p[0], p[1], p.length > 2 ? p[2] : p[0], p.length > 3 ? p[3] : p[1]] : [p, p, p, p];
  f.paddingTop = t; f.paddingRight = r; f.paddingBottom = b; f.paddingLeft = l;
  f.fills = o.fill ? [paint(o.fill)] : [];
  if (o.stroke) { f.strokes = [paint(o.stroke)]; f.strokeWeight = o.strokeWeight || 1; }
  if (o.radius !== undefined) f.cornerRadius = o.radius;
  f.clipsContent = false;
  if (parent) parent.appendChild(f);
  f.primaryAxisSizingMode = 'AUTO';
  f.counterAxisSizingMode = 'AUTO';
  if (o.w !== undefined || o.h !== undefined) {
    f.resize(o.w || Math.max(f.width, 1), o.h || Math.max(f.height, 1));
    if (o.w !== undefined) f.layoutSizingHorizontal = 'FIXED';
    else f.layoutSizingHorizontal = 'HUG';
    if (o.h !== undefined) f.layoutSizingVertical = 'FIXED';
    else f.layoutSizingVertical = 'HUG';
  }
  if (o.align) f.counterAxisAlignItems = o.align;
  if (o.justify) f.primaryAxisAlignItems = o.justify;
  const inAuto = parent && parent.type !== 'PAGE' && parent.layoutMode !== 'NONE';
  if (inAuto && o.fillW) f.layoutSizingHorizontal = 'FILL';
  if (inAuto && o.fillH) f.layoutSizingVertical = 'FILL';
  return f;
}

function text(parent, str, o = {}) {
  const t = figma.createText();
  const hindi = /[\u0900-\u097F]/.test(str);
  const weight = o.weight || 'regular';
  t.fontName = o.mono ? FONT.mono : hindi ? (weight === 'bold' ? FONT.hiBold : FONT.hi) : FONT[weight];
  t.characters = str;
  t.fontSize = o.size || 14;
  t.fills = [paint(o.color || 'ink')];
  if (o.name) t.name = o.name;
  parent.appendChild(t);
  if (o.fillW) { t.textAutoResize = 'HEIGHT'; t.layoutSizingHorizontal = 'FILL'; }
  return t;
}

// ---- components (built once per theme) ----

function buildComponents(page) {
  const lib = box(page, { name: `Components (${theme})`, gap: 24, pad: 32, fill: 'paper', radius: 16 });
  lib.setPluginData(TAG, '1');
  text(lib, `Components · ${theme}`, { size: 20, weight: 'bold' });
  const row = (label) => { const s = box(lib, { gap: 8 }); text(s, label, { size: 12, color: 'inkMuted' }); return box(s, { row: true, gap: 12, align: 'CENTER' }); };
  const c = {};
  const buttons = row('Buttons · 48 high · press: scale 0.97 over 100 ms, ripple from the finger');
  for (const [kind, fill, color, stroke] of [['primary', 'forest', 'onForest'], ['secondary', 'surface', 'ink', 'rule'], ['danger', 'dangerSoft', 'danger'], ['disabled', 'paperAlt', 'inkMuted']]) {
    c[kind] = box(buttons, { component: true, name: `Button/${kind}`, row: true, pad: [0, 20], h: 48, fill, stroke, radius: 10, align: 'CENTER', justify: 'CENTER' });
    text(c[kind], 'Save', { size: 15, weight: 'medium', color, name: 'label' });
  }
  const chips = row('Chips · selected fill fades in over 150 ms');
  for (const on of [false, true]) {
    const chip = box(chips, { component: true, name: `Chip/${on ? 'on' : 'off'}`, row: true, pad: [0, 16], h: 40, fill: on ? 'forest' : 'surface', stroke: on ? 'forest' : 'rule', radius: 20, align: 'CENTER' });
    text(chip, 'Chip', { size: 14, weight: 'medium', color: on ? 'onForest' : 'inkMuted', name: 'label' });
    c[on ? 'chipOn' : 'chipOff'] = chip;
  }
  const pills = row('Status · colour cross-fades 150 ms; word always shown, never colour alone');
  for (const [k, fill, color] of [['neutral', 'paperAlt', 'inkMuted'], ['go', 'forestSoft', 'forest'], ['wait', 'amberSoft', 'amber'], ['stop', 'dangerSoft', 'danger']]) {
    c['pill_' + k] = box(pills, { component: true, name: `Status/${k}`, row: true, pad: [4, 10], fill, radius: 6 });
    text(c['pill_' + k], 'Status', { size: 12, weight: 'medium', color, name: 'label' });
  }
  return { lib, c };
}

const label = (inst, str) => {
  const t = inst.findOne((n) => n.name === 'label');
  const hindi = /[\u0900-\u097F]/.test(str);
  if (hindi) t.fontName = FONT.hi;
  t.characters = str;
  return inst;
};

function button(parent, str, kind = 'primary', fillW = false) {
  const i = C[theme][kind].createInstance();
  parent.appendChild(i);
  label(i, str);
  if (fillW) i.layoutSizingHorizontal = 'FILL';
  return i;
}
function chip(parent, str, on = false) { const i = C[theme][on ? 'chipOn' : 'chipOff'].createInstance(); parent.appendChild(i); return label(i, str); }
function chips(parent, items, selected) { const r = box(parent, { row: true, gap: 8, fillW: true }); r.layoutWrap = 'WRAP'; r.counterAxisSpacing = 8; items.forEach((s, n) => chip(r, s, n === selected)); return r; }
function pill(parent, str, kind = 'neutral') { const i = C[theme]['pill_' + kind].createInstance(); parent.appendChild(i); return label(i, str); }

function field(parent, name, value, o = {}) {
  const f = box(parent, { name: `Field/${name}`, gap: 4, fillW: !o.w, w: o.w });
  text(f, name, { size: 12, weight: 'medium', color: 'inkMuted' });
  const input = box(f, { row: true, pad: [13, 12], fill: 'surface', stroke: o.error ? 'danger' : 'rule', strokeWeight: o.error ? 2 : 1, radius: 10, fillW: true });
  text(input, value || ' ', { size: 15, color: o.hint ? 'inkMuted' : 'ink', fillW: true });
  if (o.error) text(f, o.error, { size: 12, color: 'danger', fillW: true });
  return f;
}

function card(parent, o = {}) { return box(parent, Object.assign({ gap: 8, pad: 14, fill: 'surface', stroke: 'rule', radius: 10, fillW: true }, o)); }

function listRow(parent, title, sub, right, kind) {
  const r = card(parent, { row: true, align: 'CENTER', gap: 12 });
  const left = box(r, { gap: 2, fillW: true });
  text(left, title, { size: 16, weight: 'medium', fillW: true });
  if (sub) text(left, sub, { size: 13, color: 'inkMuted', fillW: true });
  if (right) pill(r, right, kind);
  return r;
}

function section(parent, title) { return text(parent, title, { size: 13, weight: 'bold', color: 'forest' }); }

// The signature element: a prescription line drawn like a dispensary vial label, amber cap on the left.
function vial(parent, remedy, potency, line) {
  const v = box(parent, { name: 'Vial label', row: true, fill: 'surface', stroke: 'rule', radius: 10, fillW: true });
  v.clipsContent = true;
  box(v, { name: 'amber cap', w: 10, fill: 'amber', fillH: true });
  const body = box(v, { gap: 4, pad: 12, fillW: true });
  text(body, remedy, { size: 17, weight: 'bold', fillW: true });
  text(body, line, { size: 13, color: 'inkMuted', fillW: true });
  const p = box(v, { pad: 12, align: 'CENTER' });
  const globule = box(p, { w: 52, h: 52, fill: 'amberSoft', radius: 26, align: 'CENTER', justify: 'CENTER' });
  text(globule, potency, { size: 14, weight: 'bold', color: 'amber' });
  return v;
}

const TABS = ['Today', 'Patients', 'Books', 'Clinic'];

function phone(page, name, o = {}) {
  const s = box(page, { name, w: 412, h: 915, fill: 'paper', radius: 24 });
  s.setPluginData(TAG, '1');
  s.clipsContent = true;
  const status = box(s, { row: true, pad: [8, 20], fillW: true, justify: 'SPACE_BETWEEN' });
  text(status, '10:40', { size: 12, weight: 'medium' });
  text(status, 'Offline · stored on this phone', { size: 11, color: 'inkMuted' });
  if (o.title) {
    const head = box(s, { row: true, pad: [10, 20], gap: 12, fillW: true, justify: 'SPACE_BETWEEN', align: 'CENTER' });
    const h = box(head, { gap: 2, fillW: true });
    text(h, o.title, { size: 24, weight: 'bold', fillW: true });
    if (o.sub) text(h, o.sub, { size: 13, color: 'inkMuted', fillW: true });
    if (o.action) button(head, o.action, 'secondary');
  }
  const body = box(s, { name: 'body', gap: 12, pad: [8, 20], fillW: true, fillH: true });
  body.clipsContent = true;
  if (o.tab !== undefined) {
    const bar = box(s, { name: 'Tab bar', row: true, fill: 'surface', stroke: 'rule', fillW: true, h: 68, pad: [8, 8] });
    (o.tabs || TABS).forEach((n, i) => {
      const t = box(bar, { gap: 4, fillW: true, fillH: true, align: 'CENTER', justify: 'CENTER', fill: i === o.tab ? 'forestSoft' : null, radius: 16 });
      text(t, n, { size: 13, weight: i === o.tab ? 'bold' : 'medium', color: i === o.tab ? 'forest' : 'inkMuted' });
    });
  }
  return { s, body };
}

function note(parent, str) {
  const n = box(parent, { pad: 10, fill: 'amberSoft', radius: 8, fillW: true });
  text(n, str, { size: 12, color: 'amber', fillW: true });
  return n;
}

// ---- phone screens ----

// One thing the patient said, in their words. A visit is a list of these, not a set of boxes.
function line(parent, words, o = {}) {
  const r = box(parent, { name: 'Case line', row: true, gap: 10, pad: [12, 4], fillW: true });
  box(r, { w: 8, h: 8, radius: 4, fill: o.marked ? 'amber' : 'rule' });
  const t = box(r, { gap: 4, fillW: true });
  text(t, words, { size: 16, fillW: true });
  if (o.meta) text(t, o.meta, { size: 12, color: 'inkMuted', fillW: true });
  return t;
}

// The bottom of every visit: one place to write, one big target to tap without looking.
function composer(body, placeholder) {
  box(body, { name: 'spacer', w: 8, h: 8, fillH: true });
  const input = box(body, { pad: [14, 14], fill: 'surface', stroke: 'forest', strokeWeight: 2, radius: 14, fillW: true });
  text(input, placeholder, { size: 15, color: 'inkMuted', fillW: true });
  const mark = box(body, { pad: [0, 16], h: 72, fill: 'amberSoft', stroke: 'amber', radius: 14, fillW: true, align: 'CENTER', justify: 'CENTER' });
  text(mark, 'Mark this moment', { size: 18, weight: 'bold', color: 'amber' });
}

const PHONE = [
  ['01 Unlock', (p) => {
    const { body } = phone(p, '01 Unlock', {});
    body.counterAxisAlignItems = 'CENTER'; body.itemSpacing = 20;
    text(body, 'Sample Homoeo Clinic', { size: 22, weight: 'bold' });
    text(body, 'Who is using the phone?', { size: 14, color: 'inkMuted' });
    chips(body, ['Dr. Sample', 'Front desk'], 0).primaryAxisAlignItems = 'CENTER';
    const dots = box(body, { row: true, gap: 16 });
    [1, 1, 0, 0].forEach((f) => box(dots, { w: 14, h: 14, radius: 7, fill: f ? 'forest' : 'rule' }));
    for (const keys of [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['Use finger', '0', 'Delete']]) {
      const r = box(body, { row: true, gap: 16 });
      keys.forEach((k) => { const b = box(r, { w: 84, h: 64, fill: 'surface', stroke: 'rule', radius: 32, align: 'CENTER', justify: 'CENTER' }); text(b, k, { size: k.length > 1 ? 12 : 22, weight: 'medium' }); });
    }
    note(body, 'Motion: each digit fills a dot (scale 0 to 1, 120 ms). Wrong PIN: row shakes 4 px twice; with reduced motion it only turns red with a message.');
  }],
  ['02 Today', (p) => {
    const { body } = phone(p, '02 Today', { title: 'Today', sub: 'Wed 30 Dec · 4 booked', action: 'Book', tab: 0 });
    chips(body, ['All 4', 'Waiting 2', 'Done 1'], 0);
    for (const [time, who, why, st, kind, act] of [['10:00', 'Meera Sample', 'Follow-up · sleep', 'Completed', 'neutral'], ['10:30', 'Ravi Example', 'First visit · skin', 'In consultation', 'go', 'Finish'], ['11:00', 'Asha Placeholder', 'Follow-up · headache', 'Arrived', 'wait', 'Start'], ['11:40', 'Kiran Testcase', 'Follow-up', 'Booked', 'neutral', 'Mark arrived']]) {
      const c = card(body, { row: true, gap: 14, align: 'CENTER' });
      text(c, time, { size: 15, mono: true, color: 'inkMuted' });
      const mid = box(c, { gap: 4, fillW: true });
      text(mid, who, { size: 16, weight: 'medium', fillW: true });
      text(mid, why, { size: 13, color: 'inkMuted', fillW: true });
      pill(mid, st, kind);
      if (act) button(c, act, act === 'Mark arrived' ? 'secondary' : 'primary');
    }
    section(body, 'Overdue follow-up (1)');
    listRow(body, 'Nisha Demo', 'Was due 24 Dec', 'Call', 'wait');
    note(body, 'Motion: a status change slides the row to its new place (200 ms) and offers Undo for 5 s.');
  }],
  ['03 Patients', (p) => {
    const { body } = phone(p, '03 Patients', { title: 'Patients', sub: '128 on this phone', action: 'Add', tab: 1 });
    field(body, 'Search', 'Name, phone or number', { hint: true });
    for (const [n, s, due] of [['Asha Placeholder', 'SIM-A-0042 · F · 34 · seen 2 Dec'], ['Kiran Testcase', 'SIM-A-0107 · M · 8 · seen 18 Nov'], ['Meera Sample', 'SIM-A-0003 · F · 52 · seen today', '₹300 due'], ['Nisha Demo', 'SIM-A-0090 · F · 27 · seen 10 Dec'], ['Ravi Example', 'SIM-A-0128 · M · 41 · new']]) listRow(body, n, s, due, 'wait');
  }],
  ['04 Add patient', (p) => {
    const { body } = phone(p, '04 Add patient', { title: 'New patient', sub: 'One line is enough to start', action: 'Close' });
    field(body, 'Name, age, sex', 'Ravi Example 41 m');
    section(body, 'Check before saving');
    const c = card(body);
    text(c, 'Ravi Example', { size: 22, weight: 'bold', fillW: true });
    text(c, '41 years · male', { size: 16, fillW: true });
    button(body, 'Add this patient', 'primary', true);
    text(body, 'Phone, address and the rest can be added later, from the chart.', { size: 13, color: 'inkMuted', fillW: true });
    note(body, 'A part that was not understood stays blank and is asked for. Nothing is guessed.');
  }],
  ['05 Patient chart', (p) => {
    const { body } = phone(p, '05 Patient chart', { title: 'Meera Sample', sub: 'SIM-A-0003 · F · 52 · B+', action: 'Edit', tab: 1 });
    const acts = box(body, { row: true, gap: 8, fillW: true });
    button(acts, 'New visit', 'primary', true); button(acts, 'Record', 'secondary', true); button(acts, 'Book', 'secondary', true);
    const al = card(body, { fill: 'dangerSoft', stroke: 'danger' });
    text(al, 'Allergy: penicillin (typed by Dr. Sample)', { size: 13, weight: 'medium', color: 'danger', fillW: true });
    listRow(body, 'Balance', 'Last paid 2 Dec by cash', '₹300 due', 'wait');
    section(body, 'History');
    listRow(body, 'Medical and family history', 'Thyroid since 2019 · mother: diabetes');
    section(body, 'Visits');
    for (const [d, c, rx] of [['2 Dec 2026 · follow-up', 'Sleep better, still wakes at 3', 'Next follow-up 30 Dec'], ['4 Nov 2026 · follow-up', 'Headache less often', '1 remedy'], ['7 Oct 2026 · first case', 'Headache, poor sleep', '1 remedy · 2 recordings']]) {
      const c1 = card(body);
      text(c1, d, { size: 12, mono: true, color: 'inkMuted' });
      text(c1, c, { size: 15, fillW: true });
      text(c1, rx, { size: 13, color: 'forest', weight: 'medium' });
    }
  }],
  ['06 Visit, listening', (p) => {
    const { body } = phone(p, '06 Visit, listening', { title: 'Meera Sample', sub: 'First visit · recording 04:12', action: 'Stop' });
    body.itemSpacing = 0;
    line(body, '“neend teen baje khul jaati hai”', { meta: '0:40 · tap to add detail' });
    line(body, 'head heavy, morning', { meta: '1:55' });
    line(body, 'Marked moment', { meta: '3:02 · tap to replay', marked: true });
    line(body, 'sips water often', { meta: '3:50' });
    composer(body, 'Next thing she says…');
    note(body, 'Motion: a new line rises into place (180 ms). The Mark button presses in and buzzes once, so no look is needed.');
  }],
  ['07 One line, more detail', (p) => {
    const { body } = phone(p, '07 One line, more detail', { title: 'head heavy, morning', sub: 'Meera Sample · written 1:55', action: 'Done' });
    text(body, 'Reminders for you, not questions to read out', { size: 12, color: 'inkMuted', fillW: true });
    chips(body, ['Since when', 'Where', 'Feels like', 'Better', 'Worse'], 3);
    field(body, 'Better', 'open air');
    text(body, 'File under, if you want', { size: 12, color: 'inkMuted', fillW: true });
    chips(body, ['Mind', 'Sleep', 'Thirst', 'Stool', 'Thermal', 'BP', 'More'], -1);
    note(body, 'Generals and examination exist only once something is written under them.');
  }],
  ['07b Before you close', (p) => {
    const { body } = phone(p, '07b Before you close', { title: 'Before you close', sub: 'Meera Sample · 4 lines', action: 'Back' });
    const c = card(body);
    text(c, 'Not noted yet', { size: 13, weight: 'bold' });
    text(c, 'Appetite · stool · urine · thermal · past treatment', { size: 14, color: 'inkMuted', fillW: true });
    section(body, 'See again');
    chips(body, ['1 week', '2 weeks', '1 month', 'Pick date'], -1);
    section(body, 'Fee');
    chips(body, ['₹300', '₹500', 'Other', 'No charge'], -1);
    button(body, 'Prescribe', 'primary', true);
    button(body, 'Close without a prescription', 'secondary', true);
  }],
  ['08 Consent', (p) => {
    const { body } = phone(p, '08 Consent', { title: 'Record this visit?', sub: 'Meera Sample', action: 'Close' });
    text(body, 'The audio stays encrypted on this phone and in your backup. The patient can withdraw at any time, which deletes it.', { size: 15, fillW: true });
    button(body, 'Patient said yes', 'primary', true);
    button(body, 'Guardian said yes', 'secondary', true);
    button(body, 'Do not record', 'secondary', true);
    note(body, 'Without recording the visit works the same, minus Mark and replay.');
  }],
  ['09 Follow-up', (p) => {
    const { body } = phone(p, '09 Follow-up', { title: 'Meera Sample', sub: 'Follow-up · last seen 2 Dec', action: 'Done' });
    for (const [words, sel] of [['wakes at three', 0], ['head heavy, morning', -1], ['sips water often', 1]]) {
      const c = card(body);
      text(c, words, { size: 16, fillW: true });
      chips(c, ['Better', 'Same', 'Worse', 'Gone'], sel);
    }
    composer(body, 'Something new…');
    note(body, 'Nothing counts for today until it is tapped. “head heavy” shows as not asked.');
  }],
  ['10 Replay a mark', (p) => {
    const { body } = phone(p, '10 Replay a mark', { title: 'Marked at 3:02', sub: 'Meera Sample · 30 Dec', action: 'Done' });
    const player = card(body, { row: true, gap: 12, align: 'CENTER' });
    button(player, 'Play', 'primary');
    const track = box(player, { h: 6, radius: 3, fill: 'rule', fillW: true, row: true });
    box(track, { w: 90, h: 6, radius: 3, fill: 'amber' });
    text(player, '2:52', { size: 12, mono: true });
    field(body, 'Write what she said', '');
    const guess = card(body, { fill: 'paperAlt' });
    text(guess, 'Phone’s guess, often wrong, not in the case', { size: 12, color: 'inkMuted', fillW: true });
    text(guess, 'रात को तीन बजे नींद खुल जाती है', { size: 15, fillW: true });
    button(guess, 'Copy to edit', 'secondary');
    note(body, 'Playback starts 10 seconds before the mark, and only when tapped.');
  }],
  ['11 Prescription', (p) => {
    const { body } = phone(p, '11 Prescription', { title: 'Prescription', sub: 'For Meera Sample · SIM-A-0003', action: 'Close' });
    field(body, 'Write it as you would say it', 'Lyc 200 4 globules night 7 days');
    text(body, 'Check the label', { size: 13, weight: 'bold', color: 'forest' });
    vial(body, 'Lycopodium clavatum', '200', '4 globules · once at night · 7 days');
    button(body, 'Add this remedy', 'primary', true);
    section(body, 'If a part is missing');
    field(body, 'Write it as you would say it', 'Lyc 200', { error: 'Still needed: dose and how often.' });
    note(body, 'The label shows only what was typed or picked. A short name is offered as a full remedy name for you to confirm.');
  }],
  ['12 Books', (p) => {
    const { body } = phone(p, '12 Books', { title: 'Books', sub: 'Boericke · Kent · Nash · Organon', tab: 2 });
    field(body, 'Symptom', 'dictatorial');
    chips(body, ['Exact words', 'By meaning'], 0);
    const c = card(body);
    text(c, 'Mind; DICTATORIAL', { size: 16, weight: 'bold', fillW: true });
    text(c, 'Kent, Repertory (1897) · 8 remedies', { size: 12, color: 'amber' });
    text(c, 'Camphora, Causticum, Chamomilla, Conium maculatum, Ferrum metallicum, Lachesis mutus, Lycopodium clavatum, Mercurius solubilis', { size: 13, color: 'inkMuted', fillW: true });
    button(c, 'Add rubric to grid', 'secondary');
    note(body, 'Grades: the current book data has none, so none are shown.');
  }],
  ['13 Rubric grid', (p) => {
    const { body } = phone(p, '13 Rubric grid', { title: 'Grid', sub: '3 rubrics · for Meera Sample', tab: 2 });
    for (const r of ['A  Mind; HOPEFUL', 'B  Mind; COURAGEOUS', 'C  Mind; DICTATORIAL']) { const c = card(body, { row: true, align: 'CENTER', gap: 10 }); text(c, r, { size: 14, fillW: true }); pill(c, 'In', 'go'); }
    const head = box(body, { row: true, gap: 6, fillW: true, pad: [0, 4] });
    text(head, 'Remedy', { size: 12, weight: 'bold', fillW: true });
    ['A', 'B', 'C', '#'].forEach((h) => text(head, h, { size: 12, weight: 'bold' }).resize(34, 16));
    for (const [r, m] of [['Aconitum napellus', [1, 1, 0]], ['Agaricus muscarius', [0, 1, 0]], ['Alumina', [0, 1, 0]], ['Camphora', [0, 0, 1]], ['Causticum', [0, 0, 1]], ['Senega', [1, 0, 0]]]) {
      const row = card(body, { row: true, gap: 6, pad: [10, 4], align: 'CENTER' });
      text(row, r, { size: 13, fillW: true });
      m.forEach((v) => { const cell = box(row, { w: 34, h: 20, align: 'CENTER', justify: 'CENTER' }); box(cell, { w: 12, h: 12, radius: 6, fill: v ? 'forest' : 'paperAlt' }); });
      text(row, String(m.reduce((a, b) => a + b, 0)), { size: 13, mono: true }).resize(34, 18);
    }
    note(body, 'Coverage only: which picked rubrics list the remedy. Order is by coverage, not a recommendation.');
  }],
  ['14 Fees', (p) => {
    const { body } = phone(p, '14 Fees', { title: 'Fees', sub: 'Meera Sample', action: 'Close' });
    const bal = card(body, { fill: 'amberSoft', stroke: 'amber' });
    text(bal, 'Pending', { size: 12, color: 'amber' }); text(bal, '₹300', { size: 34, weight: 'bold', color: 'amber' });
    chips(body, ['Payment', 'Charge', 'Refund', 'Waiver'], 0);
    field(body, 'Amount ₹ *', '300');
    text(body, 'Paid by *', { size: 12, weight: 'medium', color: 'inkMuted' });
    chips(body, ['Cash', 'UPI', 'Card', 'Other'], -1);
    button(body, 'Add payment', 'primary', true);
    section(body, 'Entries (never edited, only reversed)');
    listRow(body, 'Charge ₹300', '30 Dec · consultation');
    listRow(body, 'Payment ₹500', '2 Dec · cash');
    listRow(body, 'Charge ₹500', '2 Dec · consultation');
  }],
  ['15 Clinic', (p) => {
    const { body } = phone(p, '15 Clinic', { title: 'Clinic', sub: 'Dr. Sample · admin doctor', tab: 3 });
    const b = card(body, { fill: 'amberSoft', stroke: 'amber' });
    text(b, 'Last backup 9 days ago', { size: 16, weight: 'bold', color: 'amber' });
    text(b, 'Back up so a lost phone does not lose your records.', { size: 13, fillW: true });
    button(b, 'Back up now', 'primary');
    listRow(body, 'Clinic details', 'Name, address, registration number (printed on PDFs)');
    listRow(body, 'Staff', '2 accounts');
    listRow(body, 'Desktop', 'Paired · synced 09:58', 'Connected', 'go');
    listRow(body, 'Voice model', 'Installed · works offline');
    listRow(body, 'Restore from a backup', 'Replaces what is on this phone');
    listRow(body, 'Language and theme', 'English · follows the phone');
    button(body, 'Lock', 'secondary', true);
  }],
];

const VARIANTS = [
  ['V1 Today, dark', (p) => { theme = 'dark'; PHONE[1][1](p); p.children[p.children.length - 1].name = 'V1 Today, dark'; theme = 'light'; }],
  ['V2 Today, Hindi', (p) => {
    const { body } = phone(p, 'V2 Today, Hindi', { title: 'आज', sub: '30 दिसंबर · 2 अपॉइंटमेंट', action: 'बुक करें', tab: 0, tabs: ['आज', 'मरीज़', 'किताबें', 'क्लिनिक'] });
    chips(body, ['सभी', 'प्रतीक्षा में', 'पूरे'], 0);
    listRow(body, 'Meera Sample', '10:00 · नींद', 'पूरा', 'neutral');
    listRow(body, 'Asha Placeholder', '11:00 · सिरदर्द', 'पहुँचे', 'wait');
  }],
  ['V3 Chart, front desk', (p) => {
    const { body } = phone(p, 'V3 Chart, front desk', { title: 'Meera Sample', sub: 'SIM-A-0003 · F · 52', tab: 1, tabs: ['Today', 'Patients', 'Clinic'] });
    listRow(body, 'Phone', '98765 00000');
    listRow(body, 'Balance', 'Last paid 2 Dec', '₹300 due', 'wait');
    button(body, 'Book appointment', 'primary', true);
    button(body, 'Take payment', 'secondary', true);
    note(body, 'Front desk sees no history, visits, recordings or prescriptions. They are not loaded at all, not just hidden.');
  }],
  ['V4 Today, empty', (p) => {
    const { body } = phone(p, 'V4 Today, empty', { title: 'Today', sub: 'Wed 30 Dec', tab: 0 });
    body.counterAxisAlignItems = 'CENTER'; body.primaryAxisAlignItems = 'CENTER';
    text(body, 'No appointments today', { size: 18, weight: 'bold' });
    text(body, 'Walk-ins can be added from Patients.', { size: 14, color: 'inkMuted' });
    button(body, 'Book appointment');
  }],
  ['V5 Backup, error', (p) => {
    const { body } = phone(p, 'V5 Backup, error', { title: 'Back up', sub: 'Encrypted before it leaves the phone', action: 'Close' });
    field(body, 'Passphrase (10 or more)', '••••••••••••');
    field(body, 'Type it again', '•••••••••••', { error: 'The two passphrases are different.' });
    note(body, 'If you forget the passphrase, the backup cannot be opened by anyone.');
    button(body, 'Make backup', 'primary', true);
  }],
];

// ---- desktop ----

const NAV = ['Today', 'Patients', 'Books  ⌘K', 'Sync and phones', 'Backup'];

function desktop(page, name, active) {
  const s = box(page, { name, row: true, w: 1280, h: 800, fill: 'paper', radius: 12 });
  s.setPluginData(TAG, '1');
  s.clipsContent = true;
  const side = box(s, { name: 'Sidebar', gap: 4, pad: 16, w: 220, fill: 'surface', stroke: 'rule', fillH: true });
  text(side, 'Similia', { size: 20, weight: 'bold', color: 'forest' });
  text(side, 'Sample Homoeo Clinic', { size: 12, color: 'inkMuted' });
  box(side, { h: 16, fillW: true });
  NAV.forEach((n, i) => { const r = box(side, { pad: [10, 12], radius: 8, fillW: true, fill: i === active ? 'forest' : null }); text(r, n, { size: 14, weight: 'medium', color: i === active ? 'onForest' : 'inkMuted' }); });
  return box(s, { name: 'main', row: true, gap: 20, pad: 24, fillW: true, fillH: true });
}
const column = (parent, title, o = {}) => { const c = box(parent, Object.assign({ gap: 12, fillH: true }, o.w ? { w: o.w } : { fillW: true })); c.clipsContent = true; if (title) text(c, title, { size: 18, weight: 'bold' }); return c; };

const DESKTOP = [
  ['D1 Workspace', (p) => {
    const main = desktop(p, 'D1 Workspace', 0);
    const q = column(main, 'Today', { w: 240 });
    listRow(q, 'Ravi Example', '10:30', 'In', 'go');
    listRow(q, 'Asha Placeholder', '11:00', 'Arrived', 'wait');
    listRow(q, 'Kiran Testcase', '11:40', 'Booked');
    const v = column(main, 'Ravi Example · first visit');
    v.itemSpacing = 0;
    line(v, 'itching on both forearms', { meta: 'skin' });
    line(v, 'worse at night, in bed', { meta: 'worse' });
    line(v, 'chilly, covers up', { meta: 'thermal' });
    box(v, { name: 'spacer', w: 8, h: 8, fillH: true });
    field(v, 'Next line · Enter adds it · Tab files it', '');
    const r = column(main, 'Prescription', { w: 320 });
    field(r, 'Write it as you would say it', '', {});
    text(r, 'The label appears here to check.', { size: 13, color: 'inkMuted', fillW: true });
    button(r, 'Save visit and print', 'primary', true);
  }],
  ['D2 Pair a phone', (p) => {
    const main = desktop(p, 'D2 Pair a phone', 3);
    const a = column(main, 'Pair a phone', { w: 360 });
    const qr = box(a, { w: 280, h: 280, fill: 'surface', stroke: 'rule', radius: 10, align: 'CENTER', justify: 'CENTER' });
    text(qr, 'QR code appears here', { size: 13, color: 'inkMuted' });
    text(a, 'On the phone: Clinic → Desktop → Scan QR. The code works for 2 minutes.', { size: 13, fillW: true });
    const b = column(main, 'Paired phones');
    for (const [n, s] of [['Dr. Sample’s phone', 'Admin doctor · synced 2 minutes ago'], ['Front desk phone', 'Receptionist · synced yesterday']]) { const c = listRow(b, n, s); button(c, 'Remove', 'danger'); }
    note(b, 'A removed phone gets nothing more. The computer decides each phone’s role.');
  }],
  ['D3 Two different edits', (p) => {
    const main = desktop(p, 'D3 Two different edits', 3);
    const c = column(main, 'Two edits to the same note · Meera Sample, 2 Dec');
    text(c, 'Both are kept. Pick the one to show, or write a combined note.', { size: 14, color: 'inkMuted' });
    const two = box(c, { row: true, gap: 16, fillW: true });
    for (const [who, what] of [['Phone · Dr. Sample · 14:02', 'Sleep better, still wakes at 3.'], ['Computer · Dr. Sample · 14:05', 'Sleep better. Wakes at 3, thirsty.']]) { const k = card(two); text(k, who, { size: 12, mono: true, color: 'inkMuted' }); text(k, what, { size: 16, fillW: true }); button(k, 'Show this one', 'secondary'); }
    field(c, 'Combined note', '');
  }],
  ['D4 Backup', (p) => {
    const main = desktop(p, 'D4 Backup', 4);
    const c = column(main, 'Backup', { w: 520 });
    text(c, 'Last backup: never. The file is encrypted with your passphrase.', { size: 14, color: 'inkMuted', fillW: true });
    field(c, 'Passphrase (10 or more)', ''); field(c, 'Type it again', '');
    button(c, 'Choose where to save', 'primary');
    section(c, 'Restore');
    button(c, 'Restore from a backup file', 'secondary');
  }],
];

// ---- run ----

const createdPage = async (name, index) => {
  let page = figma.root.children.find((p) => p.name === name);
  if (!page) {
    // Reuse the empty first page so the file stays within the Starter plan's three pages.
    const first = figma.root.children[0];
    if (index === 0) { await first.loadAsync(); if (!first.children.length) { first.name = name; return first; } }
    page = figma.createPage(); page.name = name;
  }
  await page.loadAsync();
  for (const n of page.children.slice()) if (n.getPluginData(TAG)) n.remove();
  return page;
};

async function main() {
  await setupFonts();
  await setupVariables();
  const failures = [];
  const lib = await createdPage('Components', 0);
  const phonePage = await createdPage('Phone', 1);
  const deskPage = await createdPage('Desktop', 2);

  await figma.setCurrentPageAsync(lib);
  for (const t of ['light', 'dark']) {
    theme = t;
    const built = buildComponents(lib);
    built.lib.x = t === 'light' ? 0 : 900;
    C[t] = built.c;
  }
  theme = 'light';

  // A screen whose content runs past the fold is drawn tall, as it would scroll.
  const grow = (screen) => {
    const body = screen.children.find((c) => c.name === 'body');
    if (!body) return;
    const need = body.children.reduce((sum, c) => sum + c.height, 0) + body.itemSpacing * Math.max(body.children.length - 1, 0) + body.paddingTop + body.paddingBottom;
    if (need > body.height) screen.resize(screen.width, screen.height + need - body.height);
  };
  const draw = async (page, list, perRow, w, h) => {
    await figma.setCurrentPageAsync(page);
    let i = 0;
    for (const [name, fn] of list) {
      const before = page.children.length;
      theme = 'light';
      // One broken screen must not stop the rest; it is reported at the end.
      try { fn(page); } catch (e) { failures.push(`${name}: ${e.message}`); }
      for (const n of page.children.slice(before)) {
        grow(n);
        n.x = (i % perRow) * (w + 80);
        n.y = Math.floor(i / perRow) * (h + 500); // room for tall screens
      }
      i++;
    }
  };
  await draw(phonePage, PHONE.concat(VARIANTS), 5, 412, 915);
  await draw(deskPage, DESKTOP, 2, 1280, 800);

  await figma.setCurrentPageAsync(phonePage);
  figma.viewport.scrollAndZoomIntoView(phonePage.children);
  if (failures.length) console.error(failures.join('\n'));
  return failures.length ? `Drawn, but ${failures.length} screens failed: ${failures[0]}` : `Drawn: ${PHONE.length + VARIANTS.length} phone and ${DESKTOP.length} desktop screens.`;
}

main().then((m) => figma.closePlugin(m), (e) => figma.closePlugin('Similia mocks failed: ' + e.message));

// Hybrid Logical Clock: "<ms_13>:<counter_4>:<device_id_8>"
// Lexicographically sortable, tolerant of small device clock skew.

export const MAX_CLOCK_SKEW_MS = 60_000;

export interface ParsedHlc {
  ms: number;
  counter: number;
  deviceId: string;
}

export function normalizeDeviceId(deviceId: string): string {
  const clean = deviceId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  if (clean.length === 0) {
    throw new Error('deviceId must contain at least one alphanumeric character');
  }
  return clean.slice(0, 8).padEnd(8, '0');
}

export function formatHlc(ms: number, counter: number, deviceId: string): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const safeCounter = Math.max(0, Math.min(0xffff, Math.floor(counter)));
  const msPart = String(safeMs).padStart(13, '0');
  const ctrPart = safeCounter.toString(16).padStart(4, '0');
  return `${msPart}:${ctrPart}:${normalizeDeviceId(deviceId)}`;
}

export function parseHlc(hlc: string): ParsedHlc {
  const parts = hlc.split(':');
  if (parts.length !== 3) {
    throw new Error(`Invalid HLC format: ${hlc}`);
  }
  const [msStr, ctrStr, devStr] = parts as [string, string, string];
  if (!/^\d{13,}$/.test(msStr) || !/^[0-9a-f]{4}$/i.test(ctrStr) || devStr.length !== 8) {
    throw new Error(`Invalid HLC components: ${hlc}`);
  }
  return {
    ms: Number.parseInt(msStr, 10),
    counter: Number.parseInt(ctrStr, 16),
    deviceId: devStr,
  };
}

export function compareHlc(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function createHlc(deviceId: string, nowMs: number = Date.now()): string {
  return formatHlc(nowMs, 0, deviceId);
}

export function tickHlc(prevHlc: string | null, deviceId: string, nowMs: number = Date.now()): string {
  if (!prevHlc) return createHlc(deviceId, nowMs);
  const prev = parseHlc(prevHlc);
  if (nowMs > prev.ms) {
    return formatHlc(nowMs, 0, deviceId);
  }
  return formatHlc(prev.ms, prev.counter + 1, deviceId);
}

export function receiveHlc(
  localHlc: string | null,
  remoteHlc: string,
  deviceId: string,
  nowMs: number = Date.now(),
): string {
  const remote = parseHlc(remoteHlc);
  if (remote.ms - nowMs > MAX_CLOCK_SKEW_MS) {
    throw new Error(`Remote clock skew exceeds ${MAX_CLOCK_SKEW_MS}ms`);
  }
  const local = localHlc ? parseHlc(localHlc) : { ms: 0, counter: 0, deviceId };
  const maxMs = Math.max(local.ms, remote.ms, nowMs);

  let nextCounter = 0;
  if (maxMs === local.ms && maxMs === remote.ms) {
    nextCounter = Math.max(local.counter, remote.counter) + 1;
  } else if (maxMs === local.ms) {
    nextCounter = local.counter + 1;
  } else if (maxMs === remote.ms) {
    nextCounter = remote.counter + 1;
  }
  return formatHlc(maxMs, nextCounter, deviceId);
}

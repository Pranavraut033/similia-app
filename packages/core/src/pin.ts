// One PIN format for phone and computer: pbkdf2-sha256$<iterations>$<salt hex>$<hash hex>
// The computer's copy is verify_pin in crypto.rs. fixtures/pins.json holds both to it.

export const PIN_ITERATIONS = 200_000;

export interface PinCrypto {
  /** PBKDF2-HMAC-SHA256, 32 bytes, hex. */
  pbkdf2(secret: string, saltHex: string, iterations: number): Promise<string>;
  sha256(text: string): Promise<string>;
}

export async function hashPin(pin: string, saltHex: string, crypto: PinCrypto): Promise<string> {
  return `pbkdf2-sha256$${PIN_ITERATIONS}$${saltHex}$${await crypto.pbkdf2(pin, saltHex, PIN_ITERATIONS)}`;
}

/** Also reads the first builds' `sha256$<salt>$<hash>`. False for an empty hash: that person cannot sign in here. */
export async function verifyPin(pin: string, stored: string, crypto: PinCrypto): Promise<boolean> {
  const parts = stored.split('$');
  if (parts[0] === 'sha256' && parts.length === 3) return (await crypto.sha256(`${parts[1]}:${pin}`)) === parts[2];
  if (parts[0] !== 'pbkdf2-sha256' || parts.length !== 4) return false;
  const iterations = Number(parts[1]);
  // The hash can come from another device, so a huge count must not hang the lock screen.
  if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 2_000_000 || !/^([0-9a-f]{2}){16,}$/.test(parts[2]!)) return false;
  return (await crypto.pbkdf2(pin, parts[2]!, iterations)) === parts[3];
}

/** True for a hash in an old format: store a new one after the next correct PIN. */
export const pinNeedsRehash = (stored: string): boolean => !stored.startsWith(`pbkdf2-sha256$${PIN_ITERATIONS}$`);

/** Seconds to wait after this many wrong PINs in a row: none for four, then 30 s, doubling up to 15 minutes. */
export function pinDelaySeconds(failed: number): number {
  return failed < 5 ? 0 : Math.min(30 * 2 ** (failed - 5), 900);
}

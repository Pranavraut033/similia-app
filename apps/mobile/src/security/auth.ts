import * as Crypto from 'expo-crypto';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { hashPin as hash, verifyPin as verify, type PinCrypto } from '@similia/core';
import SimiliaNative from '../../modules/similia-native';
import { withSystemUi } from './system-ui';

const crypto: PinCrypto = {
  pbkdf2: (secret, saltHex, iterations) => SimiliaNative.pbkdf2Sha256(secret, saltHex, iterations),
  sha256: (text) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text),
};

export async function hashPin(pin: string): Promise<string> {
  const salt = Array.from(await Crypto.getRandomBytesAsync(16), (b) => b.toString(16).padStart(2, '0')).join('');
  return hash(pin, salt, crypto);
}

export const verifyPin = (pin: string, stored: string): Promise<boolean> => verify(pin, stored, crypto);

const BIOMETRIC_SLOT = 'similia.biometric.v1';

/** The one person whose finger or face opens this device. The phone cannot tell us whose it is, so there is only one. */
export const biometricOwner = (): Promise<string | null> => SecureStore.getItemAsync(BIOMETRIC_SLOT);

export async function canUseBiometric(): Promise<boolean> {
  return (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
}

export async function setBiometricOwner(staffId: string | null, prompt: string): Promise<boolean> {
  if (!staffId) {
    await SecureStore.deleteItemAsync(BIOMETRIC_SLOT);
    return true;
  }
  if (!(await authenticateBiometric(prompt))) return false;
  await SecureStore.setItemAsync(BIOMETRIC_SLOT, staffId);
  return true;
}

export async function authenticateBiometric(promptMessage: string): Promise<boolean> {
  // Without the fallback: everyone who knows the phone's own PIN would otherwise get in as this person.
  const res = await withSystemUi(() => LocalAuthentication.authenticateAsync({ promptMessage, disableDeviceFallback: true, biometricsSecurityLevel: 'strong' }));
  return res.success;
}

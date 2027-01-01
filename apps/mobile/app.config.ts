import type { ExpoConfig } from 'expo/config';

const config: ExpoConfig = {
  name: 'Similia',
  slug: 'similia',
  version: '0.1.0-test',
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  scheme: 'similia',
  android: {
    package: 'com.similia.clinic',
    // React Native only listens for it from Android 16 on; before that, Back would leave the app from any screen.
    predictiveBackGestureEnabled: false,
    allowBackup: false, // Never allow unencrypted OS cloud backup of clinical records
    permissions: [
      'RECORD_AUDIO',
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_MICROPHONE',
      'WAKE_LOCK',
      'CAMERA',
      'USE_BIOMETRIC',
      'POST_NOTIFICATIONS',
    ],
  },
  ios: {
    bundleIdentifier: 'com.similia.clinic',
    supportsTablet: true,
    infoPlist: {
      NSMicrophoneUsageDescription: 'Similia records patient consultations offline after consent is logged.',
      NSCameraUsageDescription: 'Similia scans a QR code from your clinic desktop to pair over local Wi-Fi.',
      NSFaceIDUsageDescription: 'Similia uses Face ID to unlock encrypted clinic records.',
      NSLocalNetworkUsageDescription: 'Similia syncs encrypted records with your clinic desktop over local Wi-Fi.',
    },
  },
  plugins: [
    [
      'expo-sqlite',
      {
        useSQLCipher: true,
      },
    ],
    'expo-secure-store',
    'expo-local-authentication',
    'expo-camera',
    'expo-notifications',
  ],
};

export default config;

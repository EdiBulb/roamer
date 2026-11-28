module.exports = {
  expo: {
    name: 'Roamer',
    slug: 'roamer',
    version: '1.0.0',
    orientation: 'portrait',
    icon: './assets/icon.png',
    userInterfaceStyle: 'light',
    newArchEnabled: true,
    splash: {
      image: './assets/splash-icon.png',
      resizeMode: 'contain',
      backgroundColor: '#0D1B2A',
    },
    ios: {
      supportsTablet: true,
    },
    android: {
      package: 'com.roamer.app',
      adaptiveIcon: {
        foregroundImage: './assets/adaptive-icon.png',
        backgroundColor: '#0D1B2A',
      },
      edgeToEdgeEnabled: true,
      predictiveBackGestureEnabled: false,
      allowBackup: true,
      // expo-media-library adds these by default. Roamer only saves the share card, so it must
      // not ask to read photos, videos or audio (Google Play also restricts these permissions).
      blockedPermissions: [
        'android.permission.READ_MEDIA_IMAGES',
        'android.permission.READ_MEDIA_VIDEO',
        'android.permission.READ_MEDIA_AUDIO',
        'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
        'android.permission.READ_EXTERNAL_STORAGE',
      ],
      permissions: [
        'android.permission.ACCESS_BACKGROUND_LOCATION',
        'android.permission.FOREGROUND_SERVICE',
        'android.permission.FOREGROUND_SERVICE_LOCATION',
        'android.permission.POST_NOTIFICATIONS',
        'android.permission.WAKE_LOCK',
      ],
    },
    web: {
      favicon: './assets/favicon.png',
    },
    plugins: [
      '@rnmapbox/maps',
      ['expo-location', {
        locationAlwaysAndWhenInUsePermission: 'Roamer needs your location to track your run, including in the background when your screen is off.',
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: true,
      }],
    ],
    extra: {
      eas: {
        projectId: 'df248812-4768-4d33-a150-1d5a7a15b2c7',
      },
    },
  },
};

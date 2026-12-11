// Native modules that have no implementation under Jest are replaced here.

// In-memory AsyncStorage whose contents survive jest.resetModules() ("restarting the app").
jest.mock('@react-native-async-storage/async-storage', () => require('./__tests__/helpers/fakeAsyncStorage'));

// An in-memory file system, so the storage code can run without a device.
jest.mock('expo-file-system', () => require('./__tests__/helpers/fakeFileSystem'));

// Icon fonts are loaded through expo-asset, which Jest cannot resolve from here (Metro can).
// Icons render as a plain element named after the icon.
jest.mock('@expo/vector-icons', () => {
  const React = require('react');
  const { Text } = require('react-native');
  const Icon = ({ name }) => React.createElement(Text, null, name);
  Icon.glyphMap = {};
  return { Ionicons: Icon };
});

// Error reporting: tests look at what would have been reported.
jest.mock('@sentry/react-native', () => ({
  init: jest.fn(),
  addBreadcrumb: jest.fn(),
  captureMessage: jest.fn(),
  wrap: (component) => component,
}));

// Spoken announcements: tests look at what would have been said.
jest.mock('expo-speech', () => ({ speak: jest.fn(), stop: jest.fn() }));

jest.mock('expo-task-manager', () => ({
  defineTask: jest.fn(),
}));

jest.mock('expo-location', () => ({
  Accuracy: { High: 4, BestForNavigation: 6 },
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted', granted: true })),
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted', granted: true })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: 'granted', granted: true })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: 'granted', granted: true })),
  getLastKnownPositionAsync: jest.fn(async () => null),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
}));

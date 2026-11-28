// Native modules that have no implementation under Jest are replaced here.

// In-memory AsyncStorage whose contents survive jest.resetModules() ("restarting the app").
jest.mock('@react-native-async-storage/async-storage', () => require('./__tests__/helpers/fakeAsyncStorage'));

// An in-memory file system, so the storage code can run without a device.
jest.mock('expo-file-system', () => require('./__tests__/helpers/fakeFileSystem'));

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
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: 'granted', granted: true })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: 'granted', granted: true })),
  getLastKnownPositionAsync: jest.fn(async () => null),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
}));

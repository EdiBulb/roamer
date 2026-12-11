import { Text, AppState } from 'react-native';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import * as Location from 'expo-location';
import { useLocation } from '../../src/hooks/useLocation';

// The hook that gives the map its position before and after a run.
//
// What these tests are about: on Android, asking for the location permission sends the app to
// the background and back for a moment — even when the answer is already known and no prompt
// appears. Code that asks again whenever the app comes back therefore never stops asking.

let retryFromScreen: () => void = () => {};
function Probe() {
  const { location, loading, error, approximateOnly, retry } = useLocation();
  retryFromScreen = retry;
  return <Text testID="probe">{JSON.stringify({ has: !!location, loading, error: !!error, approximateOnly })}</Text>;
}
const shown = () => JSON.parse(screen.getByTestId('probe').props.children as string) as
  { has: boolean; loading: boolean; error: boolean; approximateOnly: boolean };

const ask = Location.requestForegroundPermissionsAsync as jest.Mock;
const look = Location.getForegroundPermissionsAsync as jest.Mock;
const watch = Location.watchPositionAsync as jest.Mock;
const granted = { status: 'granted', granted: true, android: { accuracy: 'fine' } };
const approximate = { status: 'granted', granted: true, android: { accuracy: 'coarse' } };
const denied = { status: 'denied', granted: false };

let appStateHandlers: Array<(state: string) => void>;
// The app coming back to the screen, as Android reports it.
const comeBack = async () => {
  await act(async () => { appStateHandlers.forEach((h) => h('background')); });
  await act(async () => { appStateHandlers.forEach((h) => h('active')); });
};

beforeEach(() => {
  jest.clearAllMocks();
  appStateHandlers = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, handler: (state: string) => void) => {
    if (type === 'change') appStateHandlers.push(handler);
    return { remove: () => { appStateHandlers = appStateHandlers.filter((h) => h !== handler); } };
  }) as never);
  ask.mockResolvedValue(granted);
  look.mockResolvedValue(granted);
  watch.mockImplementation(async () => ({ remove: jest.fn() }));
});

afterEach(() => jest.restoreAllMocks());

describe('useLocation', () => {
  it('asks for the permission once when the screen opens, and starts watching', async () => {
    await render(<Probe />);
    await waitFor(() => expect(watch).toHaveBeenCalledTimes(1));
    expect(ask).toHaveBeenCalledTimes(1);
    await comeBack();
    await comeBack();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(watch).toHaveBeenCalledTimes(1);
  });

  it('does not ask again each time the app comes back while only approximate location is allowed', async () => {
    ask.mockResolvedValue(approximate);
    look.mockResolvedValue(approximate);
    await render(<Probe />);
    await waitFor(() => expect(shown().approximateOnly).toBe(true));
    for (let i = 0; i < 5; i++) await comeBack();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('notices precise location being allowed in the system settings', async () => {
    ask.mockResolvedValue(approximate);
    look.mockResolvedValue(approximate);
    await render(<Probe />);
    await waitFor(() => expect(shown().approximateOnly).toBe(true));
    look.mockResolvedValue(granted);
    await comeBack();
    await waitFor(() => expect(shown().approximateOnly).toBe(false));
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('notices the permission being granted in the system settings after it was refused', async () => {
    ask.mockResolvedValue(denied);
    look.mockResolvedValue(denied);
    await render(<Probe />);
    await waitFor(() => expect(shown().error).toBe(true));
    expect(watch).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) await comeBack();
    expect(ask).toHaveBeenCalledTimes(1);

    look.mockResolvedValue(granted);
    await comeBack();
    await waitFor(() => expect(watch).toHaveBeenCalledTimes(1));
    expect(shown().error).toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('asks again when the runner taps Retry', async () => {
    ask.mockResolvedValue(denied);
    look.mockResolvedValue(denied);
    await render(<Probe />);
    await waitFor(() => expect(shown().error).toBe(true));
    ask.mockResolvedValue(granted);
    await act(async () => { retryFromScreen(); });
    await waitFor(() => expect(watch).toHaveBeenCalledTimes(1));
    expect(ask).toHaveBeenCalledTimes(2);
  });
});

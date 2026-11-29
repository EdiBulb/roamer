import { act, fireEvent, render, screen } from '@testing-library/react-native';

// The map and the share sheet are native; here they are stand-ins that only render their children.
jest.mock('@rnmapbox/maps', () => {
  const { View } = require('react-native');
  const part = (name: string) => {
    const Part = ({ children }: { children?: unknown }) => <View testID={`mapbox-${name}`}>{children as never}</View>;
    Part.displayName = name;
    return Part;
  };
  return {
    __esModule: true,
    default: {
      setAccessToken: jest.fn(),
      StyleURL: { Street: 'mapbox://styles/mapbox/streets-v12' },
      MapView: part('MapView'),
      Camera: part('Camera'),
      ShapeSource: part('ShapeSource'),
      LineLayer: part('LineLayer'),
      CircleLayer: part('CircleLayer'),
      FillLayer: part('FillLayer'),
    },
  };
});
jest.mock('react-native-view-shot', () => ({ captureRef: jest.fn(async () => 'file:///card.png') }));
jest.mock('expo-media-library', () => ({
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
  saveToLibraryAsync: jest.fn(async () => {}),
}));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(async () => true), shareAsync: jest.fn(async () => {}) }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
// The calendar screen reloads its data whenever its tab gains focus; under test it is simply mounted.
jest.mock('@react-navigation/native', () => {
  const React = require('react');
  return {
    useFocusEffect: (effect: () => void) => React.useEffect(effect, [effect]),
    useNavigation: () => ({ navigate: jest.fn() }),
  };
});

import { SettingsModal } from '../../src/components/SettingsModal';
import { SPLASH_DURATION_MS, SplashScreen } from '../../src/components/SplashScreen';
import { RunDetailModal } from '../../src/components/RunDetailModal';
import { ShareCardModal } from '../../src/components/ShareCardModal';
import { CalendarScreen } from '../../src/screens/CalendarScreen';
import { DEFAULT_SETTINGS } from '../../src/hooks/useSettings';
import { onReplayIntro, replayIntro } from '../../src/utils/introReplay';
import { coverTrace, streetsOfArea } from '../../src/services/matching';
import { localDateKey } from '../../src/utils/stats';
import { Area, RunRecord } from '../../src/types';
import { at, run, street } from '../helpers/geoTestUtils';

const area: Area = {
  id: 'a',
  name: 'City Centre',
  center: at(200, 50),
  radiusKm: 0.3,
  polygon: [at(-50, -50), at(450, -50), at(450, 150), at(-50, 150)],
  segments: [street('road', [0, 0], [400, 0]), street('side', [0, 0], [0, 100])],
  coloredSegmentIds: ['road'],
  createdAt: '2026-11-01T00:00:00.000Z',
};

const route = run([[0, 3], [400, 3]]);
function makeRun(extra: Partial<RunRecord> = {}): RunRecord {
  return {
    id: '1',
    name: 'Morning Run',
    date: new Date().toISOString(),
    distanceKm: 5,
    elapsedSeconds: 25 * 60,
    routeCoordinates: route,
    newStreets: [],
    areaId: 'a',
    coloredSegmentIds: ['road'],
    coverage: coverTrace(streetsOfArea(area), route),
    paintedM: 400,
    ...extra,
  };
}

const detailHandlers = { onClose: jest.fn(), onMemoSaved: jest.fn(), onRename: jest.fn(), onDelete: jest.fn() };

beforeEach(() => jest.clearAllMocks());

describe('seeing the intro again', () => {
  it('is asked for from Settings, which closes first', async () => {
    const onClose = jest.fn();
    const shown = jest.fn();
    const stop = onReplayIntro(shown);
    await render(<SettingsModal visible settings={DEFAULT_SETTINGS} onUpdate={jest.fn()} onClose={onClose} />);
    await fireEvent.press(screen.getByTestId('replay-intro-button'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(shown).toHaveBeenCalledTimes(1);
    stop();
  });

  it('stops reaching a listener that has gone away', () => {
    const shown = jest.fn();
    const stop = onReplayIntro(shown);
    stop();
    expect(replayIntro()).toBe(false);
    expect(shown).not.toHaveBeenCalled();
  });
});

describe('splash screen', () => {
  it('is over in little more than a second, then hands over to the app', async () => {
    // It is shown on every launch; 2.6 s of it was a long wait for the Start button.
    expect(SPLASH_DURATION_MS).toBeLessThanOrEqual(1200);

    jest.useFakeTimers();
    try {
      const onFinish = jest.fn();
      await render(<SplashScreen onFinish={onFinish} />);
      expect(screen.getByText('Run somewhere new.')).toBeTruthy();
      await act(async () => { jest.advanceTimersByTime(SPLASH_DURATION_MS + 100); });
      expect(onFinish).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('run details', () => {
  it('draws the run on a map from stored data and opens it full screen on tap', async () => {
    await render(<RunDetailModal record={makeRun()} units="km" area={area} {...detailHandlers} />);
    // One still map in the page; the full-screen one only exists while it is open.
    expect(screen.getAllByTestId('mapbox-MapView')).toHaveLength(1);
    await fireEvent.press(screen.getByTestId('run-map-expand'));
    expect(screen.getAllByTestId('mapbox-MapView')).toHaveLength(2);
    await fireEvent.press(screen.getByTestId('run-map-close'));
    expect(screen.getAllByTestId('mapbox-MapView')).toHaveLength(1);
  });

  it('can share a run from the history', async () => {
    await render(<RunDetailModal record={makeRun({ date: '2026-10-03T07:30:00.000Z' })} units="km" area={area} {...detailHandlers} />);
    await fireEvent.press(screen.getByTestId('share-run-button'));
    // The card is about that run: its own date and what it added, not "today".
    expect(screen.getByText(/5\.0 km run · October 3, 2026/)).toBeTruthy();
    expect(screen.getByText('+400 m new')).toBeTruthy();
    expect(screen.queryByText(/today/i)).toBeNull();
  });

  it('explains why a run whose area was deleted cannot be shared, and still shows its route', async () => {
    await render(<RunDetailModal record={makeRun()} units="km" area={null} {...detailHandlers} />);
    expect(screen.queryByTestId('share-run-button')).toBeNull();
    expect(screen.getByTestId('area-gone-note')).toBeTruthy();
    expect(screen.getAllByTestId('mapbox-MapView')).toHaveLength(1);
  });

  it('says so when a run has no route to draw', async () => {
    await render(<RunDetailModal record={makeRun({ routeCoordinates: [], areaId: undefined })} units="km" area={null} {...detailHandlers} />);
    expect(screen.getByText('No route data')).toBeTruthy();
    expect(screen.queryByTestId('run-map-expand')).toBeNull();
    expect(screen.queryByTestId('area-gone-note')).toBeNull();
  });
});

describe('share card', () => {
  it('says "today" for the run just finished', async () => {
    const before: Area = { ...area, coloredSegmentIds: [] };
    await render(
      <ShareCardModal visible onClose={jest.fn()} area={before} todayColoredIds={['road']} runCoverage={makeRun().coverage} coveredKm={5} units="km" />,
    );
    expect(screen.getByText('TODAY')).toBeTruthy();
    expect(screen.getByText(/\+4\d\d m new/)).toBeTruthy();
  });
});

describe('Stats', () => {
  const storage = () => require('../../src/services/storage') as typeof import('../../src/services/storage');

  // A day of this month that is not today, so that it is on screen and has no run.
  const today = new Date();
  const otherDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() === 1 ? 2 : 1);

  beforeAll(async () => {
    await storage().saveRunRecord(makeRun({ id: 'today-1', name: 'Morning Run', date: today.toISOString() }));
  });

  it('lists the runs of the day that is tapped, and opens one', async () => {
    await render(<CalendarScreen />);
    await act(async () => {});
    expect(screen.queryByTestId('day-runs')).toBeNull();

    await fireEvent.press(screen.getByTestId(`calendar-day-${localDateKey(today)}`));
    expect(screen.getByTestId('day-runs')).toBeTruthy();
    expect(screen.getByText('Morning Run')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('day-run-row'));
    expect(screen.getByTestId('run-detail-close')).toBeTruthy();
  });

  it('says so when the tapped day has no runs, and tapping it again closes the list', async () => {
    await render(<CalendarScreen />);
    await act(async () => {});
    const cell = screen.getByTestId(`calendar-day-${localDateKey(otherDay)}`);
    await fireEvent.press(cell);
    expect(screen.getByText('No runs on this day.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId(`calendar-day-${localDateKey(otherDay)}`));
    expect(screen.queryByTestId('day-runs')).toBeNull();
  });

  it('shows the streak in days and in weeks', async () => {
    await render(<CalendarScreen />);
    await act(async () => {});
    expect(screen.getByTestId('streak-days')).toHaveTextContent(/1 day/);
    expect(screen.getByTestId('streak-weeks')).toHaveTextContent(/1 week/);
  });

  it('counts badges by kilometres of street painted', async () => {
    await render(<CalendarScreen />);
    await act(async () => {});
    await fireEvent.press(screen.getByTestId('badges-button'));
    // One run that painted 400 m: 600 m short of the first badge.
    expect(screen.getByTestId('badges-total')).toHaveTextContent('400 m of street painted · 600 m to go for First Step');
    expect(screen.getByText('Painted your first 1 km of street')).toBeTruthy();
  });

  it('keeps the badges window open when a badge is tapped, and shows progress to the next one', async () => {
    await render(<CalendarScreen />);
    await act(async () => {});
    await fireEvent.press(screen.getByTestId('badges-button'));
    expect(screen.getByText('0 of 6 earned')).toBeTruthy();
    const next = screen.getByTestId('badge-next');
    expect(next).toHaveTextContent(/First Step/);
    expect(next).toHaveTextContent(/40%/); // 400 m of the first 1 km
    await fireEvent.press(next);
    await fireEvent.press(screen.getAllByTestId('badge-locked')[0]);
    expect(screen.getByTestId('badges-total')).toBeTruthy(); // still open
    await fireEvent.press(screen.getByTestId('badges-close-button'));
    expect(screen.queryByTestId('badges-total')).toBeNull();
  });
});

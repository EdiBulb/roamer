import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { MyAreasSheet } from '../../src/components/MyAreasSheet';
import * as areaStorage from '../../src/services/areaStorage';
import { resetSettingsForTests, updateSettings } from '../../src/hooks/useSettings';
import { Area } from '../../src/types';
import { at, street } from '../helpers/geoTestUtils';

// The "My Areas" sheet: updating an area's streets, redrawing its outline, deleting it (and
// what happens to its runs), and the warning shown before two areas are merged.

jest.mock('../../src/components/MergeLoadingWebView', () => ({ MergeLoadingWebView: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../src/services/areaStorage', () => ({
  ...jest.requireActual('../../src/services/areaStorage'),
  rebuildArea: jest.fn(),
  countRunsInArea: jest.fn(async () => 0),
  deleteArea: jest.fn(async () => {}),
  deleteAreaWithRuns: jest.fn(async () => 0),
  renameArea: jest.fn(async () => {}),
}));

const storage = areaStorage as jest.Mocked<typeof areaStorage>;

// Two 200 m streets; `painted` of them are complete.
const area = (id: string, name: string, painted: number, extra: Partial<Area> = {}): Area => ({
  id,
  name,
  center: at(100, 50),
  radiusKm: 0.2,
  polygon: [at(-10, -10), at(210, -10), at(210, 110), at(-10, 110)],
  segments: [street(`${id}-south`, [0, 0], [200, 0]), street(`${id}-north`, [0, 100], [200, 100])],
  coloredSegmentIds: [`${id}-south`, `${id}-north`].slice(0, painted),
  createdAt: '2026-11-01T00:00:00.000Z',
  ...extra,
});

function props(overrides: Partial<React.ComponentProps<typeof MyAreasSheet>> = {}) {
  return {
    visible: true,
    areas: [area('a1', 'Home', 1)],
    activeAreaId: 'a1',
    onSelect: jest.fn(),
    onCreateNew: jest.fn(),
    onClose: jest.fn(),
    onRenamed: jest.fn(),
    onDeleted: jest.fn(),
    onMerge: jest.fn(async () => {}),
    onUpdated: jest.fn(),
    onEditBoundary: jest.fn(),
    ...overrides,
  };
}

let alertSpy: jest.SpyInstance;
// The buttons of the alert shown last, by label.
const alertButton = (label: string) => {
  const buttons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1][2] as { text: string; onPress?: () => unknown }[];
  const button = buttons.find((b) => b.text === label);
  if (!button) throw new Error(`No "${label}" button; the alert has: ${buttons.map((b) => b.text).join(', ')}`);
  return button;
};
const lastAlert = () => alertSpy.mock.calls[alertSpy.mock.calls.length - 1] as [string, string, { text: string }[]];

beforeEach(async () => {
  jest.clearAllMocks();
  // Settings are saved to storage; start every test from the defaults (kilometres).
  await AsyncStorage.clear();
  resetSettingsForTests();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => alertSpy.mockRestore());

async function openEditCard(p = props()) {
  await render(<MyAreasSheet {...p} />);
  await fireEvent(screen.getByTestId('area-card'), 'longPress');
  return p;
}

describe('the area list', () => {
  it('has a visible button that opens the edit card (holding the area down still works too)', async () => {
    await render(<MyAreasSheet {...props()} />);
    await fireEvent.press(screen.getByTestId('area-edit-button'));
    expect(screen.getByTestId('update-streets-button')).toBeTruthy();
    expect(screen.getByTestId('edit-boundary-button')).toBeTruthy();
  });

  it('shows how much street is painted, in kilometres', async () => {
    await render(<MyAreasSheet {...props()} />);
    expect(screen.getByText('0.2 of 0.4 km of streets')).toBeTruthy();
  });

  it('shows it in miles when the app is set to miles', async () => {
    await render(<MyAreasSheet {...props()} />);
    await act(async () => { updateSettings({ units: 'miles' }); });
    expect(screen.getByText('0.1 of 0.2 mi of streets')).toBeTruthy();
  });
});

describe('updating street data', () => {
  it('offers both actions on the edit card, with what they do', async () => {
    await openEditCard();
    expect(screen.getByTestId('update-streets-button')).toBeTruthy();
    expect(screen.getByTestId('edit-boundary-button')).toBeTruthy();
    expect(screen.getByText(/work out your progress again from your saved runs/)).toBeTruthy();
  });

  it('does not offer them for an area without an outline', async () => {
    await openEditCard(props({ areas: [area('a1', 'Home', 1, { polygon: undefined })] }));
    expect(screen.queryByTestId('update-streets-button')).toBeNull();
    expect(screen.queryByTestId('edit-boundary-button')).toBeNull();
    expect(screen.getByTestId('delete-area-button')).toBeTruthy();
  });

  it('rebuilds the area, hands the result to the screen and says what changed', async () => {
    const updated = area('a1', 'Home', 2);
    storage.rebuildArea.mockResolvedValue(updated);
    const p = await openEditCard();

    await fireEvent.press(screen.getByTestId('update-streets-button'));

    expect(storage.rebuildArea).toHaveBeenCalledWith('a1');
    expect(p.onUpdated).toHaveBeenCalledWith(updated);
    const [title, message] = lastAlert();
    expect(title).toBe('Street data updated');
    expect(message).toContain('0.4 km of streets');
    expect(message).toContain('your progress is 100% (it was 50%)');
    // The edit card closes once it is done.
    expect(screen.queryByTestId('update-streets-button')).toBeNull();
  });

  it('shows that it is working, and locks the card, until the streets arrive', async () => {
    let finish: (a: Area) => void = () => {};
    storage.rebuildArea.mockReturnValue(new Promise<Area>((resolve) => { finish = resolve; }));
    await openEditCard();

    await fireEvent.press(screen.getByTestId('update-streets-button'));

    expect(screen.getByTestId('area-updating')).toBeTruthy();
    expect(screen.queryByTestId('update-streets-button')).toBeNull();
    await fireEvent.press(screen.getByTestId('delete-area-button'));
    expect(storage.countRunsInArea).not.toHaveBeenCalled();

    await act(async () => { finish(area('a1', 'Home', 1)); });
    expect(screen.queryByTestId('area-updating')).toBeNull();
  });

  it('says nothing was changed when the map servers do not answer, and lets the user try again', async () => {
    storage.rebuildArea.mockRejectedValue(new Error('All Overpass endpoints failed'));
    const p = await openEditCard();

    await fireEvent.press(screen.getByTestId('update-streets-button'));

    expect(lastAlert()[0]).toBe("Couldn't update the streets");
    expect(lastAlert()[1]).toContain('nothing was changed');
    expect(p.onUpdated).not.toHaveBeenCalled();
    expect(screen.getByTestId('update-streets-button')).toBeTruthy();
  });

  it('explains when the map has no streets there any more', async () => {
    storage.rebuildArea.mockRejectedValue(new areaStorage.NoStreetsError());
    await openEditCard();
    await fireEvent.press(screen.getByTestId('update-streets-button'));
    expect(lastAlert()[1]).toContain('no streets inside this area');
  });
});

describe('editing the boundary', () => {
  it('hands the area to the screen, which opens the drawing map', async () => {
    const p = await openEditCard();
    await fireEvent.press(screen.getByTestId('edit-boundary-button'));
    expect(p.onEditBoundary).toHaveBeenCalledWith(p.areas[0]);
    expect(screen.queryByTestId('edit-boundary-button')).toBeNull();
  });

  it('is not offered when the screen cannot open the drawing map', async () => {
    await openEditCard(props({ onEditBoundary: undefined }));
    expect(screen.getByTestId('update-streets-button')).toBeTruthy();
    expect(screen.queryByTestId('edit-boundary-button')).toBeNull();
  });
});

describe('deleting an area', () => {
  it('asks a plain yes/no when no runs were recorded in it', async () => {
    const p = await openEditCard();
    await fireEvent.press(screen.getByTestId('delete-area-button'));

    const [title, message, buttons] = lastAlert();
    expect(title).toBe('Delete "Home"?');
    expect(message).not.toContain('recorded');
    expect(buttons.map((b) => b.text)).toEqual(['Cancel', 'Delete']);

    await act(async () => { await alertButton('Delete').onPress?.(); });
    expect(storage.deleteArea).toHaveBeenCalledWith('a1');
    expect(p.onDeleted).toHaveBeenCalledWith('a1');
  });

  it('says how many runs it has and asks whether to keep them', async () => {
    storage.countRunsInArea.mockResolvedValue(3);
    await openEditCard();
    await fireEvent.press(screen.getByTestId('delete-area-button'));

    const [, message, buttons] = lastAlert();
    expect(message).toContain('3 runs were recorded in this area');
    expect(buttons.map((b) => b.text)).toEqual(['Cancel', 'Keep runs', 'Delete runs too']);
  });

  it('keeps the runs when asked to', async () => {
    storage.countRunsInArea.mockResolvedValue(3);
    const p = await openEditCard();
    await fireEvent.press(screen.getByTestId('delete-area-button'));

    await act(async () => { await alertButton('Keep runs').onPress?.(); });

    expect(storage.deleteArea).toHaveBeenCalledWith('a1');
    expect(storage.deleteAreaWithRuns).not.toHaveBeenCalled();
    expect(p.onDeleted).toHaveBeenCalledWith('a1');
  });

  it('deletes the runs too when asked to', async () => {
    storage.countRunsInArea.mockResolvedValue(1);
    const p = await openEditCard();
    await fireEvent.press(screen.getByTestId('delete-area-button'));

    expect(lastAlert()[1]).toContain('1 run was recorded in this area');
    await act(async () => { await alertButton('Delete run too').onPress?.(); });

    expect(storage.deleteAreaWithRuns).toHaveBeenCalledWith('a1');
    expect(storage.deleteArea).not.toHaveBeenCalled();
    expect(p.onDeleted).toHaveBeenCalledWith('a1');
  });

  it('deletes nothing when cancelled', async () => {
    storage.countRunsInArea.mockResolvedValue(3);
    const p = await openEditCard();
    await fireEvent.press(screen.getByTestId('delete-area-button'));
    await act(async () => { await alertButton('Cancel').onPress?.(); });
    expect(storage.deleteArea).not.toHaveBeenCalled();
    expect(storage.deleteAreaWithRuns).not.toHaveBeenCalled();
    expect(p.onDeleted).not.toHaveBeenCalled();
  });
});

describe('merging', () => {
  it('warns, before the merge, that the percentage can go down and shows both as they are now', async () => {
    const areas = [area('a1', 'Home', 2), area('a2', 'Work', 2)];
    await render(<MyAreasSheet {...props({ areas })} />);

    await fireEvent.press(screen.getByTestId('merge-mode-button'));
    const cards = screen.getAllByTestId('area-card');
    await fireEvent.press(cards[0]);
    await fireEvent.press(cards[1]);

    expect(screen.getByTestId('merge-warning')).toBeTruthy();
    expect(screen.getByText(/takes in the streets between the two/)).toBeTruthy();
    expect(screen.getByText('Now: Home 100% · Work 100%')).toBeTruthy();
  });

  it('merges only after the user confirms on that card', async () => {
    const areas = [area('a1', 'Home', 2), area('a2', 'Work', 2)];
    const p = props({ areas });
    await render(<MyAreasSheet {...p} />);
    await fireEvent.press(screen.getByTestId('merge-mode-button'));
    const cards = screen.getAllByTestId('area-card');
    await fireEvent.press(cards[0]);
    await fireEvent.press(cards[1]);
    expect(p.onMerge).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('merge-confirm-button'));
    expect(p.onMerge).toHaveBeenCalledWith(areas[0], areas[1], 'Home + Work');
  });
});

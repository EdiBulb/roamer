import { fireEvent, render, screen } from '@testing-library/react-native';
import { RunningScreen } from '../../src/components/RunningScreen';

const baseProps = {
  coveredKm: 5,
  elapsedSeconds: 25 * 60,
  isPaused: false,
  units: 'km' as const,
  areaName: 'City Centre',
  paintedM: 420,
  completedCount: 3,
  onPause: jest.fn(),
  onResume: jest.fn(),
  onFinish: jest.fn(),
};

beforeEach(() => jest.clearAllMocks());

describe('RunningScreen', () => {
  it('shows distance, time and pace in kilometres', async () => {
    await render(<RunningScreen {...baseProps} />);
    expect(screen.getByTestId('stat-distance')).toHaveTextContent('5.00');
    expect(screen.getByTestId('stat-time')).toHaveTextContent('25:00');
    expect(screen.getByTestId('stat-pace')).toHaveTextContent('05:00');
    expect(screen.getByText('km covered')).toBeTruthy();
    expect(screen.getByText('min/km')).toBeTruthy();
  });

  it('switches every number and label to miles', async () => {
    await render(<RunningScreen {...baseProps} units="miles" />);
    expect(screen.getByTestId('stat-distance')).toHaveTextContent('3.11');
    expect(screen.getByTestId('stat-pace')).toHaveTextContent('08:02');
    expect(screen.getByText('mi covered')).toBeTruthy();
    expect(screen.getByText('min/mi')).toBeTruthy();
  });

  it('shows the area and what this run has painted so far', async () => {
    await render(<RunningScreen {...baseProps} />);
    expect(screen.getByText('City Centre')).toBeTruthy();
    expect(screen.getByTestId('painted-count')).toHaveTextContent('420 m of new street painted · 3 streets completed');
  });

  it('leaves out the street count until one is completed, and says "1 street"', async () => {
    const view = await render(<RunningScreen {...baseProps} paintedM={35} completedCount={0} />);
    expect(screen.getByTestId('painted-count')).toHaveTextContent('35 m of new street painted');
    await view.rerender(<RunningScreen {...baseProps} paintedM={1250} completedCount={1} />);
    expect(screen.getByTestId('painted-count')).toHaveTextContent('1.25 km of new street painted · 1 street completed');
  });

  it('shows the painted length in miles when the app is set to miles', async () => {
    await render(<RunningScreen {...baseProps} units="miles" />);
    expect(screen.getByTestId('painted-count')).toHaveTextContent('0.26 mi of new street painted · 3 streets completed');
  });

  it('explains that nothing is painted on a run without an area', async () => {
    await render(<RunningScreen {...baseProps} areaName={null} />);
    expect(screen.getByText('Free run')).toBeTruthy();
    expect(screen.queryByTestId('painted-count')).toBeNull();
    expect(screen.getByText(/streets are not painted/)).toBeTruthy();
  });

  it('pauses when Pause is pressed', async () => {
    await render(<RunningScreen {...baseProps} />);
    await fireEvent.press(screen.getByTestId('pause-button'));
    expect(baseProps.onPause).toHaveBeenCalledTimes(1);
  });

  it('offers Finish only once the run is paused', async () => {
    await render(<RunningScreen {...baseProps} />);
    expect(screen.queryByTestId('finish-run-button')).toBeNull();
  });

  it('asks before ending, and ends the run on confirmation', async () => {
    await render(<RunningScreen {...baseProps} isPaused />);
    expect(screen.getByText(/Paused/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('finish-run-button'));
    expect(screen.getByText('End your run?')).toBeTruthy();
    expect(baseProps.onFinish).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('confirm-end-run-button'));
    expect(baseProps.onFinish).toHaveBeenCalledTimes(1);
  });

  it('keeps the run going when the user backs out of ending it', async () => {
    await render(<RunningScreen {...baseProps} isPaused />);
    await fireEvent.press(screen.getByTestId('finish-run-button'));
    await fireEvent.press(screen.getByTestId('keep-running-button'));
    expect(baseProps.onFinish).not.toHaveBeenCalled();
    expect(screen.queryByText('End your run?')).toBeNull();
  });

  it('shows hours once a run passes sixty minutes', async () => {
    await render(<RunningScreen {...baseProps} elapsedSeconds={3729} />);
    expect(screen.getByTestId('stat-time')).toHaveTextContent('1:02:09');
  });

  it('shows dashes for pace before any distance is covered', async () => {
    await render(<RunningScreen {...baseProps} coveredKm={0} elapsedSeconds={5} />);
    expect(screen.getByTestId('stat-pace')).toHaveTextContent('--:--');
  });
});

describe('what the running screen says while nothing new is painted', () => {
  const props = {
    coveredKm: 0, elapsedSeconds: 30, isPaused: false, units: 'km' as const, areaName: 'City Centre',
    paintedM: 0, completedCount: 0, onPause: jest.fn(), onResume: jest.fn(), onFinish: jest.fn(),
  };

  it('says what to do instead of "0 m of new street painted"', async () => {
    await render(<RunningScreen {...props} />);
    expect(screen.getByTestId('painted-count')).toHaveTextContent(/Grey streets are new/);
    expect(screen.queryByText(/^0 m/)).toBeNull();
  });

  it("shows the area's progress next to its name", async () => {
    await render(<RunningScreen {...props} areaPercent="5.9%" />);
    expect(screen.getByTestId('area-percent')).toHaveTextContent('5.9%');
  });

  it('labels the big pace figure as the current pace', async () => {
    await render(<RunningScreen {...props} currentSpeedMps={3} />);
    expect(screen.getByText('pace now')).toBeTruthy();
    expect(screen.getByTestId('stat-current-pace')).toHaveTextContent('05:35');
  });
});

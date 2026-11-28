export interface Coordinate {
  latitude: number; // 위도(남북)
  longitude: number; // 경도(동서)
}

// One recorded GPS position of a run. `gap` marks a point that is NOT joined to the one
// before it (the run was paused in between, or GPS was lost for a long stretch) — no line is
// drawn and no street is painted across that break.
export interface TracePoint extends Coordinate {
  gap?: boolean;
}

// Which parts of which streets have been run. Each street is divided into sample points
// every 10 m (see services/matching.ts); the map lists the indexes of the samples covered.
export type CoverageMap = Record<string, number[]>;

// 완주한 런 기록
export interface RunRecord {
  id: string;
  name: string;
  date: string;
  distanceKm: number;
  elapsedSeconds: number;
  routeCoordinates: TracePoint[];
  newStreets: string[];
  newStreetSegments?: Coordinate[][];
  gpsTrace?: Coordinate[];
  areaId?: string;
  // Streets this run completed (they were not complete before it).
  coloredSegmentIds?: string[];
  // Everything this run covered, street by street. Kept so the area can be worked out again
  // from the remaining runs when a run is deleted. Runs saved by older versions don't have it.
  coverage?: CoverageMap;
  // Metres of street this run added to the area's painted total.
  paintedM?: number;
  memo?: string;
}

export interface RoadSegment {
  id: string;
  coordinates: Coordinate[];
  name?: string;
  // Four or more lanes: the footpath is far enough from the centre line to need extra
  // matching tolerance.
  wide?: boolean;
}

export interface Area {
  id: string;
  name: string;
  center: Coordinate;
  radiusKm: number;
  polygon?: Coordinate[];
  segments: RoadSegment[]; // Area 내의 모든 도로 구간
  // Streets that are complete (run for at least COMPLETE_AT of their length).
  coloredSegmentIds: string[];
  // Streets that are only partly run so far, with the parts covered. Adds up across runs.
  coverage?: CoverageMap;
  createdAt: string;
  conquered?: boolean;
}

export interface Badge {
  id: string;
  name: string;
  emoji: string;
  description: string;
  requiredStreets: number;
}

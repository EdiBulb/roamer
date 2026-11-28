export interface Coordinate {
  latitude: number; // 위도(남북)
  longitude: number; // 경도(동서)
}

// 완주한 런 기록
export interface RunRecord {
  id: string;
  name: string;
  date: string;
  distanceKm: number;
  elapsedSeconds: number;
  routeCoordinates: Coordinate[];
  newStreets: string[];
  newStreetSegments?: Coordinate[][];
  gpsTrace?: Coordinate[];
  areaId?: string;
  coloredSegmentIds?: string[];
  memo?: string;
}

export interface RoadSegment {
  id: string;
  coordinates: Coordinate[];
}

export interface Area {
  id: string;
  name: string;
  center: Coordinate;
  radiusKm: number;
  polygon?: Coordinate[];
  segments: RoadSegment[]; // Area 내의 모든 도로 구간
  coloredSegmentIds: string[];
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

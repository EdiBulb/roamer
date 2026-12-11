import MapboxGL from '@rnmapbox/maps';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Magnetometer } from 'expo-sensors';
import { File, Paths } from 'expo-file-system';
import { MAPBOX_TOKEN, DEFAULT_ZOOM, COLOR_NEW } from '../constants';
import { Area, Coordinate, CoverageMap, TracePoint } from '../types';
import { coveragePieces, streetsOfArea } from '../services/matching';
import { splitAtGaps } from '../utils/geo';
import { ExplorerPainterMarker } from './ExplorerPainterMarker';

MapboxGL.setAccessToken(MAPBOX_TOKEN);

// Area outlines: a calm dark slate for the active area, a lighter grey for the others. They
// used to be red dashes with a pink fill, which read as a warning zone rather than "my area".
const AREA_OUTLINE_ACTIVE = '#37474F';
const AREA_OUTLINE_OTHER = '#90A4AE';

// ── helpers ──────────────────────────────────────────────────────────────────

function makeCircleGeoJSON(
  center: Coordinate,
  radiusKm: number,
  steps = 64,
): GeoJSON.Feature<GeoJSON.Polygon> {
  const R = 6371;
  const lat = (center.latitude * Math.PI) / 180;
  const lng = (center.longitude * Math.PI) / 180;
  const d = radiusKm / R;
  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * 2 * Math.PI;
    const pLat = Math.asin(
      Math.sin(lat) * Math.cos(d) + Math.cos(lat) * Math.sin(d) * Math.cos(angle),
    );
    const pLng =
      lng +
      Math.atan2(
        Math.sin(angle) * Math.sin(d) * Math.cos(lat),
        Math.cos(d) - Math.sin(lat) * Math.sin(pLat),
      );
    ring.push([(pLng * 180) / Math.PI, (pLat * 180) / Math.PI]);
  }
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [ring] },
  };
}

function makeAreaGeoJSON(area: Area): GeoJSON.Feature<GeoJSON.Polygon> {
  if (area.polygon && area.polygon.length >= 3) {
    const coords = area.polygon.map((c): [number, number] => [c.longitude, c.latitude]);
    return {
      type: 'Feature',
      properties: {},
      geometry: { type: 'Polygon', coordinates: [[...coords, coords[0]]] },
    };
  }
  return makeCircleGeoJSON(area.center, area.radiusKm);
}

function toLineGeoJSON(coords: Coordinate[]): GeoJSON.Feature<GeoJSON.LineString> {
  return {
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'LineString',
      coordinates: coords.length >= 2 ? coords.map((c) => [c.longitude, c.latitude]) : [],
    },
  };
}

// ── component ─────────────────────────────────────────────────────────────────

export type FollowMode = 'free' | 'follow' | 'north';

// Roughly the height of the stats panel that covers the bottom of the map during a run.
const RUN_PANEL_INSET = 240;

interface Props {
  location: Coordinate;
  isRunning?: boolean;
  bearing?: number;
  followMode?: FollowMode;
  onUserDrag?: () => void;
  onFollowModeChange?: (mode: FollowMode) => void;
  historyRoutes?: TracePoint[][];
  areas?: Area[];
  activeAreaId?: string | null;
  // Streets the run in progress has completed, and everything it has covered so far.
  liveColoredIds?: Set<string>;
  liveCoverage?: CoverageMap;
  // The route of the run in progress.
  liveTrace?: TracePoint[];
  hideLocation?: boolean;
  hideMapLabels?: boolean;
  showAreaNameBadges?: boolean;
}

export function MapDisplay({
  location,
  isRunning = false,
  bearing = 0,
  followMode = 'follow',
  onUserDrag,
  onFollowModeChange,
  historyRoutes = [],
  areas = [],
  activeAreaId = null,
  liveColoredIds,
  liveCoverage,
  liveTrace,
  hideLocation = false,
  hideMapLabels = false,
  showAreaNameBadges = false,
}: Props) {
  const insets = useSafeAreaInsets();
  const center: [number, number] = [location.longitude, location.latitude];
  const cameraRef = useRef<MapboxGL.Camera>(null);
  const mapRef = useRef<MapboxGL.MapView>(null);

  const [compassHeading, setCompassHeading] = useState(0);
  const [mapHeading, setMapHeading] = useState(0);
  const [arrowPos, setArrowPos] = useState<{ x: number; y: number } | null>(null);
  const [flagPositions, setFlagPositions] = useState<{ id: string; x: number; y: number; conquered: boolean }[]>([]);
  const hasSetInitialZoomRef = useRef(false);
  const zoomUntilRef = useRef(0);
  // The camera can only be moved once the map has loaded. A run restored right after the app
  // starts would otherwise "use up" its one zoom-in before the map exists.
  const [mapReady, setMapReady] = useState(false);

  // ── no-label style: fetched once, cached as local file ───────────────────
  const [noLabelStyleURL, setNoLabelStyleURL] = useState<string | null>(null);
  const noLabelLoadingRef = useRef(false);

  useEffect(() => {
    if (!hideMapLabels || noLabelStyleURL || noLabelLoadingRef.current) return;
    noLabelLoadingRef.current = true;

    const build = async () => {
      const dest = new File(Paths.cache, 'mapbox_no_labels_v1.json');
      if (dest.exists) {
        setNoLabelStyleURL(dest.uri);
        return;
      }
      const resp = await fetch(
        `https://api.mapbox.com/styles/v1/mapbox/streets-v12?access_token=${MAPBOX_TOKEN}`,
      );
      const style = await resp.json();
      // Remove every layer that renders text (type === 'symbol') — this hides
      // all place names, street labels, and POI labels from the base map.
      const stripped = { ...style, layers: style.layers.filter((l: any) => l.type !== 'symbol') };
      dest.write(JSON.stringify(stripped));
      setNoLabelStyleURL(dest.uri);
    };

    build().catch(() => { noLabelLoadingRef.current = false; });
  }, [hideMapLabels]);

  async function recalcArrowPos() {
    if (!mapRef.current) return;
    try {
      const pos = await (mapRef.current as any).getPointInView([location.longitude, location.latitude]);
      setArrowPos({ x: pos[0], y: pos[1] });
    } catch {}
    if (areas.length === 0) return;
    try {
      const positions = await Promise.all(
        areas.map(async (a) => {
          const p = await (mapRef.current as any).getPointInView([a.center.longitude, a.center.latitude]);
          return { id: a.id, x: p[0], y: p[1], conquered: a.conquered ?? false };
        })
      );
      setFlagPositions(positions);
    } catch {}
  }

  // Running: follow user. Zoom set only once at run start — subsequent GPS updates
  // only move the center/heading so the user can freely zoom in without being reset.
  useEffect(() => {
    if (!isRunning) {
      hasSetInitialZoomRef.current = false;
      return;
    }
    if (followMode === 'free') return;
    if (!mapReady || !cameraRef.current) return;
    // "At run start" is given a second and a half rather than a single call: the move is
    // animated, and the next position can arrive inside that animation (it nearly always does
    // when a run is being restored as the app opens) and would cut the zoom short, leaving
    // the map showing half the country.
    if (!hasSetInitialZoomRef.current) {
      hasSetInitialZoomRef.current = true;
      zoomUntilRef.current = Date.now() + 1500;
    }
    const applyZoom = Date.now() < zoomUntilRef.current;
    cameraRef.current?.setCamera({
      centerCoordinate: [location.longitude, location.latitude],
      ...(applyZoom ? { zoomLevel: 18 } : {}),
      heading: followMode === 'north' ? 0 : bearing,
      pitch: followMode === 'north' ? 0 : 45,
      padding: { paddingTop: 0, paddingLeft: 0, paddingRight: 0, paddingBottom: RUN_PANEL_INSET },
      animationDuration: 400,
      animationMode: 'easeTo',
    });
  }, [location, bearing, followMode, isRunning, mapReady]);

  useEffect(() => {
    Magnetometer.setUpdateInterval(100);
    const sub = Magnetometer.addListener(({ x, y }) => {
      let angle = Math.atan2(-x, y) * (180 / Math.PI);
      if (angle < 0) angle += 360;
      setCompassHeading(Math.round(angle));
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    recalcArrowPos();
  }, [location]);

  // ── area boundary circles (not running) ──────────────────────────────────

  const { activeCircleGeoJSON, otherCirclesGeoJSON } = useMemo(() => {
    const active = areas.find((a) => a.id === activeAreaId);
    const others = areas.filter((a) => a.id !== activeAreaId);
    return {
      activeCircleGeoJSON: active ? makeAreaGeoJSON(active) : null,
      otherCirclesGeoJSON: others.length > 0
        ? { type: 'FeatureCollection' as const, features: others.map((a) => makeAreaGeoJSON(a)) }
        : null,
    };
  }, [areas, activeAreaId]);

  // ── streets ───────────────────────────────────────────────────────────────
  // Active area selected → show only that area's streets (focused view)
  // No active area → show all areas (nothing while running)

  const targetAreas = useMemo(() => {
    if (areas.length === 0) return [];
    return activeAreaId ? areas.filter((a) => a.id === activeAreaId) : isRunning ? [] : areas;
  }, [areas, activeAreaId, isRunning]);

  // As saved: every street in grey, complete streets in green on top, and the stretches
  // already run of streets that are not complete yet. Rebuilt only when an area changes —
  // not on every update during a run.
  const areaSegmentGeoJSON = useMemo(() => {
    if (targetAreas.length === 0) return null;
    const all: GeoJSON.Feature<GeoJSON.LineString>[] = [];
    const existing: GeoJSON.Feature<GeoJSON.LineString>[] = [];
    for (const area of targetAreas) {
      const done = new Set(area.coloredSegmentIds);
      for (const seg of area.segments) {
        const feature = toLineGeoJSON(seg.coordinates);
        all.push(feature);
        if (done.has(seg.id)) existing.push(feature);
      }
      for (const piece of coveragePieces(streetsOfArea(area), area.coverage, (id) => done.has(id))) {
        existing.push(toLineGeoJSON(piece));
      }
    }
    return {
      existing: { type: 'FeatureCollection' as const, features: existing },
      uncolored: { type: 'FeatureCollection' as const, features: all },
    };
  }, [targetAreas]);

  // What the run in progress has painted: streets it completed in full, and the others exactly
  // as far as they have been run — so the paint follows the runner instead of appearing only
  // once a whole street is done.
  const liveGeoJSON = useMemo(() => {
    if (!isRunning || targetAreas.length === 0) return null;
    const fresh: GeoJSON.Feature<GeoJSON.LineString>[] = [];
    for (const area of targetAreas) {
      const done = new Set(area.coloredSegmentIds);
      for (const seg of area.segments) {
        if (!done.has(seg.id) && liveColoredIds?.has(seg.id)) fresh.push(toLineGeoJSON(seg.coordinates));
      }
      const skip = (id: string) => done.has(id) || !!liveColoredIds?.has(id);
      for (const piece of coveragePieces(streetsOfArea(area), liveCoverage, skip)) fresh.push(toLineGeoJSON(piece));
    }
    return { type: 'FeatureCollection' as const, features: fresh };
  }, [targetAreas, isRunning, liveColoredIds, liveCoverage]);

  // The route of the run in progress, as a thin line: shows where the runner has been even
  // where there is no street to paint (outside the area, across a park).
  const trailGeoJSON = useMemo(() => {
    if (!isRunning || !liveTrace || liveTrace.length < 2) return null;
    const features = splitAtGaps(liveTrace).filter((s) => s.length >= 2).map((s) => toLineGeoJSON(s));
    return features.length > 0 ? { type: 'FeatureCollection' as const, features } : null;
  }, [isRunning, liveTrace]);

  // ── camera: zoom to active area when selection changes ───────────────────

  useEffect(() => {
    if (isRunning || !activeAreaId) return;
    const area = areas.find((a) => a.id === activeAreaId);
    if (!area) return;

    if (area.polygon && area.polygon.length >= 3) {
      const lats = area.polygon.map((c) => c.latitude);
      const lngs = area.polygon.map((c) => c.longitude);
      cameraRef.current?.fitBounds(
        [Math.max(...lngs), Math.max(...lats)],
        [Math.min(...lngs), Math.min(...lats)],
        [60, 60, 60, 60],
        600,
      );
    } else {
      const { center, radiusKm } = area;
      const deltaLat = (radiusKm * 1.4) / 111;
      const deltaLng = deltaLat / Math.cos((center.latitude * Math.PI) / 180);
      cameraRef.current?.fitBounds(
        [center.longitude + deltaLng, center.latitude + deltaLat],
        [center.longitude - deltaLng, center.latitude - deltaLat],
        [60, 60, 60, 60],
        600,
      );
    }
  }, [activeAreaId]);

  // ── history routes GeoJSON (not running) ─────────────────────────────────

  const historyGeoJSON: GeoJSON.FeatureCollection<GeoJSON.LineString> | null = useMemo(() => {
    if (isRunning || historyRoutes.length === 0) return null;
    const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
    for (const route of historyRoutes) {
      for (const stretch of splitAtGaps(route)) if (stretch.length >= 2) features.push(toLineGeoJSON(stretch));
    }
    return features.length > 0 ? { type: 'FeatureCollection', features } : null;
  }, [historyRoutes, isRunning]);

  return (
    <View style={styles.container}>
      <MapboxGL.MapView
        ref={mapRef}
        style={styles.map}
        styleURL={hideMapLabels && noLabelStyleURL ? noLabelStyleURL : MapboxGL.StyleURL.Street}
        scaleBarEnabled={false}
        logoPosition={{ top: insets.top + 8, left: 8 }}
        attributionPosition={{ top: insets.top + 8, left: 96 }}
        onDidFinishLoadingMap={() => { setMapReady(true); recalcArrowPos(); }}
        onRegionDidChange={(feature) => {
          setMapHeading(feature.properties?.heading ?? 0);
          recalcArrowPos();
        }}
        onRegionIsChanging={(feature) => {
          setMapHeading(feature.properties?.heading ?? 0);
          if (feature.properties?.isUserInteraction) onUserDrag?.();
          recalcArrowPos();
        }}
      >
        {/* ── camera: declarative props only when not running.
              When running, camera is controlled entirely via imperative setCamera()
              calls so user zoom/pan gestures are not overridden by prop updates. ── */}
        <MapboxGL.Camera
          ref={cameraRef}
          {...(!isRunning && followMode !== 'free'
            ? { centerCoordinate: center, zoomLevel: DEFAULT_ZOOM, animationMode: 'none' }
            : {}
          )}
        />


        {/* ── other area circles (not running) ── */}
        {otherCirclesGeoJSON && !isRunning && (
          <MapboxGL.ShapeSource id="area-circles-other" shape={otherCirclesGeoJSON}>
            <MapboxGL.FillLayer
              id="area-circles-other-fill"
              style={{ fillColor: AREA_OUTLINE_OTHER, fillOpacity: 0.03 }}
            />
            <MapboxGL.LineLayer
              id="area-circles-other-border"
              style={{ lineColor: AREA_OUTLINE_OTHER, lineWidth: 1.5, lineOpacity: 0.8, lineDasharray: [4, 3] }}
            />
          </MapboxGL.ShapeSource>
        )}

        {/* ── active area circle ── */}
        {activeCircleGeoJSON && (
          <MapboxGL.ShapeSource id="area-circle-active" shape={activeCircleGeoJSON}>
            <MapboxGL.FillLayer
              id="area-circle-active-fill"
              style={{ fillColor: AREA_OUTLINE_ACTIVE, fillOpacity: isRunning ? 0 : 0.04 }}
            />
            <MapboxGL.LineLayer
              id="area-circle-active-border"
              style={{
                lineColor: AREA_OUTLINE_ACTIVE,
                lineWidth: isRunning ? 2 : 2.5,
                lineOpacity: isRunning ? 0.55 : 0.85,
                lineDasharray: [4, 3],
              }}
            />
          </MapboxGL.ShapeSource>
        )}

        {/* ── area segments (running + not running) ── */}
        {/* ── past routes, as recorded (not running) ──
              Thin and under the streets: the painted streets are the record of what has been
              explored; these only show where earlier runs went. */}
        {historyGeoJSON && (
          <MapboxGL.ShapeSource id="history-routes" shape={historyGeoJSON}>
            <MapboxGL.LineLayer
              id="history-routes-line"
              style={{ lineColor: '#1565C0', lineWidth: 1.5, lineJoin: 'round', lineCap: 'round', lineOpacity: 0.35 }}
            />
          </MapboxGL.ShapeSource>
        )}

        {/* ── streets (running + not running) ── */}
        {areaSegmentGeoJSON && (
          <>
            <MapboxGL.ShapeSource id="area-uncolored" shape={areaSegmentGeoJSON.uncolored}>
              <MapboxGL.LineLayer
                id="area-uncolored-line"
                style={{ lineColor: '#2C2C2C', lineWidth: 3, lineJoin: 'round', lineCap: 'round', lineOpacity: 0.55 }}
              />
            </MapboxGL.ShapeSource>
            <MapboxGL.ShapeSource id="area-existing" shape={areaSegmentGeoJSON.existing}>
              <MapboxGL.LineLayer
                id="area-existing-line"
                style={{ lineColor: '#10B981', lineWidth: 4, lineJoin: 'round', lineCap: 'round', lineOpacity: 1 }}
              />
            </MapboxGL.ShapeSource>
          </>
        )}

        {/* ── the run in progress: its route, then what it has painted ── */}
        {trailGeoJSON && (
          <MapboxGL.ShapeSource id="live-trail" shape={trailGeoJSON}>
            <MapboxGL.LineLayer
              id="live-trail-line"
              style={{ lineColor: '#1565C0', lineWidth: 2, lineJoin: 'round', lineCap: 'round', lineOpacity: 0.6 }}
            />
          </MapboxGL.ShapeSource>
        )}
        {liveGeoJSON && (
          <MapboxGL.ShapeSource id="area-fresh" shape={liveGeoJSON}>
            <MapboxGL.LineLayer
              id="area-fresh-line"
              style={{ lineColor: COLOR_NEW, lineWidth: 4, lineJoin: 'round', lineCap: 'round', lineOpacity: 1 }}
            />
          </MapboxGL.ShapeSource>
        )}

      </MapboxGL.MapView>

      {/* ── area overlays: flags (conquered) + name badges (all areas) ── */}
      {flagPositions.map(fp => {
        const area = areas.find(a => a.id === fp.id);
        const showFlag = fp.conquered;
        const showName = showAreaNameBadges && !!area;
        if (!showFlag && !showName) return null;
        return (
          <View
            key={`area-overlay-${fp.id}`}
            pointerEvents="none"
            style={{ position: 'absolute', left: fp.x - 22, top: fp.y - 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}
          >
            {showFlag && (
              <View style={styles.flagMarker}>
                <Text style={styles.flagMarkerText}>🚩</Text>
              </View>
            )}
            {showName && (
              <View style={[styles.areaBadge, !showFlag && { marginLeft: 22 }]}>
                <Text style={styles.areaBadgeText}>{area!.name}</Text>
              </View>
            )}
          </View>
        );
      })}

      {/* ── area segment legend (shown whenever active area is visible) ── */}
      {areaSegmentGeoJSON && (
        <View style={[styles.routeLegend, { top: insets.top + 40 }]} testID="map-legend">
          <View style={styles.routeLegendItem}>
            <View style={[styles.routeLegendDot, { backgroundColor: '#2C2C2C' }]} />
            <Text style={styles.routeLegendText}>Remaining</Text>
          </View>
          <View style={styles.routeLegendItem}>
            <View style={[styles.routeLegendDot, { backgroundColor: '#10B981' }]} />
            <Text style={styles.routeLegendText}>Explored</Text>
          </View>
          {isRunning && (
            <View style={styles.routeLegendItem}>
              <View style={[styles.routeLegendDot, { backgroundColor: COLOR_NEW }]} />
              <Text style={styles.routeLegendText}>Today</Text>
            </View>
          )}
        </View>
      )}

      {/* ── follow button ── */}
      {/* While running: switches between follow / north-up. Otherwise it only appears once the
          user has dragged the map away, as the way back to their own position. */}
      {(isRunning || followMode === 'free') && (
        <TouchableOpacity
          style={[styles.followButton, { top: insets.top + 76 }, followMode !== 'free' ? styles.followButtonActive : styles.followButtonInactive]}
          accessibilityLabel={followMode === 'free' ? 'Back to my location' : 'Change map direction'}
          testID="follow-button"
          onPress={() => {
            const next: FollowMode = followMode === 'free' ? 'follow' : followMode === 'follow' ? 'north' : 'follow';
            onFollowModeChange?.(next);
          }}
          activeOpacity={0.8}
        >
          {followMode === 'north' ? (
            <View style={styles.northButton}>
              <Text style={styles.northButtonText}>N↑</Text>
            </View>
          ) : (
            <Image
              source={
                followMode === 'follow'
                  ? require('../../assets/icons/follow-active.png')
                  : require('../../assets/icons/follow-inactive.png')
              }
              style={styles.followIcon}
              resizeMode="contain"
            />
          )}
        </TouchableOpacity>
      )}

      {/* ── ExplorerPainterMarker at GPS screen position ── */}
      {arrowPos && !hideLocation && (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: arrowPos.x - 27, // 54/2 = 27 — center marker on GPS point
            top: arrowPos.y - 27,
          }}
        >
          <ExplorerPainterMarker
            heading={compassHeading - mapHeading}
            isActive={isRunning}
          />
        </View>
      )}

    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, width: '100%', position: 'relative' },
  map: { flex: 1 },

  followButton: {
    position: 'absolute',
    right: 12,
    borderRadius: 40,
    backgroundColor: '#fff',
  },
  followButtonActive: { borderWidth: 2.5, borderColor: '#4285F4' },
  followButtonInactive: { borderWidth: 2.5, borderColor: '#aaa' },
  followIcon: { width: 50, height: 50 },
  northButton: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  northButtonText: { fontSize: 16, fontWeight: '800', color: '#4285F4' },
  flagMarker: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 8,
  },
  flagMarkerText: { fontSize: 26 },
  areaBadge: {
    backgroundColor: 'rgba(26,26,26,0.82)',
    borderRadius: 10,
    paddingVertical: 3,
    paddingHorizontal: 8,
    alignSelf: 'flex-start',
  },
  areaBadgeText: { fontSize: 12, fontWeight: '700', color: '#fff' },
  routeLegend: {
    position: 'absolute',
    left: 8,
    backgroundColor: 'rgba(255,255,255,0.92)',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    gap: 5,
  },
  routeLegendItem: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  routeLegendDot: { width: 10, height: 10, borderRadius: 5 },
  routeLegendText: { fontSize: 11, fontWeight: '600', color: '#1A1A1A' },
});

import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleProp, StyleSheet, Text, View, ViewStyle } from 'react-native';
import MapboxGL from '@rnmapbox/maps';
import { MAPBOX_TOKEN } from '../constants';
import { Area, RunRecord } from '../types';
import { buildRunMapData } from '../utils/runMapData';

MapboxGL.setAccessToken(MAPBOX_TOKEN);

// A style with nothing in it but a background colour. It needs no download, so the run's
// streets and route can still be drawn when the phone is offline and Mapbox's own style is
// not in its cache.
const BLANK_STYLE = JSON.stringify({
  version: 8,
  name: 'offline',
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#EEF1F4' } }],
});

// How long to wait for Mapbox's style before giving up on it. Loading from the phone's cache
// takes well under a second; a download on a bad connection can hang without ever failing.
const STYLE_TIMEOUT_MS = 6000;

export const RUN_MAP_COLORS = {
  street: '#2C2C2C',
  painted: '#10B981',
  route: '#1565C0',
};

interface Props {
  record: RunRecord;
  // The area the run was in. Without it (no area, or the area was deleted) only the route is drawn.
  area?: Area | null;
  // false: a still picture, for inside a scrolling page. true: can be dragged and zoomed.
  interactive?: boolean;
  style?: StyleProp<ViewStyle>;
}

// The map of one saved run: the area's streets in grey, what this run covered in green, and
// the route as recorded as a thin blue line.
export function RunMap({ record, area, interactive = false, style }: Props) {
  const data = useMemo(() => buildRunMapData(record, area), [record, area]);

  const [offline, setOffline] = useState(false);
  const styleLoadedRef = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!styleLoadedRef.current) setOffline(true);
    }, STYLE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, []);

  // Kept as one object so that re-rendering does not move a map the user has dragged.
  const cameraBounds = useMemo(
    () => (data.bounds ? { ...data.bounds, paddingTop: 36, paddingBottom: 36, paddingLeft: 24, paddingRight: 24 } : null),
    [data.bounds],
  );

  if (!cameraBounds) {
    return (
      <View style={[styles.placeholder, style]}>
        <Text style={styles.placeholderText}>No route data</Text>
      </View>
    );
  }

  // With an area, the painted streets are the picture and the route is a thin line over them.
  // Without one, the route is all there is, so it is drawn as the main line.
  const routeIsMain = !data.streets;

  return (
    <View style={[styles.container, style]}>
      <MapboxGL.MapView
        style={styles.map}
        styleURL={offline ? undefined : MapboxGL.StyleURL.Street}
        styleJSON={offline ? BLANK_STYLE : undefined}
        scrollEnabled={interactive}
        zoomEnabled={interactive}
        rotateEnabled={false}
        pitchEnabled={false}
        scaleBarEnabled={false}
        onDidFinishLoadingStyle={() => { styleLoadedRef.current = true; }}
        // Also reported for single map tiles that fail once the style is up; only a failure
        // before the style has loaded means there is no map to draw on.
        onMapLoadingError={() => { if (!styleLoadedRef.current) setOffline(true); }}
      >
        <MapboxGL.Camera bounds={cameraBounds} animationDuration={0} />

        {data.streets && (
          <MapboxGL.ShapeSource id="run-map-streets" shape={data.streets}>
            <MapboxGL.LineLayer
              id="run-map-streets-line"
              style={{ lineColor: RUN_MAP_COLORS.street, lineWidth: 2.5, lineJoin: 'round', lineCap: 'round', lineOpacity: 0.4 }}
            />
          </MapboxGL.ShapeSource>
        )}
        {data.painted && (
          <MapboxGL.ShapeSource id="run-map-painted" shape={data.painted}>
            <MapboxGL.LineLayer
              id="run-map-painted-line"
              style={{ lineColor: RUN_MAP_COLORS.painted, lineWidth: 5, lineJoin: 'round', lineCap: 'round' }}
            />
          </MapboxGL.ShapeSource>
        )}
        {data.route && (
          <MapboxGL.ShapeSource id="run-map-route" shape={data.route}>
            <MapboxGL.LineLayer
              id="run-map-route-line"
              style={routeIsMain
                ? { lineColor: RUN_MAP_COLORS.painted, lineWidth: 4, lineJoin: 'round', lineCap: 'round' }
                : { lineColor: RUN_MAP_COLORS.route, lineWidth: 2, lineJoin: 'round', lineCap: 'round', lineOpacity: 0.85 }}
            />
          </MapboxGL.ShapeSource>
        )}
        {data.ends && (
          <MapboxGL.ShapeSource id="run-map-ends" shape={data.ends}>
            <MapboxGL.CircleLayer
              id="run-map-ends-circle"
              style={{
                circleRadius: 5,
                circleColor: ['match', ['get', 'kind'], 'start', '#FFFFFF', '#1A1A1A'],
                circleStrokeWidth: 2,
                circleStrokeColor: '#1A1A1A',
              }}
            />
          </MapboxGL.ShapeSource>
        )}
      </MapboxGL.MapView>

      {offline && (
        <View style={styles.offlineNote} pointerEvents="none">
          <Text style={styles.offlineNoteText}>Offline — showing your streets and route only</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { overflow: 'hidden', backgroundColor: '#EEF1F4' },
  map: { flex: 1 },
  placeholder: { backgroundColor: '#E0E0E0', alignItems: 'center', justifyContent: 'center' },
  placeholderText: { color: '#757575', fontSize: 14 },
  offlineNote: {
    position: 'absolute',
    top: 10,
    alignSelf: 'center',
    backgroundColor: 'rgba(26,26,26,0.72)',
    borderRadius: 12,
    paddingVertical: 5,
    paddingHorizontal: 12,
  },
  offlineNoteText: { color: '#fff', fontSize: 12, fontWeight: '600' },
});

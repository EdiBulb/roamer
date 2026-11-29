import { Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { MAPBOX_TOKEN } from '../constants';
import { Coordinate, RunRecord } from '../types';
import { Units, distanceUnit, formatDistance, formatDuration, formatPace, formatStreetLength, paceUnit } from '../utils/format';
import { splitAtGaps } from '../utils/geo';

function coordsToStr(coords: Coordinate[]): string {
  return coords.map(c => `[${c.longitude},${c.latitude}]`).join(',');
}

interface Props {
  record: RunRecord;
  units: Units;
  areaName?: string;
  onPress?: () => void;
}

// Date and time of day — two runs on the same day often share the same default name.
function formatDate(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `${date}, ${time}`;
}

function sampleCoords(coords: Coordinate[], maxPoints: number): Coordinate[] {
  if (!coords || coords.length === 0) return [];
  if (coords.length <= maxPoints) return coords;
  const step = Math.floor(coords.length / maxPoints);
  const sampled = coords.filter((_, i) => i % step === 0);
  if (sampled[sampled.length - 1] !== coords[coords.length - 1]) {
    sampled.push(coords[coords.length - 1]);
  }
  return sampled;
}

// A line needs at least two points; a run with a single recorded position has no route to draw.
// The route is drawn as its unbroken stretches, so a pause does not become a straight line.
export function buildStaticMapUrl(coordinates: (Coordinate & { gap?: boolean })[]): string | null {
  if (!coordinates || coordinates.length < 2) return null;
  const stretches = splitAtGaps(coordinates).filter((s) => s.length >= 2);
  if (stretches.length === 0) return null;
  const total = stretches.reduce((n, s) => n + s.length, 0);
  const lines = stretches.map((s) => `[${coordsToStr(sampleCoords(s, Math.max(2, Math.round((50 * s.length) / total))))}]`);
  const routeGeoJSON = `{"type":"Feature","properties":{"stroke":"#10B981","stroke-width":3},"geometry":{"type":"MultiLineString","coordinates":[${lines.join(',')}]}}`;
  return `https://api.mapbox.com/styles/v1/mapbox/streets-v12/static/geojson(${encodeURIComponent(routeGeoJSON)})/auto/400x220@2x?padding=40&access_token=${MAPBOX_TOKEN}`;
}

export function RunCard({ record, units, areaName, onPress }: Props) {
  const mapUrl = buildStaticMapUrl(record.routeCoordinates);
  const streets = record.coloredSegmentIds?.length ?? 0;
  // Runs saved by older versions only know how many streets they completed.
  const paintedLabel = record.paintedM !== undefined
    ? (record.paintedM >= 1 ? `+${formatStreetLength(record.paintedM, units)} new` : null)
    : (streets > 0 ? `${streets} street${streets !== 1 ? 's' : ''}` : null);

  return (
    <TouchableOpacity style={styles.card} onPress={onPress} activeOpacity={0.92} testID="run-card">
      <Image
        source={mapUrl ? { uri: mapUrl } : undefined}
        style={styles.map}
        resizeMode="cover"
      />
      <View style={styles.overlay}>
        <View style={styles.gradientFill} />
        <View style={styles.topRow}>
          <View style={styles.nameRow}>
            <Text style={styles.name} numberOfLines={1}>{record.name}</Text>
            {paintedLabel && (
              <View style={styles.streetsBadge}>
                <Text style={styles.streetsBadgeText}>{paintedLabel}</Text>
              </View>
            )}
          </View>
          <Text style={styles.date} numberOfLines={1}>
            {formatDate(record.date)}{areaName ? ` · ${areaName}` : ''}
          </Text>
        </View>
        <View style={styles.statsRow}>
          <View style={styles.stat}>
            <Text style={styles.statValue}>{formatDistance(record.distanceKm, units)}</Text>
            <Text style={styles.statLabel}>{distanceUnit(units)}</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.stat}>
            <Text style={styles.statValue}>{formatDuration(record.elapsedSeconds)}</Text>
            <Text style={styles.statLabel}>time</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.stat}>
            <Text style={styles.statValue}>{formatPace(record.distanceKm, record.elapsedSeconds, units)}</Text>
            <Text style={styles.statLabel}>{paceUnit(units)}</Text>
          </View>
        </View>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: {
    height: 200,
    borderRadius: 20,
    overflow: 'hidden',
    marginHorizontal: 16,
    marginBottom: 14,
    backgroundColor: '#A7F3D0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 10,
    elevation: 5,
  },
  map: {
    ...StyleSheet.absoluteFillObject,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'flex-end',
    padding: 16,
    gap: 10,
  },
  topRow: {
    gap: 2,
  },
  name: {
    flexShrink: 1,
    fontSize: 17,
    fontWeight: '700',
    color: '#fff',
    textShadowColor: 'rgba(0,0,0,0.4)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  date: {
    fontSize: 12,
    color: 'rgba(255,255,255,0.85)',
    fontWeight: '500',
  },
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  stat: {
    flex: 1,
    alignItems: 'center',
    gap: 1,
  },
  statDivider: {
    width: 1,
    height: 28,
    backgroundColor: 'rgba(255,255,255,0.3)',
  },
  statValue: {
    fontSize: 17,
    fontWeight: '700',
    color: '#fff',
    textShadowColor: 'rgba(0,0,0,0.3)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  statLabel: {
    fontSize: 10,
    color: 'rgba(255,255,255,0.8)',
    letterSpacing: 0.5,
    fontWeight: '500',
  },
  // Dark band behind the text only, so the upper part of the route map stays clear.
  gradientFill: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 118,
    backgroundColor: 'rgba(0,0,0,0.62)',
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  streetsBadge: {
    backgroundColor: 'rgba(16,185,129,0.92)',
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  streetsBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#fff',
  },
});

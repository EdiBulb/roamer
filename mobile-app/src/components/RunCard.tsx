import { Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { MAPBOX_TOKEN } from '../constants';
import { Coordinate, RunRecord } from '../types';
import { Units, distanceUnit, formatDistance, formatDuration, formatPace, paceUnit } from '../utils/format';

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
export function buildStaticMapUrl(coordinates: Coordinate[]): string | null {
  if (!coordinates || coordinates.length < 2) return null;
  const sampled = sampleCoords(coordinates, 50);
  const routeGeoJSON = `{"type":"Feature","properties":{"stroke":"#4CAF50","stroke-width":3},"geometry":{"type":"LineString","coordinates":[${coordsToStr(sampled)}]}}`;
  return `https://api.mapbox.com/styles/v1/mapbox/streets-v12/static/geojson(${encodeURIComponent(routeGeoJSON)})/auto/400x220@2x?padding=40&access_token=${MAPBOX_TOKEN}`;
}

export function RunCard({ record, units, areaName, onPress }: Props) {
  const mapUrl = buildStaticMapUrl(record.routeCoordinates);
  const painted = record.coloredSegmentIds?.length ?? 0;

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
            {painted > 0 && (
              <View style={styles.streetsBadge}>
                <Text style={styles.streetsBadgeText}>{painted} street{painted !== 1 ? 's' : ''}</Text>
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
    backgroundColor: '#C8E6C9',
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
    backgroundColor: 'rgba(76,175,80,0.9)',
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

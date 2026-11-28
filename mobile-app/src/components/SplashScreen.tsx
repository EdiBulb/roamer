import { useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';

interface Props {
  onFinish: () => void;
}

// About 1.1 s in all. The splash is shown on every launch, so it must not stand between the
// user and the Start button for long (it used to take 2.6 s).
const FADE_IN_MS = 300;
const HOLD_MS = 500;
const FADE_OUT_MS = 300;
export const SPLASH_DURATION_MS = FADE_IN_MS + HOLD_MS + FADE_OUT_MS;

export function SplashScreen({ onFinish }: Props) {
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.sequence([
      Animated.timing(opacity, { toValue: 1, duration: FADE_IN_MS, useNativeDriver: true }),
      Animated.delay(HOLD_MS),
      Animated.timing(opacity, { toValue: 0, duration: FADE_OUT_MS, useNativeDriver: true }),
    ]).start(() => onFinish());
  }, []);

  return (
    <View style={styles.container}>
      <Animated.View style={[styles.content, { opacity }]}>
        <Text style={styles.logo}>Roamer</Text>
        <View style={styles.line} />
        <Text style={styles.tagline}>Run somewhere new.</Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0D1B2A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    alignItems: 'center',
    gap: 16,
  },
  logo: {
    fontSize: 42,
    fontWeight: '800',
    color: '#FFFFFF',
    letterSpacing: -1,
  },
  line: {
    width: 40,
    height: 3,
    backgroundColor: '#4CAF50',
    borderRadius: 2,
  },
  tagline: {
    fontSize: 16,
    color: '#888',
    letterSpacing: 0.5,
  },
});

import * as Sentry from '@sentry/react-native';
// This import must happen before any component mounts so that TaskManager.defineTask
// runs at module load time and the background location task is registered with the OS.
import './src/services/bgTracking';
import { NavigationContainer } from '@react-navigation/native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SplashScreen } from './src/components/SplashScreen';
import { OnboardingScreen } from './src/screens/OnboardingScreen';
import { useState, useEffect } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { AppNavigator } from './src/navigation/AppNavigator';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { onReplayIntro } from './src/utils/introReplay';

Sentry.init({
  dsn: process.env.EXPO_PUBLIC_SENTRY_DSN,
  environment: __DEV__ ? 'development' : 'production',
});

const ONBOARDING_KEY = 'onboardingCompleted';

export default function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [ready, setReady] = useState(false);
  // "See the intro again" from Settings. Shown on top of the app instead of in place of it,
  // so the tabs (and a run in progress) stay exactly as they are underneath.
  const [replayingIntro, setReplayingIntro] = useState(false);
  useEffect(() => onReplayIntro(() => setReplayingIntro(true)), []);
  // The back button closes the replayed intro instead of leaving the app.
  useEffect(() => {
    if (!replayingIntro) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setReplayingIntro(false);
      return true;
    });
    return () => sub.remove();
  }, [replayingIntro]);

  useEffect(() => {
    async function init() {
      const onboarding = await AsyncStorage.getItem(ONBOARDING_KEY);
      if (!onboarding) setShowOnboarding(true);
      setReady(true);
    }
    init();
  }, []);

  async function handleOnboardingFinish() {
    await AsyncStorage.setItem(ONBOARDING_KEY, 'true');
    setShowOnboarding(false);
  }

  if (showSplash) {
    return (
      <>
        <StatusBar style="light" />
        <SplashScreen onFinish={() => setShowSplash(false)} />
      </>
    );
  }

  if (!ready) return null;

  return (
    <SafeAreaProvider>
      {/* Onboarding is dark, the app itself is light — the status bar icons have to follow,
          or the clock and battery end up white on a white screen. */}
      <StatusBar style={showOnboarding || replayingIntro ? 'light' : 'dark'} />
      {showOnboarding ? (
        <OnboardingScreen onFinish={handleOnboardingFinish} />
      ) : (
        <>
          <NavigationContainer>
            <AppNavigator />
          </NavigationContainer>
          {replayingIntro && (
            <View style={styles.introOverlay} testID="intro-replay">
              <OnboardingScreen onFinish={() => setReplayingIntro(false)} />
            </View>
          )}
        </>
      )}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  introOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 10, elevation: 10 },
});

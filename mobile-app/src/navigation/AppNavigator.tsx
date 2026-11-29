import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { HomeScreen } from '../screens/HomeScreen';
import { RunScreen } from '../screens/RunScreen';
import { CalendarScreen } from '../screens/CalendarScreen';
import { BRAND, NAVY } from '../constants';

const Tab = createBottomTabNavigator();

type IconName = keyof typeof Ionicons.glyphMap;

// One icon set for all three tabs: filled when selected, outlined otherwise.
function tabIcon(filled: IconName, outline: IconName) {
  return ({ focused, color }: { focused: boolean; color: string }) => (
    <Ionicons name={focused ? filled : outline} size={24} color={color} />
  );
}

export function AppNavigator() {
  const insets = useSafeAreaInsets();

  return (
    <Tab.Navigator
      // The app opens on Run (the map and Start), not on the history list — which is empty
      // for a new user and not what a runner opens the app for.
      initialRouteName="Run"
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: '#fff',
          borderTopColor: '#E0E0E0',
          height: 58 + insets.bottom,
          paddingBottom: insets.bottom + 4,
          paddingTop: 6,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '700',
        },
        tabBarActiveTintColor: BRAND,
        tabBarInactiveTintColor: NAVY + '99',
      }}
    >
      <Tab.Screen
        name="Home"
        component={HomeScreen}
        options={{
          tabBarLabel: 'History',
          tabBarButtonTestID: 'tab-history',
          tabBarIcon: tabIcon('time', 'time-outline'),
        }}
      />
      <Tab.Screen
        name="Run"
        component={RunScreen}
        options={{
          tabBarLabel: 'Run',
          tabBarButtonTestID: 'tab-run',
          tabBarIcon: tabIcon('footsteps', 'footsteps-outline'),
        }}
      />
      <Tab.Screen
        name="Calendar"
        component={CalendarScreen}
        options={{
          tabBarLabel: 'Stats',
          tabBarButtonTestID: 'tab-stats',
          tabBarIcon: tabIcon('stats-chart', 'stats-chart-outline'),
        }}
      />
    </Tab.Navigator>
  );
}

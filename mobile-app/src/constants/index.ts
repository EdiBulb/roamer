// Public access token loaded from EXPO_PUBLIC_MAPBOX_TOKEN in .env (never commit the actual token)
export const MAPBOX_TOKEN = process.env.EXPO_PUBLIC_MAPBOX_TOKEN ?? '';

export const DEFAULT_ZOOM = 14;

// Brand colours — the same emerald and navy as the onboarding, splash screen and app icon.
export const BRAND = '#10B981';       // buttons, painted streets, progress
export const BRAND_DARK = '#047857';  // green text on white (darker for contrast)
export const NAVY = '#0D1B2A';        // dark buttons and accents

// Route classification colors
export const COLOR_NEW = '#FF6B6B';      // New territory (pink)
export const COLOR_OVERLAP = '#047857';  // Revisited streets (dark emerald)
export const COLOR_OUTSIDE = '#42A5F5';  // Outside area boundary (blue)
export const COLOR_EXPLORED = '#6EE7B7'; // Previously explored streets (light green)

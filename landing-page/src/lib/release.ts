// The Android build the site offers. Updated by mobile-app/scripts/release-apk.mjs each time a
// new APK is published — edit by hand only to fix a mistake.
export const RELEASE = {
  version: "1.0.0",
  build: 1,
  date: "2026-12-11",
  sizeMB: 192,
  minAndroid: "7.0",
};

// GitHub serves the newest release's file at this address, so the link never has to change.
export const APK_URL = "https://github.com/EdiBulb/roamer/releases/latest/download/roamer.apk";

export const SITE_URL = "https://roamer-khaki.vercel.app";

// Shown for questions and bug reports. Set in .env.local and in the Vercel project's settings;
// when it is missing the contact lines are simply left out.
export const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "";

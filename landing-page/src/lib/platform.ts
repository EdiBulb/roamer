"use client";

import { useSyncExternalStore } from "react";

export type Platform = "android" | "ios" | "desktop";

export interface Visitor {
  platform: Platform;
  // Opened inside another app (KakaoTalk, Instagram, …). Those browsers often refuse to
  // download an APK, so the visitor is offered a way out to their real browser.
  inApp: "kakao" | "other" | null;
}

function detect(ua: string): Visitor {
  const platform: Platform = /android/i.test(ua)
    ? "android"
    : /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && "ontouchend" in document)
      ? "ios"
      : "desktop";
  const inApp = /kakaotalk/i.test(ua)
    ? "kakao"
    : /instagram|fban|fbav|line\/|naver\(inapp|; wv\)/i.test(ua)
      ? "other"
      : null;
  return { platform, inApp };
}

// Worked out once: the browser does not change while the page is open.
let cached: Visitor | null = null;
const noSubscription = () => () => {};

// null on the server and during the first render (the server cannot know).
export function useVisitor(): Visitor | null {
  return useSyncExternalStore(
    noSubscription,
    () => (cached ??= detect(navigator.userAgent)),
    () => null,
  );
}

// A link that leaves the in-app browser for the phone's own one.
export function externalBrowserUrl(visitor: Visitor, url: string): string | null {
  if (visitor.inApp === "kakao") return `kakaotalk://web/openExternal?url=${encodeURIComponent(url)}`;
  if (visitor.inApp === "other" && visitor.platform === "android") {
    const u = new URL(url);
    return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=com.android.chrome;end`;
  }
  return null;
}

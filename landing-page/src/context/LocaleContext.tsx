"use client";

import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { Locale, translations } from "@/lib/translations";

type T = (typeof translations)["en"];
const LOCALES: Locale[] = ["en", "ko"];

interface LocaleContextValue {
  locale: Locale;
  t: T;
  toggleLocale: () => void;
}

const LocaleContext = createContext<LocaleContextValue | null>(null);
const STORAGE_KEY = "roamer-locale";
const CHANGED = "roamer-locale-changed";

// The visitor's earlier choice, or else the language of their browser.
function readLocale(): Locale {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === "en" || saved === "ko") return saved;
  return navigator.language.toLowerCase().startsWith("ko") ? "ko" : "en";
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGED, onChange);
  return () => window.removeEventListener(CHANGED, onChange);
}

export function LocaleProvider({ children }: { children: React.ReactNode }) {
  const locale = useSyncExternalStore(subscribe, readLocale, () => "en" as Locale);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  function toggleLocale() {
    localStorage.setItem(STORAGE_KEY, locale === "en" ? "ko" : "en");
    window.dispatchEvent(new Event(CHANGED));
  }

  return (
    <LocaleContext.Provider value={{ locale, t: translations[locale] as T, toggleLocale }}>
      {children}
    </LocaleContext.Provider>
  );
}

export function useLocale() {
  const ctx = useContext(LocaleContext);
  if (!ctx) throw new Error("useLocale must be used inside LocaleProvider");
  return ctx;
}

// Visible text, in both languages at once: the two are stacked in the same spot and only the
// current one is shown. The spot is as big as the longer of the two, so switching language
// (or the page switching to Korean right after it loads) never moves anything on the page.
// Use `t` from useLocale() only for things that take no space, like placeholders and links.
export function Tr({ t: pick, className = "" }: { t: (t: T, locale: Locale) => React.ReactNode; className?: string }) {
  const { locale } = useLocale();
  return (
    <span className={`grid ${className}`}>
      {LOCALES.map((l) => (
        <span
          key={l}
          lang={l}
          aria-hidden={l !== locale}
          className={l === locale ? "" : "invisible select-none"}
          style={{ gridArea: "1 / 1" }}
        >
          {pick(translations[l] as T, l)}
        </span>
      ))}
    </span>
  );
}

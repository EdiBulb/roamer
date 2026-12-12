"use client";

import { motion } from "framer-motion";
import { Tr } from "@/context/LocaleContext";
import { APK_URL, RELEASE } from "@/lib/release";
import { externalBrowserUrl, useVisitor } from "@/lib/platform";
import { DownloadButton } from "./DownloadButton";
import { PhoneVideo } from "./PhoneVideo";

const DEMO_URL = "https://youtube.com/shorts/voI3zFbGugE";

export function Hero() {
  const visitor = useVisitor();
  const escape = visitor && visitor.platform !== "ios" ? externalBrowserUrl(visitor, window.location.href) : null;
  const button = "inline-block rounded-full bg-brand px-6 py-3 font-display font-bold text-navy hover:bg-brand-light";

  return (
    <section className="street-grid relative overflow-hidden px-5 pb-20" style={{ paddingTop: "calc(env(safe-area-inset-top) + 8rem)" }}>
      <div className="pointer-events-none absolute left-1/2 top-24 h-[520px] w-[520px] -translate-x-1/2 rounded-full bg-brand/15 blur-3xl" />

      <div className="relative mx-auto grid max-w-6xl items-center gap-14 lg:grid-cols-[1.15fr_1fr]">
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }}>
          <span className="mb-6 inline-block rounded-full border border-brand/30 bg-brand/10 px-4 py-1.5 text-sm font-semibold text-brand-light">
            <Tr t={(t) => t.hero.badge} className="justify-items-center" />
          </span>
          <h1 className="mb-6 font-display text-5xl font-bold leading-[1.05] tracking-tight sm:text-6xl">
            <Tr
              t={(t) => (
                <>
                  {t.hero.titleLine1} <span className="text-brand">{t.hero.titleHighlight}</span>
                </>
              )}
            />
          </h1>
          <p className="mb-9 max-w-xl text-lg leading-relaxed text-muted">
            <Tr t={(t) => t.hero.subtitle} />
          </p>

          {visitor?.platform === "ios" ? (
            <div className="max-w-md rounded-2xl border border-white/10 bg-white/[0.04] p-5">
              <p className="mb-1 font-display text-lg font-bold"><Tr t={(t) => t.hero.iosTitle} /></p>
              <p className="mb-4 text-sm leading-relaxed text-muted"><Tr t={(t) => t.hero.iosBody} /></p>
              <a href="#notify" className={button}><Tr t={(t) => t.hero.iosCta} className="justify-items-center" /></a>
              <a href={APK_URL} className="mt-4 block text-sm text-faint underline underline-offset-4 hover:text-muted">
                <Tr t={(t) => t.hero.iosAndroidLink} />
              </a>
            </div>
          ) : escape ? (
            <div className="max-w-md rounded-2xl border border-brand/30 bg-brand/10 p-5">
              <p className="mb-1 font-display text-lg font-bold"><Tr t={(t) => t.hero.inAppTitle} /></p>
              <p className="mb-4 text-sm leading-relaxed text-muted"><Tr t={(t) => t.hero.inAppBody} /></p>
              <a href={escape} className={button}><Tr t={(t) => t.hero.inAppButton} className="justify-items-center" /></a>
            </div>
          ) : (
            <div>
              <DownloadButton label={<Tr t={(t) => t.hero.download} className="justify-items-center" />} />
              <p className="mt-3 text-sm text-faint"><Tr t={(t) => t.hero.meta(RELEASE)} /></p>
              {visitor?.platform === "desktop" && (
                <p className="mt-2 text-sm text-muted"><Tr t={(t) => t.hero.desktopHint} /></p>
              )}
            </div>
          )}

          <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <a href="#install" className="text-brand-light underline-offset-4 hover:underline">
              <Tr t={(t) => `${t.hero.howToInstall} →`} />
            </a>
            <a href={DEMO_URL} target="_blank" rel="noopener noreferrer" className="text-muted underline-offset-4 hover:text-ink hover:underline">
              <Tr t={(t) => `▶ ${t.hero.demo}`} />
            </a>
          </div>

          <ul className="mt-10 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex items-center gap-2">
                <span className="text-brand">✓</span>
                <Tr t={(t) => t.hero.trust[i]} />
              </li>
            ))}
          </ul>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.15 }}
          className="mx-auto w-full max-w-[280px]"
        >
          <PhoneVideo src="/videos/demo_Color Your Streets.mp4" poster="/images/color-your-streets.jpg" />
        </motion.div>
      </div>
    </section>
  );
}

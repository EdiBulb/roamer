"use client";

import { Tr } from "@/context/LocaleContext";
import { RELEASE } from "@/lib/release";
import { translations } from "@/lib/translations";
import { DownloadButton } from "./DownloadButton";
import { Reveal } from "./Reveal";

const STEPS = translations.en.install.steps.map((_, i) => i);

export function InstallGuide() {
  return (
    <section id="install" className="street-grid px-5 py-24">
      <div className="mx-auto max-w-3xl">
        <Reveal>
          <p className="mb-3 text-sm font-semibold uppercase tracking-widest text-brand"><Tr t={(t) => t.install.label} /></p>
          <h2 className="mb-5 font-display text-4xl font-bold tracking-tight sm:text-5xl"><Tr t={(t) => t.install.heading} /></h2>
          <p className="mb-12 leading-relaxed text-muted"><Tr t={(t) => t.install.intro} /></p>
        </Reveal>

        <ol className="space-y-4">
          {STEPS.map((i) => (
            <Reveal key={i} delay={i * 0.05}>
              <li className="flex gap-5 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand font-display font-bold text-navy">
                  {i + 1}
                </span>
                <div>
                  <h3 className="mb-1 font-display text-lg font-bold"><Tr t={(t) => t.install.steps[i].title} /></h3>
                  <p className="text-sm leading-relaxed text-muted"><Tr t={(t) => t.install.steps[i].body} /></p>
                </div>
              </li>
            </Reveal>
          ))}
        </ol>

        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <Reveal className="h-full">
            <div className="h-full rounded-2xl border border-brand/30 bg-brand/10 p-5">
              <h3 className="mb-2 font-display font-bold text-brand-light"><Tr t={(t) => t.install.batteryTitle} /></h3>
              <p className="text-sm leading-relaxed text-muted"><Tr t={(t) => t.install.batteryBody} /></p>
            </div>
          </Reveal>
          <Reveal className="h-full" delay={0.05}>
            <div className="h-full rounded-2xl border border-white/10 bg-white/[0.03] p-5">
              <h3 className="mb-2 font-display font-bold"><Tr t={(t) => t.install.updateTitle} /></h3>
              <p className="text-sm leading-relaxed text-muted"><Tr t={(t) => t.install.updateBody} /></p>
            </div>
          </Reveal>
        </div>

        <Reveal className="mt-12 text-center">
          <DownloadButton label={<Tr t={(t) => t.hero.download} className="justify-items-center" />} />
          <p className="mt-3 text-sm text-faint"><Tr t={(t) => t.hero.meta(RELEASE)} className="justify-items-center" /></p>
        </Reveal>
      </div>
    </section>
  );
}

"use client";

import { Tr } from "@/context/LocaleContext";
import { translations } from "@/lib/translations";
import { PhoneVideo } from "./PhoneVideo";
import { Reveal } from "./Reveal";

const DEMOS = ["Create Your Area", "Color Your Streets", "Conquer Your Area", "Merge Your Area"].map((name) => ({
  video: `/videos/demo_${name}.mp4`,
  poster: `/images/${name.toLowerCase().replace(/ /g, "-")}.jpg`,
}));
const EXTRAS = translations.en.features.extras.map((_, i) => i);

export function Features() {
  return (
    <section id="features" className="bg-navy-deep px-5 py-24">
      <div className="mx-auto max-w-6xl">
        <Reveal>
          <p className="mb-3 text-sm font-semibold uppercase tracking-widest text-brand"><Tr t={(t) => t.features.label} /></p>
          <h2 className="mb-14 font-display text-4xl font-bold tracking-tight sm:text-5xl"><Tr t={(t) => t.features.heading} /></h2>
        </Reveal>

        <div className="grid grid-cols-2 gap-x-5 gap-y-10 lg:grid-cols-4">
          {DEMOS.map((demo, i) => (
            <Reveal key={demo.video} delay={i * 0.08}>
              <PhoneVideo src={demo.video} poster={demo.poster} className="mx-auto mb-5 max-w-[200px]" />
              <p className="mb-1 font-display text-sm font-semibold text-brand">0{i + 1}</p>
              <h3 className="mb-2 font-display text-lg font-bold"><Tr t={(t) => t.features.items[i].title} /></h3>
              <p className="text-sm leading-relaxed text-muted"><Tr t={(t) => t.features.items[i].body} /></p>
            </Reveal>
          ))}
        </div>

        <Reveal className="mt-14 flex flex-wrap items-center gap-2">
          <span className="mr-2 text-sm text-faint"><Tr t={(t) => t.features.extrasLabel} /></span>
          {EXTRAS.map((i) => (
            <span key={i} className="rounded-full border border-white/10 px-3 py-1.5 text-sm text-muted">
              <Tr t={(t) => t.features.extras[i]} className="justify-items-center" />
            </span>
          ))}
        </Reveal>
      </div>
    </section>
  );
}

"use client";

import { LocaleProvider, Tr } from "@/context/LocaleContext";
import { CONTACT_EMAIL } from "@/lib/release";
import { PRIVACY_UPDATED, privacy } from "@/lib/privacy";
import { Footer } from "./Footer";
import { Nav } from "./Nav";

// Both languages have the same sections, paragraphs and items in the same order.
const SECTIONS = privacy.en.sections;

function Policy() {
  return (
    <main className="px-5 pb-24" style={{ paddingTop: "calc(env(safe-area-inset-top) + 7rem)" }}>
      <article className="mx-auto max-w-3xl">
        <h1 className="mb-2 font-display text-4xl font-bold tracking-tight sm:text-5xl">
          <Tr t={(_, l) => privacy[l].title} />
        </h1>
        <p className="mb-10 text-sm text-faint">
          <Tr t={(_, l) => `${privacy[l].updated}: ${PRIVACY_UPDATED}`} />
        </p>
        <p className="mb-12 text-lg leading-relaxed text-muted">
          <Tr t={(_, l) => privacy[l].intro} />
        </p>

        {SECTIONS.map((section, s) => (
          <section key={s} className="mb-10">
            <h2 className="mb-4 font-display text-2xl font-bold">
              <Tr t={(_, l) => privacy[l].sections[s].title} />
            </h2>
            {section.paragraphs?.map((_, p) => (
              <p key={p} className="mb-3 leading-relaxed text-muted">
                <Tr t={(_, l) => privacy[l].sections[s].paragraphs?.[p]} />
              </p>
            ))}
            {section.items && (
              <ul className="space-y-4">
                {section.items.map((_, i) => (
                  <li key={i} className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                    <p className="mb-1 font-display font-bold text-brand-light">
                      <Tr t={(_, l) => privacy[l].sections[s].items?.[i].name} />
                    </p>
                    <p className="text-sm leading-relaxed text-muted">
                      <Tr t={(_, l) => privacy[l].sections[s].items?.[i].body} />
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}

        {CONTACT_EMAIL && (
          <p className="leading-relaxed text-muted">
            <Tr
              t={(_, l) => (
                <>
                  {privacy[l].contact}{" "}
                  <a href={`mailto:${CONTACT_EMAIL}`} className="text-brand-light underline underline-offset-4">
                    {CONTACT_EMAIL}
                  </a>
                </>
              )}
            />
          </p>
        )}
      </article>
    </main>
  );
}

export function PrivacyPolicy() {
  return (
    <LocaleProvider>
      <Nav home={false} />
      <Policy />
      <Footer />
    </LocaleProvider>
  );
}

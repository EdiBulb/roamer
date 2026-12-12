"use client";

import { Tr } from "@/context/LocaleContext";
import { CONTACT_EMAIL } from "@/lib/release";
import { translations } from "@/lib/translations";
import { Reveal } from "./Reveal";

const ITEMS = translations.en.faq.items.map((_, i) => i);
const LAST = ITEMS.length - 1;

export function Faq() {
  return (
    <section id="faq" className="bg-navy-deep px-5 py-24">
      <div className="mx-auto max-w-3xl">
        <Reveal>
          <p className="mb-3 text-sm font-semibold uppercase tracking-widest text-brand"><Tr t={(t) => t.faq.label} /></p>
          <h2 className="mb-10 font-display text-4xl font-bold tracking-tight sm:text-5xl"><Tr t={(t) => t.faq.heading} /></h2>
        </Reveal>
        <div className="divide-y divide-white/10 border-y border-white/10">
          {ITEMS.map((i) => (
            <details key={i} className="group py-5">
              <summary className="flex cursor-pointer items-center justify-between gap-4 font-display text-lg font-semibold">
                <Tr t={(t) => t.faq.items[i].q} />
                <span className="text-brand transition-transform group-open:rotate-45">+</span>
              </summary>
              <p className="mt-3 leading-relaxed text-muted">
                <Tr
                  t={(t) => (
                    <>
                      {t.faq.items[i].a}
                      {/* The last question is the bug report one: it ends with where to send it. */}
                      {i === LAST && CONTACT_EMAIL && (
                        <>
                          {" "}
                          {t.faq.contactPrefix}:{" "}
                          <a href={`mailto:${CONTACT_EMAIL}`} className="text-brand-light underline underline-offset-4">
                            {CONTACT_EMAIL}
                          </a>
                        </>
                      )}
                    </>
                  )}
                />
              </p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

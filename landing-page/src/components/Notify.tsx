"use client";

import { useState } from "react";
import { Tr, useLocale } from "@/context/LocaleContext";
import { Reveal } from "./Reveal";

// Email sign-up for the iPhone version (saved by /api/waitlist).
export function Notify() {
  const { t } = useLocale();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email) return;
    setStatus("loading");
    try {
      const res = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, name }),
      });
      if (!res.ok) throw new Error();
      setStatus("success");
      setEmail("");
      setName("");
    } catch {
      setStatus("error");
    }
  }

  const input =
    "w-full rounded-xl border border-white/10 bg-white/[0.04] px-5 py-4 text-ink placeholder-faint outline-none transition-colors focus:border-brand";

  return (
    <section id="notify" className="street-grid px-5 py-24">
      <Reveal className="mx-auto max-w-xl text-center">
        <p className="mb-3 text-sm font-semibold uppercase tracking-widest text-brand"><Tr t={(t) => t.notify.label} className="justify-items-center" /></p>
        <h2 className="mb-4 font-display text-4xl font-bold tracking-tight"><Tr t={(t) => t.notify.heading} className="justify-items-center" /></h2>
        <p className="mb-10 leading-relaxed text-muted"><Tr t={(t) => t.notify.body} className="justify-items-center" /></p>

        {status === "success" ? (
          <div className="rounded-2xl border border-brand/30 bg-brand/10 p-8">
            <p className="mb-2 font-display text-xl font-bold text-brand-light"><Tr t={(t) => t.notify.successTitle} className="justify-items-center" /></p>
            <p className="text-sm text-muted"><Tr t={(t) => t.notify.successBody} className="justify-items-center" /></p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-3">
            <input
              type="text"
              placeholder={t.notify.namePlaceholder}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={input}
            />
            <input
              type="email"
              placeholder={t.notify.emailPlaceholder}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className={input}
            />
            <button
              type="submit"
              disabled={status === "loading"}
              className="w-full rounded-xl bg-brand px-8 py-4 font-display font-bold text-navy transition-colors hover:bg-brand-light disabled:opacity-50"
            >
              <Tr t={(t) => (status === "loading" ? t.notify.submitting : t.notify.submit)} className="justify-items-center" />
            </button>
            {status === "error" && <p className="text-sm text-red-400"><Tr t={(t) => t.notify.error} className="justify-items-center" /></p>}
          </form>
        )}
      </Reveal>
    </section>
  );
}

"use client";

import Image from "next/image";
import Link from "next/link";
import { Tr } from "@/context/LocaleContext";
import { CONTACT_EMAIL } from "@/lib/release";

export function Footer() {
  return (
    <footer className="border-t border-white/5 bg-navy-deep px-5 py-10" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 2.5rem)" }}>
      <div className="mx-auto flex max-w-6xl flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <Image src="/images/roamer-icon.png" alt="" width={28} height={28} className="rounded-md" />
          <div>
            <p className="font-display font-bold">Roamer</p>
            <p className="text-xs text-faint"><Tr t={(t) => t.footer.tagline} /></p>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
          <Link href="/privacy" className="hover:text-ink">
            <Tr t={(t) => t.footer.privacy} />
          </Link>
          {CONTACT_EMAIL && (
            <a href={`mailto:${CONTACT_EMAIL}`} className="hover:text-ink">
              <Tr t={(t) => t.footer.contact} />
            </a>
          )}
          <span className="text-faint">© {new Date().getFullYear()} Roamer</span>
        </div>
      </div>
    </footer>
  );
}

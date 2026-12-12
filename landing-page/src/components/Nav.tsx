"use client";

import Image from "next/image";
import Link from "next/link";
import { Tr, useLocale } from "@/context/LocaleContext";
import { DownloadButton } from "./DownloadButton";

export function Nav({ home = true }: { home?: boolean }) {
  const { toggleLocale } = useLocale();
  const link = (hash: string) => (home ? hash : `/${hash}`);
  const item = "hidden px-3 py-2 text-sm text-muted hover:text-ink md:block";

  return (
    <nav
      className="fixed inset-x-0 top-0 z-50 border-b border-white/5 bg-navy/85 backdrop-blur"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
        <Link href="/" className="flex items-center gap-2.5">
          <Image src="/images/roamer-icon.png" alt="" width={32} height={32} className="rounded-lg" />
          <span className="font-display text-lg font-bold tracking-tight">Roamer</span>
        </Link>
        <div className="flex items-center gap-1 sm:gap-2">
          <a href={link("#features")} className={item}>
            <Tr t={(t) => t.nav.features} className="justify-items-center" />
          </a>
          <a href={link("#install")} className={item}>
            <Tr t={(t) => t.nav.install} className="justify-items-center" />
          </a>
          <a href={link("#faq")} className={item}>
            <Tr t={(t) => t.nav.faq} className="justify-items-center" />
          </a>
          <button onClick={toggleLocale} className="rounded-full px-3 py-2 text-sm text-muted transition-colors hover:text-ink">
            <Tr t={(t) => t.nav.langToggle} className="justify-items-center" />
          </button>
          <div className="hidden sm:block">
            <DownloadButton label={<Tr t={(t) => t.nav.download} className="justify-items-center" />} size="sm" />
          </div>
        </div>
      </div>
    </nav>
  );
}

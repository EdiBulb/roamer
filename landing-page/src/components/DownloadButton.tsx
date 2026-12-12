"use client";

import { APK_URL } from "@/lib/release";

function AndroidIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="h-5 w-5 shrink-0 fill-current">
      <path d="M17.6 9.48l1.84-3.18a.38.38 0 0 0-.66-.38l-1.87 3.22A11.4 11.4 0 0 0 12 8.1c-1.77 0-3.43.38-4.91 1.04L5.22 5.92a.38.38 0 0 0-.66.38l1.84 3.18C3.2 11.2 1.03 14.47.7 18.3h22.6c-.33-3.83-2.5-7.1-5.7-8.82zM7 15.25a1.05 1.05 0 1 1 0-2.1 1.05 1.05 0 0 1 0 2.1zm10 0a1.05 1.05 0 1 1 0-2.1 1.05 1.05 0 0 1 0 2.1z" />
    </svg>
  );
}

export function DownloadButton({ label, size = "lg" }: { label: React.ReactNode; size?: "lg" | "sm" }) {
  const sizing = size === "lg" ? "px-8 py-4 text-base gap-3" : "px-4 py-2 text-sm gap-2";
  return (
    <a
      href={APK_URL}
      className={`inline-flex items-center justify-center rounded-full bg-brand font-display font-bold text-navy shadow-lg shadow-brand/30 transition-colors hover:bg-brand-light ${sizing}`}
    >
      <AndroidIcon />
      {label}
    </a>
  );
}

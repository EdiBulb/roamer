import type { Metadata, Viewport } from "next";
import { Manrope, Space_Grotesk } from "next/font/google";
import { SITE_URL } from "@/lib/release";
import "./globals.css";

const display = Space_Grotesk({ subsets: ["latin"], weight: ["500", "600", "700"], variable: "--font-display" });
const body = Manrope({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-body" });

export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: "#0D1B2A",
};

const description =
  "Draw an area on the map and go for a run. The streets you run light up. Free for Android, no account needed.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: "Roamer: How many streets have you discovered?",
  description,
  openGraph: {
    title: "Roamer: How many streets have you discovered?",
    description,
    type: "website",
    images: [{ url: "/images/roamer-icon.png", width: 256, height: 256 }],
  },
  twitter: { card: "summary" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable} scroll-smooth`}>
      <body className="bg-navy text-ink antialiased">{children}</body>
    </html>
  );
}

"use client";

import { LocaleProvider } from "@/context/LocaleContext";
import { Nav } from "./Nav";
import { Hero } from "./Hero";
import { Features } from "./Features";
import { InstallGuide } from "./InstallGuide";
import { Faq } from "./Faq";
import { Notify } from "./Notify";
import { Footer } from "./Footer";

export function ClientWrapper() {
  return (
    <LocaleProvider>
      <Nav />
      <main>
        <Hero />
        <Features />
        <InstallGuide />
        <Faq />
        <Notify />
      </main>
      <Footer />
    </LocaleProvider>
  );
}

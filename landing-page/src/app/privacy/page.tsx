import type { Metadata } from "next";
import { PrivacyPolicy } from "@/components/PrivacyPolicy";

export const metadata: Metadata = {
  title: "Privacy | Roamer",
  description: "What Roamer keeps on your phone, and the few things that leave it.",
};

export default function Page() {
  return <PrivacyPolicy />;
}

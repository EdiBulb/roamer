"use client";

import { useEffect, useRef } from "react";

// A screen recording of the app inside a simple phone outline. It loads and plays only while
// on screen (the four demo videos are some 20 MB together), and shows a still frame until then —
// or for good, in browsers that cannot play the recording.
export function PhoneVideo({ src, poster, className = "" }: { src: string; poster: string; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) video.play().catch(() => {});
        else video.pause();
      },
      { threshold: 0.25 },
    );
    observer.observe(video);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={`rounded-[34px] border border-white/10 bg-navy-deep p-2 shadow-2xl shadow-brand/20 ${className}`}>
      <video
        ref={ref}
        src={src}
        poster={poster}
        loop
        muted
        playsInline
        preload="none"
        className="aspect-[9/19] w-full rounded-[26px] object-cover"
      />
    </div>
  );
}

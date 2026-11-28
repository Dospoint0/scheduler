import { useEffect, useRef } from "react";
import { maxScrollSeconds } from "@/assets/videos/background.json";
import { observePageScroll } from "@/lib/scroll";

const sources = Object.values(import.meta.glob<string>(
  "../assets/videos/herovideo.{webm,mp4,m4v,mov,ogv,ogg}",
  { eager: true, import: "default", query: "?url&no-inline" }
));

export function ScrollBackground() {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;

    let lastTarget: number | undefined;
    const scroll = observePageScroll(reducedMotion => {
      // Finish decoding the outstanding seek before requesting the newest position.
      if (!Number.isFinite(video.duration) || !video.duration || video.seeking) return;
      const page = document.scrollingElement ?? document.documentElement;
      const distance = page.scrollHeight - page.clientHeight;
      const fraction = distance > 0 ? Math.min(1, Math.max(0, page.scrollTop / distance)) : 0;
      const scrollDuration = Math.max(0, Math.min(video.duration, maxScrollSeconds));
      // Keep the bottom of the page inside the final frame of the selected interval.
      const lastTime = Math.max(0, scrollDuration - 0.000001);
      const target = reducedMotion ? 0 : Math.min(lastTime, fraction * scrollDuration);
      if (target === lastTarget) return;
      lastTarget = target;
      if (video.currentTime !== target) video.currentTime = target;
    });

    const events = ["loadedmetadata", "loadeddata", "durationchange", "seeked"];
    events.forEach(event => video.addEventListener(event, scroll.refresh));
    return () => {
      events.forEach(event => video.removeEventListener(event, scroll.refresh));
      scroll.disconnect();
    };
  }, []);

  return (
    <div className="scroll-background" aria-hidden="true">
      {sources.length > 0 && (
        <video ref={ref} muted playsInline preload="auto" disablePictureInPicture>
          {sources.map(src => <source key={src} src={src} />)}
        </video>
      )}
    </div>
  );
}

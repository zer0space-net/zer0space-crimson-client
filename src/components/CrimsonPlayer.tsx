import { useCallback, useEffect, useRef, useState } from "react";
import Hls from "hls.js";
import type { StreamLine, SkipTimes, SubtitleTrack } from "../lib/api";
import { useI18n } from "../lib/i18n";
import {
  canPickTarget,
  isSameOrigin,
  mediaToken,
  prefersNativeHls,
  showTargetPicker,
  withToken,
} from "../lib/airplay";

// Renders one resolved source. HLS via hls.js (native HLS on Safari), MP4 in a
// plain <video>, and iframe sources in a sandboxed frame. Subtitle tracks (from
// the source and any external ones) are attached as <track>; `skip` intervals
// surface a Skip-intro / Skip-outro button; `onProgress` fires (throttled) so the
// host can persist watch progress. iframe sources are opaque — no tracks, no skip,
// no progress, and no AirPlay.
export default function CrimsonPlayer({
  source,
  startAt,
  onProgress,
  onEnded,
  onFatal,
  skip,
  extraSubtitles,
}: {
  source: StreamLine;
  /** Seconds to resume at; null while that is still being looked up. */
  startAt: number | null;
  onProgress?: (position: number, duration: number) => void;
  onEnded?: () => void;
  /** This source cannot be played; the host should offer another. */
  onFatal?: (source: StreamLine) => void;
  skip?: SkipTimes | null;
  extraSubtitles?: SubtitleTrack[];
}) {
  const { t } = useI18n();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [skipTo, setSkipTo] = useState<{ label: string; to: number } | null>(null);
  const [routeAvailable, setRouteAvailable] = useState(false);
  // The URL of a source Safari's own HLS stack refused, so the load effect can
  // retry that one through hls.js instead. Keyed by URL rather than a flag: it
  // must not carry over when the viewer switches source.
  const [nativeRefused, setNativeRefused] = useState<string | null>(null);

  // Latest callbacks, so a re-render of the host never restarts playback.
  const callbacks = useRef({ onProgress, onEnded, onFatal });
  callbacks.current = { onProgress, onEnded, onFatal };

  // The position outlives a source switch: this component stays mounted while the
  // <video> reloads, and the new source continues where the old one stopped.
  const position = useRef({ time: 0, duration: 0, saved: 0 });
  // False until the resume seek is done. Until then the element's clock reads 0
  // and saving it would overwrite the very position we are about to restore.
  const resumed = useRef(false);

  const applyResume = useCallback(() => {
    const video = videoRef.current;
    if (!video || resumed.current || startAt === null || video.readyState < 1) return;
    const target = position.current.time || startAt;
    if (target > 5 && !(target > video.duration - 10)) video.currentTime = target;
    resumed.current = true;
  }, [startAt]);
  const applyResumeRef = useRef(applyResume);
  applyResumeRef.current = applyResume;
  useEffect(applyResume, [applyResume]);

  const save = useCallback(() => {
    const p = position.current;
    // The first seconds are not worth remembering, nor is an unchanged position.
    if (p.time < 5 || !(p.duration > 0) || p.time === p.saved) return;
    p.saved = p.time;
    callbacks.current.onProgress?.(p.time, p.duration);
  }, []);

  // Last chance to save: leaving the episode, or closing/backgrounding the page.
  useEffect(() => {
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [save]);

  const tracks: SubtitleTrack[] = [...(source.subtitles ?? []), ...(extraSubtitles ?? [])];
  // Only needed for cross-origin subtitle files. On the native path it is worse
  // than useless: a CDN that sends no CORS headers refuses the request outright
  // and the video never starts.
  const needsCors = tracks.some((tr) => !isSameOrigin(tr.url));

  useEffect(() => {
    if (source.streamType === "iframe") return;
    const video = videoRef.current;
    if (!video) return;

    let cancelled = false;
    let hls: Hls | null = null;
    resumed.current = false;
    const onMeta = () => applyResumeRef.current();
    video.addEventListener("loadedmetadata", onMeta);
    const fail = () => {
      if (!cancelled) callbacks.current.onFatal?.(source);
    };
    const onNativeError = () => {
      if (cancelled) return;
      // Safari occasionally refuses a playlist hls.js would have played. Rather
      // than trading the old grey player for a new one, that source is retried
      // through hls.js — AirPlay is then mirror-only for it, but it plays.
      if (native && source.streamType === "hls" && Hls.isSupported()) setNativeRefused(source.url);
      else fail();
    };

    // hls.js runs off MediaSource, which Safari can only screen-mirror — so on
    // Apple's stack the URL goes into video.src and Safari's own HLS stack takes
    // it, which is what makes real AirPlay (the TV playing at its own aspect
    // ratio and resolution) possible at all.
    const native =
      source.streamType !== "hls" ||
      (nativeRefused !== source.url && prefersNativeHls(video, Hls.isSupported()));

    (async () => {
      let url = source.url;
      if (native && isSameOrigin(url)) {
        // The receiver fetches this URL from a device with no session cookie.
        url = withToken(url, await mediaToken());
        if (cancelled) return;
      }

      if (native) {
        video.src = url;
        video.addEventListener("error", onNativeError, { once: true });
      } else if (Hls.isSupported()) {
        const player = new Hls({ enableWorker: true, lowLatencyMode: false });
        hls = player;
        // hls.js retries on its own; "fatal" means it has given up. A decoder
        // hiccup and a dropped connection mid-stream deserve one more try, a
        // playlist that never loaded does not.
        let networkRetry = true;
        let mediaRetry = true;
        player.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetry) {
            mediaRetry = false;
            player.recoverMediaError();
          } else if (
            data.type === Hls.ErrorTypes.NETWORK_ERROR &&
            networkRetry &&
            video.readyState >= 1
          ) {
            networkRetry = false;
            player.startLoad();
          } else {
            fail();
          }
        });
        hls.loadSource(url);
        hls.attachMedia(video);
      } else {
        video.addEventListener("error", onNativeError, { once: true });
        video.src = url; // last resort
      }
      video.play().catch(() => {
        /* autoplay may be blocked; the controls remain */
      });
    })();

    return () => {
      cancelled = true;
      resumed.current = false;
      video.removeEventListener("loadedmetadata", onMeta);
      // Before the src is cleared: emptying a <video> fires its own error, which
      // must not be read as "Safari refused this playlist".
      video.removeEventListener("error", onNativeError);
      if (hls) hls.destroy();
      video.removeAttribute("src");
      video.load();
    };
  }, [source, nativeRefused]);

  // Surface an AirPlay button as soon as Safari reports a receiver on the network.
  // The native fullscreen controls carry one too, but it is easy to miss and only
  // appears there once the video is playing.
  useEffect(() => {
    if (source.streamType === "iframe") return;
    const video = videoRef.current;
    if (!video || !canPickTarget(video)) return;
    // Pre-Safari-13 spelling of "this video may be AirPlayed"; a no-op since, and
    // set here rather than in JSX because React has no typed attribute for it.
    video.setAttribute("x-webkit-airplay", "allow");
    const onAvailability = (e: Event) => {
      setRouteAvailable((e as unknown as { availability?: string }).availability === "available");
    };
    video.addEventListener("webkitplaybacktargetavailabilitychanged", onAvailability);
    return () =>
      video.removeEventListener("webkitplaybacktargetavailabilitychanged", onAvailability);
  }, [source]);

  // Throttled progress reporting + skip-button state, both off one timeupdate.
  useEffect(() => {
    if (source.streamType === "iframe") return;
    const video = videoRef.current;
    if (!video) return;
    let lastSave = Date.now();
    const track = () => {
      if (!resumed.current) return;
      position.current.time = video.currentTime;
      if (Number.isFinite(video.duration)) position.current.duration = video.duration;
    };
    const onPause = () => {
      track();
      save();
    };
    const onEnd = () => {
      onPause();
      callbacks.current.onEnded?.();
    };
    const onTime = () => {
      track();
      const now = Date.now();
      if (now - lastSave >= 15000) {
        lastSave = now;
        save();
      }
      const ct = video.currentTime;
      const inRange = (iv: { start: number; end: number } | null | undefined) =>
        iv && ct >= iv.start && ct < iv.end - 0.3;
      if (inRange(skip?.op)) setSkipTo({ label: t("watch.skipIntro"), to: skip!.op!.end });
      else if (inRange(skip?.ed)) setSkipTo({ label: t("watch.skipOutro"), to: skip!.ed!.end });
      else setSkipTo(null);
    };
    video.addEventListener("timeupdate", onTime);
    video.addEventListener("pause", onPause);
    video.addEventListener("ended", onEnd);
    return () => {
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("ended", onEnd);
    };
  }, [source, save, skip, t]);

  if (source.streamType === "iframe") {
    return (
      <div className="player-stage">
        <iframe
          src={source.url}
          allowFullScreen
          allow="autoplay; encrypted-media; fullscreen"
          sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"
          referrerPolicy="no-referrer"
          title={source.source}
        />
      </div>
    );
  }

  return (
    <div className="player-stage">
      <video
        ref={videoRef}
        controls
        playsInline
        crossOrigin={needsCors ? "anonymous" : undefined}
      >
        {tracks.map((t2, i) => (
          <track
            key={`${t2.url}-${i}`}
            kind="subtitles"
            src={t2.url}
            label={t2.label || t2.lang || `Sub ${i + 1}`}
            srcLang={t2.lang}
          />
        ))}
      </video>
      {routeAvailable && (
        <button
          type="button"
          className="airplay-btn"
          onClick={() => {
            const v = videoRef.current;
            if (v) showTargetPicker(v);
          }}
          title={t("watch.airplay")}
          aria-label={t("watch.airplay")}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path
              d="M4 17V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-2"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
            <path d="M12 14l5 6H7l5-6z" fill="currentColor" />
          </svg>
        </button>
      )}
      {skipTo && (
        <button
          type="button"
          className="skip-btn"
          onClick={() => {
            const v = videoRef.current;
            if (v) v.currentTime = skipTo.to;
            setSkipTo(null);
          }}
        >
          {skipTo.label} ⏭
        </button>
      )}
    </div>
  );
}

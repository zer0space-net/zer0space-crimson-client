import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams, Link } from "react-router-dom";
import {
  api,
  type Kind,
  type ProgressItem,
  type SeasonEpisodes,
  type StreamLine,
  type WatchLine,
} from "../lib/api";
import { useAccount } from "../lib/useAccount";
import { useAsync } from "../lib/useAsync";
import { useI18n } from "../lib/i18n";
import { preferredIndex, getSubLangs } from "../lib/prefs";
import { adjacentEpisodes, isAired, resumePosition, type EpisodeRef } from "../lib/episodes";
import CrimsonPlayer from "../components/CrimsonPlayer";

const AUTO_NEXT_SECONDS = 8;

// Colour-code a source's language label so German (the most-requested dub) pops
// at a glance, English reads as the neutral default, everything else is muted.
function langClass(language: string): string {
  if (/\b(german|deutsch|ger)\b/i.test(language)) return " is-de";
  if (/\b(english|eng)\b/i.test(language)) return " is-en";
  return "";
}

const keyOf = (s: StreamLine) => `${s.source}|${s.url}`;

// Every episode gets its own instance. React Router reuses the element when only
// the params change, and with one instance the old episode's title, sources and
// pending progress save would leak into the next one.
export default function Watch() {
  const { kind = "show", id = "0" } = useParams();
  const [params] = useSearchParams();
  const season = Number(params.get("s")) || 1;
  const episode = Number(params.get("e")) || 1;
  return (
    <WatchTitle
      key={`${kind}/${id}/${season}/${episode}`}
      kind={kind as Kind}
      numId={Number(id)}
      season={season}
      episode={episode}
    />
  );
}

// Consumes the progressive /watch NDJSON: each source is surfaced as a chip the
// moment it resolves. The first to arrive starts playing, unless the viewer set a
// preferred audio language — then a matching source takes over when it lands
// (until they pick one by hand). The stream stays open so later (often
// higher-quality) sources keep filling in.
function WatchTitle({
  kind,
  numId,
  season,
  episode,
}: {
  kind: Kind;
  numId: number;
  season: number;
  episode: number;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const isMovie = kind === "movie";

  const [sources, setSources] = useState<StreamLine[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [status, setStatus] = useState<
    "loading" | "streaming" | "done" | "error" | "unaired"
  >("loading");
  const [clientDone, setClientDone] = useState(false);
  const [title, setTitle] = useState<string>("");
  const [airDate, setAirDate] = useState<string | null>(null);
  const [anilistId, setAnilistId] = useState<number | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const seen = useRef(new Set<string>());

  const path = isMovie ? api.watchMovie(numId) : api.watchEpisode(numId, season, episode);

  useEffect(() => {
    const ac = new AbortController();
    seen.current = new Set();
    setSources([]);
    setStatus("loading");
    setClientDone(false);

    const add = (line: StreamLine) => {
      const key = keyOf(line);
      if (ac.signal.aborted || seen.current.has(key)) return;
      seen.current.add(key);
      setSources((prev) => [...prev, line]);
    };

    (async () => {
      try {
        for await (const line of api.watch(path, ac.signal) as AsyncGenerator<WatchLine>) {
          if (ac.signal.aborted) return;
          if (line.type === "meta") {
            if (line.title) setTitle(line.title);
            if (line.anilist_id) setAnilistId(line.anilist_id);
            setStatus("streaming");
          } else if (line.type === "unaired") {
            setAirDate(line.air_date);
            setStatus("unaired");
          } else if (line.type === "stream") {
            add(line);
          }
        }
        // "unaired" is final: the closing line must not turn it into "no source".
        if (!ac.signal.aborted) setStatus((s) => (s === "unaired" ? s : "done"));
      } catch {
        if (!ac.signal.aborted) setStatus("error");
      }
    })();

    // In parallel, resolve sources client-side (E1–E3). Merged + deduped against
    // the backend's; if nothing runs client-side, the backend stream is the floor.
    (async () => {
      try {
        const { clientStreams } = await import("../lib/clientSources");
        for await (const line of clientStreams(kind, numId, season, episode, ac.signal)) {
          add({ ...line, origin: "client" });
        }
      } catch {
        /* client engine is best-effort */
      } finally {
        if (!ac.signal.aborted) setClientDone(true);
      }
    })();

    return () => ac.abort();
  }, [path, kind, numId, season, episode]);

  // Which source plays is derived, not stored: the viewer's pick, else the first
  // one matching their language preference, else the first that arrived — always
  // skipping those that already failed to play.
  const alive = sources.filter((s) => !failed.has(keyOf(s)));
  const current =
    alive.find((s) => keyOf(s) === picked) ?? alive[preferredIndex(alive)] ?? alive[0];

  const accountAvailable = useAccount();

  // Poster for the "continue watching" card, plus the episode list for prev/next.
  const info = useAsync<SeasonEpisodes | null>(
    (s) => (isMovie ? Promise.resolve(null) : api.seasonEpisodes(numId, season, s)),
    [numId, season, isMovie],
  );
  const movie = useAsync(
    (s) => (isMovie ? api.overview("movie", numId, s) : Promise.resolve(null)),
    [numId, isMovie],
  );
  const poster = (isMovie ? movie.data?.poster : info.data?.poster) ?? undefined;

  const nav = useAsync(
    (s) =>
      info.data
        ? adjacentEpisodes(info.data, season, episode, (n) => api.seasonEpisodes(numId, n, s))
        : Promise.resolve(null),
    [info.data, numId, season, episode],
  );
  // Without an episode list, fall back to plain counting so navigation still works.
  const listMissing = !info.loading && !info.data?.episodes_list?.length;
  const prev: EpisodeRef | null = listMissing
    ? episode > 1
      ? { season, episode: episode - 1 }
      : null
    : (nav.data?.prev ?? null);
  const next: EpisodeRef | null = listMissing
    ? { season, episode: episode + 1 }
    : (nav.data?.next ?? null);
  const nextAired = !!next && isAired(next.airDate);
  const hrefOf = (e: EpisodeRef) => `/watch/${kind}/${numId}?s=${e.season}&e=${e.episode}`;
  const nextHref = !isMovie && next && nextAired ? hrefOf(next) : null;

  // Where to resume. `null` means "not known yet": the player must neither seek
  // nor save until it is, or the stored position gets overwritten with 0.
  const progress = useAsync<ProgressItem[] | null>(
    (s) => (accountAvailable === true ? api.progress(s) : Promise.resolve(null)),
    [accountAvailable],
  );
  const startAt =
    accountAvailable === null
      ? null
      : accountAvailable === false || progress.error
        ? 0
        : progress.data
          ? resumePosition(progress.data, isMovie, numId, season, episode)
          : null;

  const saveProgress = useCallback(
    (position: number, duration: number) => {
      if (accountAvailable !== true) return;
      api
        .saveProgress({
          tmdb_id: numId,
          season_number: isMovie ? undefined : season,
          episode_number: isMovie ? undefined : episode,
          media_type: isMovie ? "movie" : undefined,
          title: title || undefined,
          poster,
          position_seconds: position,
          duration_seconds: duration,
        })
        .catch(() => {
          /* best-effort */
        });
    },
    [accountAvailable, isMovie, numId, season, episode, title, poster],
  );

  const onFatal = useCallback((s: StreamLine) => {
    setFailed((prev) => new Set(prev).add(keyOf(s)));
  }, []);

  const onEnded = useCallback(() => {
    if (nextHref) setCountdown(AUTO_NEXT_SECONDS);
  }, [nextHref]);

  useEffect(() => {
    if (countdown === null || !nextHref) return;
    if (countdown <= 0) {
      navigate(nextHref, { replace: true });
      return;
    }
    const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown, nextHref, navigate]);

  // Intro/outro skip intervals (anime only) and external subtitle tracks.
  const skip = useAsync(
    (s) => (anilistId && !isMovie ? api.skiptimes(anilistId, episode, 0, s) : Promise.resolve(null)),
    [anilistId, episode, isMovie],
  );
  // Only pull external subtitles for the languages the viewer opted into
  // (Settings → Subtitle Languages). Empty selection = skip the fetch entirely.
  const subLangsKey = getSubLangs().join(",");
  const subs = useAsync(
    (s) =>
      subLangsKey
        ? api.subtitles(
            numId,
            {
              season: isMovie ? undefined : season,
              episode: isMovie ? undefined : episode,
              isMovie,
              languages: subLangsKey,
            },
            s,
          )
        : Promise.resolve([]),
    [numId, season, episode, isMovie, subLangsKey],
  );

  // This route is TMDB-keyed for every kind, but the anime overview is
  // AniList-keyed — reusing the id there opens an unrelated title.
  const backHref = isMovie
    ? `/title/movie/${numId}`
    : kind === "anime" && anilistId
      ? `/title/anime/${anilistId}`
      : `/title/show/${numId}`;

  const searching = (status === "loading" || status === "streaming" || !clientDone);

  return (
    <>
      <div className="page-head row gap-14" style={{ alignItems: "baseline", flexWrap: "wrap" }}>
        <div>
          <Link to={backHref} className="faint back-link">
            ← {t("common.back")}
          </Link>
          <h1 style={{ fontSize: "1.4rem", marginTop: 4 }}>
            {title || t("watch.title")}
            {!isMovie && (
              <span className="faint" style={{ fontSize: "0.9rem", marginLeft: 10 }}>
                S{season} · E{episode}
              </span>
            )}
          </h1>
        </div>

        {!isMovie && (
          <div className="ep-nav" style={{ marginLeft: "auto" }}>
            {prev && (
              <Link className="btn btn-sm btn-ghost" to={hrefOf(prev)} replace>
                ← {t("watch.prevEp")}
              </Link>
            )}
            {nextHref ? (
              <Link className="btn btn-sm btn-primary" to={nextHref} replace>
                {t("watch.nextEp")} →
              </Link>
            ) : (
              next?.airDate && (
                <span className="faint">{t("watch.nextAirs", { date: next.airDate })}</span>
              )
            )}
          </div>
        )}
      </div>

      {current ? (
        <CrimsonPlayer
          source={current}
          startAt={startAt}
          onProgress={saveProgress}
          onEnded={onEnded}
          onFatal={onFatal}
          skip={skip.data}
          extraSubtitles={subs.data ?? []}
        />
      ) : (
        <div className="player-stage">
          <div className="player-empty">
            {status === "unaired" ? (
              <span>
                {t("watch.unaired")}
                {airDate ? ` — ${t("watch.unairedFor")} ${airDate}` : ""}.
              </span>
            ) : searching && status !== "error" ? (
              <div className="row gap-10">
                <div className="spinner spin" />
                <span>{t("watch.resolving")}</span>
              </div>
            ) : sources.length > 0 ? (
              <span>{t("watch.allFailed")}</span>
            ) : status === "error" ? (
              <span>{t("watch.noSourceReachable")}</span>
            ) : (
              <span>{t("watch.noSourceFound")}</span>
            )}
          </div>
        </div>
      )}

      {countdown !== null && nextHref && (
        <div className="row gap-10" role="status" style={{ marginTop: 12 }}>
          <span>{t("watch.nextIn", { n: countdown })}</span>
          <Link className="btn btn-sm btn-primary" to={nextHref} replace>
            {t("watch.playNow")}
          </Link>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => setCountdown(null)}
          >
            {t("watch.cancel")}
          </button>
        </div>
      )}

      {sources.length > 0 && (
        <div className="source-list">
          {sources.map((s) => {
            const key = keyOf(s);
            return (
              <button
                key={key}
                type="button"
                className={"source-chip" + (s === current ? " is-active" : "")}
                style={failed.has(key) ? { opacity: 0.5 } : undefined}
                title={failed.has(key) ? t("watch.sourceFailed") : undefined}
                onClick={() => {
                  setPicked(key);
                  // Picking a failed source by hand is a request to try it again.
                  setFailed((prev) => {
                    const rest = new Set(prev);
                    rest.delete(key);
                    return rest;
                  });
                }}
              >
                <span>{s.source}</span>
                {s.language && (
                  <span className={"lang-badge" + langClass(s.language)}>{s.language}</span>
                )}
                <span className="source-origin">
                  {s.origin === "client" ? t("watch.local") : s.streamType}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {status !== "unaired" && status !== "error" && searching && sources.length > 0 && (
        <p className="faint" style={{ marginTop: 12, fontSize: "0.82rem" }}>
          {t("watch.moreSources")}
        </p>
      )}
    </>
  );
}

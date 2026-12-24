import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, type MediaCard } from "../lib/api";
import { continueCard } from "../lib/episodes";
import { useAsync } from "../lib/useAsync";
import { useAccount } from "../lib/useAccount";
import { useI18n } from "../lib/i18n";
import { Spinner, ErrorBox, Rail, PosterGrid } from "../components/ui";
import NewsTicker from "../components/NewsTicker";

type BrowseCat = "all" | "anime" | "series" | "movie";

function yearOf(m: MediaCard): number {
  const y = typeof m.year === "string" ? parseInt(m.year, 10) : m.year;
  return typeof y === "number" && !Number.isNaN(y) ? y : 0;
}

// Round-robin merge so the "all" view mixes types instead of listing every anime
// first.
function interleave(...lists: MediaCard[][]): MediaCard[] {
  const out: MediaCard[] = [];
  const max = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < max; i++) for (const l of lists) if (l[i]) out.push(l[i]);
  return out;
}

// The Netflix/Crunchyroll-style browse strip: New / Popular tabs + category chips
// over a responsive poster grid. Popular keeps the trending order; New sorts by
// year (freshest first).
function Browse({
  anime,
  shows,
  movies,
}: {
  anime: MediaCard[];
  shows: MediaCard[];
  movies: MediaCard[];
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"popular" | "new">("popular");
  const [cat, setCat] = useState<BrowseCat>("all");

  const items = useMemo(() => {
    let pool =
      cat === "anime" ? anime : cat === "series" ? shows : cat === "movie" ? movies
      : interleave(anime, shows, movies);
    if (tab === "new") pool = [...pool].sort((a, b) => yearOf(b) - yearOf(a));
    return pool;
  }, [anime, shows, movies, tab, cat]);

  const cats: BrowseCat[] = ["all", "anime", "series", "movie"];
  const catKey: Record<BrowseCat, string> = {
    all: "news.all",
    anime: "news.anime",
    series: "news.series",
    movie: "news.movies",
  };

  if (!items.length) return null;

  return (
    <section className="section browse">
      <div className="browse-bar">
        <div className="browse-tabs">
          <button type="button" aria-pressed={tab === "new"} onClick={() => setTab("new")}>
            {t("browse.new")}
          </button>
          <button type="button" aria-pressed={tab === "popular"} onClick={() => setTab("popular")}>
            {t("browse.popular")}
          </button>
        </div>
        <label className="browse-drop">
          <span className="browse-drop-label">{t("browse.filter")}</span>
          <select
            className="input browse-select"
            value={cat}
            onChange={(e) => setCat(e.target.value as BrowseCat)}
            aria-label={t("browse.filter")}
          >
            {cats.map((c) => (
              <option key={c} value={c}>
                {t(catKey[c])}
              </option>
            ))}
          </select>
        </label>
      </div>
      <PosterGrid items={items} />
    </section>
  );
}

function ContinueWatching() {
  const available = useAccount();
  const { t } = useI18n();
  const { data } = useAsync(
    (s) => (available === true ? api.recent(s) : Promise.resolve([])),
    [available],
  );
  const cards = (data ?? []).flatMap((item) => continueCard(item) ?? []);
  if (available !== true || cards.length === 0) return null;

  return (
    <section className="section">
      <div className="section-head">
        <h2>{t("home.continue")}</h2>
      </div>
      <div className="rail">
        {cards.map(({ item, href, episode, percent }) => (
          <Link key={href} className="poster" to={href}>
            <div className="poster-img">
              {item.poster ? (
                <img src={item.poster} alt="" loading="lazy" />
              ) : (
                <div className="ph">{item.title}</div>
              )}
              {percent > 0 && (
                <div className="resume-bar" aria-hidden="true">
                  <span style={{ width: `${percent}%` }} />
                </div>
              )}
            </div>
            <div className="poster-title" title={item.title ?? ""}>
              {item.title}
            </div>
            {episode && (
              <div className="poster-meta">
                S{episode.season} · E{episode.episode}
              </div>
            )}
          </Link>
        ))}
      </div>
    </section>
  );
}

// One rail per category, the shape the home page had before the browse grid
// replaced it. The grid is still the place to filter and dig; these give the
// page something to show at a glance instead of opening on two account rails.
function CategoryRail({ titleKey, items }: { titleKey: string; items: MediaCard[] }) {
  const { t } = useI18n();
  if (!items.length) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h2>{t(titleKey)}</h2>
      </div>
      <Rail items={items.slice(0, 20)} />
    </section>
  );
}

function ForYou() {
  const available = useAccount();
  const { t } = useI18n();
  const { data } = useAsync(
    (s) => (available === true ? api.recommendations(s) : Promise.resolve([])),
    [available],
  );
  if (available !== true || !data || data.length === 0) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h2>{t("home.forYou")}</h2>
      </div>
      <Rail items={data} />
    </section>
  );
}

export default function Home() {
  const { t } = useI18n();
  const trending = useAsync((s) => api.trending("anime", s), []);
  const shows = useAsync((s) => api.trending("show", s), []);
  const movies = useAsync((s) => api.trending("movie", s), []);

  // Every trending surface is TMDB-backed, so one TMDB fault empties all three at
  // once and the browse grid hides itself — which collapses the whole page to the
  // two account-backed rails. The catalogue is a different table and usually still
  // has titles, so fall back to it. Only in that case: it is a much larger payload
  // and must not sit in the normal load path.
  const settled = !trending.loading && !shows.loading && !movies.loading;
  const trendingEmpty =
    settled &&
    !(trending.data?.length || shows.data?.length || movies.data?.length);
  const fallback = useAsync(
    (s) => (trendingEmpty ? api.catalogue(s) : Promise.resolve<MediaCard[]>([])),
    [trendingEmpty],
  );

  const anime = trending.data?.length ? trending.data : (fallback.data ?? []);
  const showList = shows.data ?? [];
  const movieList = movies.data ?? [];
  const nothingAtAll = trendingEmpty && !fallback.loading && !(fallback.data?.length);

  if (trending.loading && shows.loading && movies.loading)
    return <Spinner label={t("common.loading")} />;
  // Any other failure keeps the page: the viewer's own rails do not depend on the
  // catalogue, and `nothingAtAll` below explains what is missing.
  if ((trending.error as { status?: number } | null)?.status === 401)
    return <ErrorBox error={trending.error!} />;

  return (
    <>
      <div className="page-head">
        <span className="eyebrow">{t("home.eyebrow")}</span>
        <h1>{t("home.title")}</h1>
        <p>{t("home.sub")}</p>
      </div>

      <NewsTicker />

      {nothingAtAll && (
        <section className="section">
          <p className="faint">{t("home.catalogueDown")}</p>
        </section>
      )}

      <ContinueWatching />
      <ForYou />

      <CategoryRail titleKey="home.trendingAnime" items={anime} />
      <CategoryRail titleKey="home.shows" items={showList} />
      <CategoryRail titleKey="home.movies" items={movieList} />

      <Browse anime={anime} shows={showList} movies={movieList} />
    </>
  );
}

// Episode navigation and resume rules, kept free of React so they can be tested.

import type { ProgressItem, SeasonEpisodes } from "./api";

export interface EpisodeRef {
  season: number;
  episode: number;
  airDate?: string | null;
}

/** Local calendar date as YYYY-MM-DD, the format air dates arrive in. */
function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** An unknown air date counts as aired: better a dead link than a hidden episode. */
export function isAired(airDate: string | null | undefined, now = today()): boolean {
  return !airDate || airDate <= now;
}

/**
 * The episodes before and after this one, crossing season boundaries.
 * `loadSeason` is only called at the edge of a season; if it fails, that
 * direction simply has no neighbour.
 */
export async function adjacentEpisodes(
  info: SeasonEpisodes,
  season: number,
  episode: number,
  loadSeason: (season: number) => Promise<SeasonEpisodes>,
): Promise<{ prev: EpisodeRef | null; next: EpisodeRef | null }> {
  const sorted = (s: SeasonEpisodes) =>
    [...(s.episodes_list ?? [])].sort((a, b) => a.episode_number - b.episode_number);
  const seasons = [...(info.available_seasons ?? [])].sort((a, b) => a - b);

  const edge = async (n: number | undefined, last: boolean): Promise<EpisodeRef | null> => {
    if (n === undefined) return null;
    try {
      const ep = sorted(await loadSeason(n)).at(last ? -1 : 0);
      return ep ? { season: n, episode: ep.episode_number, airDate: ep.air_date } : null;
    } catch {
      return null;
    }
  };

  const eps = sorted(info);
  const before = eps.filter((e) => e.episode_number < episode).at(-1);
  const after = eps.find((e) => e.episode_number > episode);
  const [prev, next] = await Promise.all([
    before
      ? { season, episode: before.episode_number, airDate: before.air_date }
      : edge(seasons.filter((n) => n < season).at(-1), true),
    after
      ? { season, episode: after.episode_number, airDate: after.air_date }
      : edge(seasons.find((n) => n > season), false),
  ]);
  return { prev, next };
}

/** Seconds to resume at, or 0 for a title never started or already finished. */
export function resumePosition(
  rows: ProgressItem[],
  isMovie: boolean,
  tmdbId: number,
  season: number,
  episode: number,
): number {
  const row = rows.find(
    (r) =>
      r.tmdb_id === tmdbId &&
      (isMovie
        ? r.media_type === "movie"
        : r.media_type !== "movie" &&
          r.season_number === season &&
          r.episode_number === episode),
  );
  if (!row || row.status === "completed") return 0;
  return row.position_seconds ?? 0;
}

export interface ContinueCard {
  item: ProgressItem;
  href: string;
  episode: EpisodeRef | null;
  percent: number;
}

/**
 * What "continue watching" offers for a title's most recent progress row: the
 * same episode if it is unfinished, the next one if it is finished, and nothing
 * once there is no next episode to watch.
 */
export function continueCard(item: ProgressItem, now = today()): ContinueCard | null {
  if (!item.tmdb_id) return null;
  const done = item.status === "completed";
  const percent =
    !done && item.position_seconds && item.duration_seconds
      ? Math.min(100, Math.round((item.position_seconds / item.duration_seconds) * 100))
      : 0;
  if (item.media_type === "movie")
    return done ? null : { item, href: `/watch/movie/${item.tmdb_id}`, episode: null, percent };
  if (item.media_type || item.season_number == null || item.episode_number == null) return null;
  if (done && !(item.next_episode_exists && isAired(item.next_episode_air_date, now))) return null;
  const episode = {
    season: item.season_number,
    episode: item.episode_number + (done ? 1 : 0),
  };
  return {
    item,
    href: `/watch/show/${item.tmdb_id}?s=${episode.season}&e=${episode.episode}`,
    episode,
    percent,
  };
}

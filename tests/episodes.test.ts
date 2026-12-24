import assert from "node:assert/strict";
import { test } from "node:test";
import { adjacentEpisodes, continueCard, isAired, resumePosition } from "../src/lib/episodes.ts";

const season = (n: number, eps: number[], air?: string) => ({
  success: true,
  tmdb_id: 1,
  current_season: n,
  available_seasons: [1, 2, 3],
  episodes_list: eps.map((episode_number) => ({ episode_number, air_date: air })),
});

test("next and previous cross season boundaries", async () => {
  const load = async (n: number) => season(n, n === 1 ? [1, 2, 3] : [1, 2]);
  const at = async (s: number, e: number) => {
    const { prev, next } = await adjacentEpisodes(await load(s), s, e, load);
    return [prev && [prev.season, prev.episode], next && [next.season, next.episode]];
  };
  assert.deepEqual(await at(1, 1), [null, [1, 2]]);
  assert.deepEqual(await at(1, 3), [[1, 2], [2, 1]]);
  assert.deepEqual(await at(2, 1), [[1, 3], [2, 2]]);
  assert.deepEqual(await at(3, 2), [[3, 1], null]);
});

test("a season that fails to load is just no neighbour", async () => {
  const { next } = await adjacentEpisodes(season(1, [1]), 1, 1, async () => {
    throw new Error("down");
  });
  assert.equal(next, null);
});

test("air dates", () => {
  assert.equal(isAired("2026-12-25", "2026-12-24"), false);
  assert.equal(isAired("2026-12-24", "2026-12-24"), true);
  assert.equal(isAired(null, "2026-12-24"), true);
});

test("resume picks the right row and ignores finished ones", () => {
  const rows = [
    { tmdb_id: 5, media_type: "movie", position_seconds: 900 },
    { tmdb_id: 5, season_number: 1, episode_number: 2, position_seconds: 300 },
    { tmdb_id: 5, season_number: 1, episode_number: 3, position_seconds: 1400, status: "completed" as const },
  ];
  assert.equal(resumePosition(rows, true, 5, 1, 1), 900);
  assert.equal(resumePosition(rows, false, 5, 1, 2), 300);
  assert.equal(resumePosition(rows, false, 5, 1, 3), 0);
  assert.equal(resumePosition(rows, false, 5, 1, 4), 0);
});

test("continue watching", () => {
  const row = { tmdb_id: 5, season_number: 1, episode_number: 2 };
  const now = "2026-12-24";
  assert.equal(continueCard({ ...row, status: "in_progress" }, now)?.href, "/watch/show/5?s=1&e=2");
  const done = { ...row, status: "completed" as const, next_episode_exists: true };
  assert.equal(continueCard(done, now)?.href, "/watch/show/5?s=1&e=3");
  assert.equal(continueCard({ ...done, next_episode_air_date: "2027-01-01" }, now), null);
  assert.equal(continueCard({ ...done, next_episode_exists: false }, now), null);
  assert.equal(continueCard({ tmdb_id: 5, media_type: "movie", status: "completed" }, now), null);
});

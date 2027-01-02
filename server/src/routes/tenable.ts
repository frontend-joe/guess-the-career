import { Hono, type Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { sqlite } from "../db/client.ts";
import { dbFootballerByName, resolveOrCreateFootballer } from "../services/playerImport.ts";
import { replaceCareerStatistics } from "../services/footballers.ts";
import { scrapeWikipedia } from "../services/scraper.ts";
import { norm, onlyGivesBack } from "../services/nameMatch.ts";
import {
  TENABLE_TYPES,
  TENABLE_CATEGORIES,
  getCategory,
  cachedCandidateCount,
  candidatesForType,
  canonicalClubNames,
  answersForRound,
  getType,
  difficultyOf,
  isOrdered,
  uniqueNationality,
  countBornFrom,
  roundGiveaway,
  roundOwnName,
  titleFor,
  rankOf,
  cluesForFootballers,
  clueForBoard,
  leagueNamedBy,
  surnamesForFootballers,
  impliedCluesFor,
  NEAR_MISS_WINDOW,
  MIN_ANSWERS,
  ROUND_SIZE,
  type Metric,
} from "../services/tenable.ts";
import {
  GENERAL_TOPICS,
  generalAnswers,
  generalRounds,
  saveGeneralRound,
  deleteGeneralRound,
} from "../services/general.ts";

export const tenableRouter = new Hono();

const asMetric = (v: string): Metric => (v === "apps" ? "apps" : "goals");

// ── Categories ───────────────────────────────────────────────────────────────
// GET /api/tenable/categories — the games Tenable is made of, with how many
// rounds each has ready to play. Served rather than hardcoded in the clients
// because there are four of them (web admin, web harness, iOS, Android) and a
// third category should not mean four releases.
tenableRouter.get("/categories", (c) => {
  const counts = new Map(
    (sqlite
      .prepare(`SELECT category, COUNT(*) AS n FROM tenable_rounds GROUP BY category`)
      .all() as { category: string; n: number }[]).map((r) => [r.category, r.n]),
  );
  return c.json(
    TENABLE_CATEGORIES.map((cat) => ({ ...cat, rounds: counts.get(cat.slug) ?? 0 })),
  );
});

// ── Admin: the card menu ─────────────────────────────────────────────────────
// GET /api/tenable/admin/types — one card per question type, with how many
// rounds currently have >= 10 answers and how many are already selected.
tenableRouter.get("/admin/types", (c) => {
  const category = c.req.query("category") ?? "football";
  const enabledCounts = sqlite
    .prepare(`SELECT type, COUNT(*) AS n FROM tenable_rounds GROUP BY type`)
    .all() as { type: string; n: number }[];
  const enabledByType = new Map(enabledCounts.map((r) => [r.type, r.n]));

  // One type per request, and no more. Counting all of them costs a minute
  // and a half of synchronous SQL, and better-sqlite3 holds the event loop
  // the whole time: a live room asking for its board waits behind the admin
  // menu. So the menu warms itself up — each poll pays for one count, the
  // rest come back null, and the page asks again until they are all in.
  let budget = 1;
  const data = TENABLE_TYPES.filter((t) => (t.category ?? "football") === category).map((t) => {
    let available = cachedCandidateCount(t.slug);
    if (available === null && budget > 0) {
      budget -= 1;
      available = candidatesForType(t.slug).length;
    }
    return {
      slug: t.slug,
      label: t.label,
      description: t.description,
      example: t.example,
      available,
      selected: enabledByType.get(t.slug) ?? 0,
    };
  });
  const pending = data.filter((t) => t.available === null).length;
  return c.json({ data, minAnswers: MIN_ANSWERS, pending });
});

// GET /api/tenable/admin/types/:slug/candidates?q=
// Every round of this type with >= MIN_ANSWERS answers, flagged with whether
// it's already been selected for the schedule.
tenableRouter.get("/admin/types/:slug/candidates", (c) => {
  const slug = c.req.param("slug");
  if (!getType(slug)) return c.json({ error: "Unknown type" }, 404);
  const q = (c.req.query("q") ?? "").trim().toLowerCase();

  const selected = sqlite
    .prepare(`SELECT id, params, metric FROM tenable_rounds WHERE type = ?`)
    .all(slug) as { id: number; params: string; metric: string }[];
  const key = (p: string, m: string) => `${p}|${m}`;
  const selectedMap = new Map(selected.map((r) => [key(r.params, r.metric), r.id]));

  let data = candidatesForType(slug).map((cand) => {
    const params = JSON.stringify(cand.params);
    return {
      ...cand,
      roundId: selectedMap.get(key(params, cand.metric)) ?? null,
    };
  });
  if (q) data = data.filter((d) => d.title.toLowerCase().includes(q));

  return c.json({ data, total: data.length });
});

// GET /api/tenable/admin/preview?type=&params=&metric= — the 10 answers.
tenableRouter.get("/admin/preview", (c) => {
  const type = c.req.query("type") ?? "";
  const metric = asMetric(c.req.query("metric") ?? "goals");
  let params: Record<string, string> = {};
  try {
    params = JSON.parse(c.req.query("params") ?? "{}");
  } catch {
    return c.json({ error: "Invalid params" }, 400);
  }
  return c.json(answersForRound(type, params, metric));
});

// ── Admin: selecting rounds ──────────────────────────────────────────────────
tenableRouter.post(
  "/admin/rounds",
  zValidator(
    "json",
    z.object({
      type: z.string(),
      params: z.record(z.string(), z.string()),
      metric: z.string(),
      title: z.string(),
      answer_count: z.number().int(),
    }),
  ),
  (c) => {
    const b = c.req.valid("json");
    if (!getType(b.type)) return c.json({ error: "Unknown type" }, 400);
    const info = sqlite
      .prepare(
        `INSERT OR IGNORE INTO tenable_rounds (type, params, metric, title, answer_count)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(b.type, JSON.stringify(b.params), asMetric(b.metric), b.title, b.answer_count);
    const id = info.lastInsertRowid
      ? Number(info.lastInsertRowid)
      : (sqlite
          .prepare(
            `SELECT id FROM tenable_rounds WHERE type = ? AND params = ? AND metric = ?`,
          )
          .get(b.type, JSON.stringify(b.params), asMetric(b.metric)) as { id: number })?.id;
    return c.json({ ok: true, id });
  },
);

// POST /api/tenable/admin/rounds/bulk — select every available round, for one
// type or all of them. One transaction, because ticking 2000+ rounds one
// request at a time is unusable (and would never survive the proxy).
tenableRouter.post(
  "/admin/rounds/bulk",
  zValidator("json", z.object({ type: z.string().optional(), deselect: z.boolean().optional() })),
  (c) => {
    const { type, deselect } = c.req.valid("json");
    // Selecting "everything" means everything discoverable, which is a
    // football idea: an authored category has no pool of unselected rounds to
    // sweep up, and clearing one would delete the rounds themselves.
    const slugs = type
      ? [type]
      : TENABLE_TYPES.filter((t) => (t.category ?? "football") === "football").map((t) => t.slug);

    if (deselect) {
      let removed = 0;
      const tx = sqlite.transaction(() => {
        for (const slug of slugs) {
          removed += sqlite.prepare(`DELETE FROM tenable_rounds WHERE type = ?`).run(slug).changes;
        }
      });
      tx();
      return c.json({ removed });
    }

    const insert = sqlite.prepare(
      `INSERT OR IGNORE INTO tenable_rounds (type, params, metric, title, answer_count)
       VALUES (?, ?, ?, ?, ?)`,
    );
    let added = 0;
    let total = 0;
    // Candidate discovery is the expensive part, so do it outside the write tx.
    const all = slugs.flatMap((slug) => candidatesForType(slug));
    const tx = sqlite.transaction(() => {
      for (const cand of all) {
        total++;
        added += insert.run(
          cand.type, JSON.stringify(cand.params), cand.metric, cand.title, cand.answer_count,
        ).changes;
      }
    });
    tx();
    return c.json({ added, total });
  },
);

// POST /api/tenable/admin/rounds/prune — drop selected rounds that are no
// longer valid (fewer than MIN_ANSWERS answers), e.g. after the league
// allow-list changed. Also clears any schedule entries pointing at them, so a
// scheduled round can never serve an empty board.
//
// Bounded, because the whole sweep cannot finish inside a request. Deriving
// one round runs the heavy aggregate its type is built on, and there are
// several thousand selected: the full scan ran past Railway's five-minute
// gateway limit and then kept going, holding the single Node thread and the
// SQLite write lock long enough to take the live game down with it.
//
// `type` narrows the scan to one round type and `limit` caps how many rounds
// are examined, so the caller sweeps in passes and the server answers
// between them. A pass reports how many it looked at and how many are left,
// which is how the caller knows to go again.
tenableRouter.post("/admin/rounds/prune", (c) => {
  const only = c.req.query("type");
  const limit = Math.max(1, Math.min(Number(c.req.query("limit") ?? 400), 1000));
  // Football only. Pruning asks "does this round still have ten answers?",
  // which is a question about a derivation that moves underneath you. An
  // authored round's answers are the round: one with nine answers is
  // half-written, not stale, and deleting it would throw away somebody's work
  // in progress.
  const all = sqlite
    .prepare(
      `SELECT id, type, params, metric FROM tenable_rounds
       WHERE category = 'football' AND (? IS NULL OR type = ?)
       ORDER BY id`,
    )
    .all(only ?? null, only ?? null) as { id: number; type: string; params: string; metric: string }[];
  const rounds = all.slice(0, limit);

  const dead: number[] = [];
  for (const r of rounds) {
    let n = 0;
    try {
      n = answersForRound(r.type, JSON.parse(r.params), asMetric(r.metric)).length;
    } catch {
      n = 0;
    }
    // The type's own bar, not a global ten. An unordered round asks for any
    // ten OF a pool and sets a deeper minimum than a ranked top ten does, so
    // judging every round against MIN_ANSWERS left those sitting in the list
    // at a depth their own type would no longer offer. A round should stop
    // existing on the same test that stops it being offered.
    if (n < (getType(r.type)?.minAnswers ?? MIN_ANSWERS)) dead.push(r.id);
  }

  // A round per transaction, not one transaction for the lot: a round a game
  // has played cannot be deleted, and inside a single transaction that one
  // failure would roll back every other round's prune with it.
  let unscheduled = 0;
  let disabled = 0;
  for (const id of dead) {
    const r = dropRound(id);
    unscheduled += r.unscheduled;
    if (!r.deleted) disabled += 1;
  }

  return c.json({
    checked: rounds.length,
    // What this pass did not reach. A caller sweeping the whole list keeps
    // going while this is above zero — the rounds it dropped are gone, so
    // the next pass starts further in on its own.
    remaining: Math.max(all.length - rounds.length, 0),
    pruned: dead.length - disabled,
    disabled,
    unscheduled,
  });
});

// POST /api/tenable/admin/rounds/repoint — follow a club that has been
// renamed under the rounds already selected for it.
//
// A round stores the club's NAME, and the name is only the dominant spelling
// in the career tables on the day the round was picked. When that tips —
// "Birmingham" to "Birmingham City", "AFC Bournemouth" to "Bournemouth" — the
// round goes on existing and stops meaning anything: it derives nobody, so
// freezing it fails and the host is left with a Start button that will not
// light and nothing on screen saying why. Pruning would answer that by
// deleting the round, which is the wrong answer; the round is fine, its club
// just answers to a different name now.
//
// Only club params are followed (club, clubA, clubB). A league or a
// nationality that no longer derives ten is a round whose pool has genuinely
// shrunk, and prune is what that is for.
//
// ?dry=true reports what it would do and changes nothing.
tenableRouter.post("/admin/rounds/repoint", (c) => {
  const dry = c.req.query("dry") === "true";
  const limit = Math.max(1, Math.min(Number(c.req.query("limit") ?? 25), 200));
  const CLUB_KEYS = ["club", "clubA", "clubB"];
  const canon = canonicalClubNames();

  const rows = sqlite
    .prepare(
      `SELECT id, type, params, metric, title FROM tenable_rounds
        WHERE category = 'football' ORDER BY id`,
    )
    .all() as { id: number; type: string; params: string; metric: string; title: string }[];

  // What is already selected, so a repoint cannot create a second round
  // saying exactly the same thing as one that is already there.
  const taken = new Map<string, number>();
  for (const r of rows) taken.set(`${r.type}|${r.params}|${r.metric}`, r.id);

  // Renamed rounds only, and a bounded batch of them. Deriving a board costs
  // seconds on the heavier types and the platform hangs up at five minutes,
  // so this is a pass you repeat while `remaining` is above zero — the same
  // shape prune uses, for the same reason.
  const work: { row: (typeof rows)[number]; next: Record<string, string> }[] = [];
  for (const r of rows) {
    const params = JSON.parse(r.params) as Record<string, string>;
    const next: Record<string, string> = { ...params };
    let changed = false;
    for (const k of CLUB_KEYS) {
      const was = params[k];
      if (typeof was !== "string") continue;
      const now = canon.get(was);
      if (!now || now === was) continue;
      next[k] = now;
      changed = true;
    }
    if (changed) work.push({ row: r, next });
  }

  const batch = work.slice(0, limit);
  const update = sqlite.prepare(
    `UPDATE tenable_rounds SET params = ?, title = ? WHERE id = ?`,
  );

  let moved = 0;
  let merged = 0;
  let empty = 0;
  const examples: { from: string; to: string }[] = [];

  for (const { row: r, next } of batch) {
    const json = JSON.stringify(next);
    const key = `${r.type}|${json}|${r.metric}`;
    const metric = asMetric(r.metric);

    // Already selected under the new name: the stale row is a duplicate, not
    // a round. Dropping it keeps the one the game can actually play.
    if (taken.has(key) && taken.get(key) !== r.id) {
      merged += 1;
      if (!dry) dropRound(r.id);
      continue;
    }

    // The rename is not always the whole story — a club can be renamed AND
    // have fallen under the bar — so the moved round is checked before it is
    // written, and a round that still derives nothing is left for prune.
    let n = 0;
    try {
      n = answersForRound(r.type, next, metric).length;
    } catch {
      n = 0;
    }
    if (n < (getType(r.type)?.minAnswers ?? MIN_ANSWERS)) {
      empty += 1;
      continue;
    }

    const title = titleFor(r.type, next, metric, r.title);
    moved += 1;
    if (examples.length < 5) examples.push({ from: r.title, to: title });
    if (!dry) {
      update.run(json, title, r.id);
      taken.delete(`${r.type}|${r.params}|${r.metric}`);
      taken.set(key, r.id);
    }
  }

  return c.json({
    checked: rows.length,
    dry,
    renamed: work.length,
    // Rounds this pass did not reach. A round it could neither move nor merge
    // is counted here too, because it is still renamed and will come back on
    // the next pass — so a caller looping on this stops when moved + merged
    // is zero, not when remaining is.
    remaining: Math.max(work.length - batch.length, 0),
    moved,
    merged,
    empty,
    examples,
  });
});

// POST /api/tenable/admin/rounds/retitle — recompute the stored title of
// every selected round of a type from the type's own title().
//
// A round's title is frozen into the row when it is selected, so changing the
// wording in code renames nothing that is already in the picker. Re-selecting
// is not the answer: a round a game has played cannot be deleted, so a
// deselect-and-bulk would roll back on the first one anyone has played.
//
// Only the title is touched. Params, metric and answers are what the round IS;
// the title is how it reads, and that is all this changes.
tenableRouter.post("/admin/rounds/retitle", (c) => {
  const only = c.req.query("type");
  const rows = sqlite
    .prepare(
      `SELECT id, type, params, metric, title FROM tenable_rounds
       WHERE category = 'football' AND (? IS NULL OR type = ?)
       ORDER BY id`,
    )
    .all(only ?? null, only ?? null) as {
    id: number; type: string; params: string; metric: string; title: string;
  }[];

  const update = sqlite.prepare(`UPDATE tenable_rounds SET title = ? WHERE id = ?`);
  let renamed = 0;
  const examples: { from: string; to: string }[] = [];
  const tx = sqlite.transaction(() => {
    for (const r of rows) {
      const next = titleFor(r.type, JSON.parse(r.params), asMetric(r.metric), r.title);
      if (next === r.title) continue;
      update.run(next, r.id);
      renamed++;
      if (examples.length < 5) examples.push({ from: r.title, to: next });
    }
  });
  tx();
  return c.json({ checked: rows.length, renamed, examples });
});

tenableRouter.delete("/admin/rounds/:id", (c) => {
  const id = parseInt(c.req.param("id"), 10);
  return c.json(dropRound(id));
});

// Taking a round out of the pool. Deleting the row is the usual way, but a
// round a game has already played CANNOT be deleted — game_round_instances
// references it ON DELETE RESTRICT, deliberately, so a recording keeps the
// round it was a recording of. Deselecting it does the job the caller actually
// wanted: the round stops being offered, and the game that played it still
// knows what it played.
export function dropRound(id: number): { ok: true; deleted: boolean; unscheduled: number } {
  const tx = sqlite.transaction(() => {
    // Either way the schedule must let go of it first, or a scheduled date
    // points at a round that is gone or no longer served.
    const unscheduled = sqlite
      .prepare(`DELETE FROM tenable_schedule WHERE round_id = ?`).run(id).changes;
    try {
      sqlite.prepare(`DELETE FROM tenable_rounds WHERE id = ?`).run(id);
      return { ok: true as const, deleted: true, unscheduled };
    } catch {
      sqlite.prepare(`UPDATE tenable_rounds SET enabled = 0 WHERE id = ?`).run(id);
      return { ok: true as const, deleted: false, unscheduled };
    }
  });
  return tx();
}

// GET /api/tenable/admin/rounds — everything selected (for the schedule picker).
tenableRouter.get("/admin/rounds", (c) => {
  const category = c.req.query("category") ?? "football";
  const rows = sqlite
    .prepare(
      `SELECT id, type, params, metric, title, answer_count, enabled
       FROM tenable_rounds WHERE category = ? ORDER BY type, title`,
    )
    .all(category) as { type: string; params: string; metric: string; title: string }[];
  return c.json(
    rows.map((r) => {
      const params = JSON.parse(r.params);
      return { ...r, params, title: titleFor(r.type, params, asMetric(r.metric), r.title) };
    }),
  );
});

// ── Admin: General ───────────────────────────────────────────────────────────
//
// A different shape of admin from football's, because the rounds are a
// different shape. Football's screens browse a space of rounds the data already
// implies and tick the good ones; this one is an editor, because nothing
// implies the ten longest rivers until somebody writes them down.

tenableRouter.get("/admin/general/rounds", (c) =>
  c.json({ data: generalRounds(), topics: GENERAL_TOPICS }));

tenableRouter.get("/admin/general/rounds/:slug", (c) => {
  const slug = c.req.param("slug");
  const round = generalRounds().find((r) => r.slug === slug);
  if (!round) return c.json({ error: "Unknown round" }, 404);
  return c.json({ round, answers: generalAnswers(slug) });
});

const generalBody = z.object({
  slug: z.string().min(1),
  topic: z.string().min(1),
  title: z.string().min(1),
  ordered: z.boolean(),
  unit: z.string().nullable().optional(),
  answers: z.array(
    z.object({
      name: z.string(),
      aliases: z.array(z.string()).default([]),
      value: z.number().default(0),
      display: z.string().nullable().optional(),
    }),
  ),
});

tenableRouter.put("/admin/general/rounds/:slug", zValidator("json", generalBody), (c) => {
  const b = c.req.valid("json");
  try {
    const saved = saveGeneralRound({
      slug: c.req.param("slug") === "new" ? b.slug : c.req.param("slug"),
      topic: b.topic,
      title: b.title,
      ordered: b.ordered,
      unit: b.unit ?? null,
      answers: b.answers.map((a) => ({
        name: a.name,
        aliases: a.aliases,
        value: a.value,
        display: a.display ?? null,
      })),
    });
    return c.json({ ok: true, ...saved });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Could not save" }, 400);
  }
});

tenableRouter.delete("/admin/general/rounds/:slug", (c) => {
  try {
    return c.json({ ok: true, ...deleteGeneralRound(c.req.param("slug")) });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Could not delete" }, 400);
  }
});

// The rounds a brand new host is offered first. Household names, and between
// them one of each kind the apps' introduction has just described. By title,
// because ids differ between databases; one that has been renamed or disabled
// is left out of the list rather than breaking it. Football only, like the rest
// of the introduction.
const STARTER_ROUNDS = [
  "Premier League players (most goals of all time)",
  "Brazilian players who have won the World Cup",
  "Arsenal players (10 different nationalities)",
  "The 2008 Ballon d'Or final ranking",
  "English players who have won the Champions League",
  "England's 2006 World Cup squad",
  // Held back for a game of younger players, who may have lost some of those.
  "Premier League players (most appearances of all time)",
  "Manchester City players who have won the Premier League",
  "Real Madrid players (10 different nationalities)",
  "English Premier League players (most goals)",
  "Spanish players who have won the Champions League",
  "Chelsea players (10 different nationalities)",
];

/** The year a picker is asking from, if its game has one. */
function bornFromQuery(c: Context): number | null {
  const year = Number.parseInt(c.req.query("bornFrom") ?? "", 10);
  return year >= 1900 && year <= 2020 ? year : null;
}

function roundsIn(category: string, bornFrom: number | null = null) {
  // Which rounds have been played before, across every room rather than this
  // one. The question the host is actually asking is "have we done this on the
  // podcast yet", and the answer does not depend on which room they happen to
  // be sitting in tonight.
  //
  // Only instances that started count. Freezing a round and then picking a
  // different one leaves a `pending` instance behind, and that is a round
  // nobody has played.
  const rows = sqlite
    .prepare(
      `SELECT r.id AS round_id, r.type, r.params, r.metric, r.title, r.answer_count, r.birth_years,
              s.date AS date,
              COALESCE(p.n, 0) AS played_count, p.last_at AS last_played_at
       FROM tenable_rounds r
       LEFT JOIN tenable_schedule s ON s.round_id = r.id
       LEFT JOIN (
         SELECT round_id, COUNT(*) AS n, MAX(created_at) AS last_at
         FROM game_round_instances
         WHERE started_at_ms IS NOT NULL
         GROUP BY round_id
       ) p ON p.round_id = r.id
       WHERE r.category = ? AND r.enabled = 1
       ORDER BY s.date IS NULL, s.date ASC, r.title ASC`,
    )
    .all(category) as {
    round_id: number;
    type: string;
    params: string;
    metric: string;
    title: string;
    answer_count: number;
    date: string | null;
    played_count: number;
    last_played_at: string | null;
    birth_years: string | null;
  }[];

  return rows.flatMap((r) => {
    const params = JSON.parse(r.params) as Record<string, string>;
    // Too few young enough to fill the board, so it is not offered. One not
    // counted yet is, and choosing it gets a straight answer instead.
    const answerCount =
      bornFrom != null && category === "football" && r.birth_years != null
        ? countBornFrom(r.birth_years, bornFrom)
        : r.answer_count;
    if (answerCount < ROUND_SIZE && answerCount !== r.answer_count) return [];
    return [{
      roundId: r.round_id,
      category,
      date: r.date,
      type: r.type,
      title: titleFor(r.type, params, asMetric(r.metric), r.title),
      metric: asMetric(r.metric),
      ordered: isOrdered(r.type, params),
      target: ROUND_SIZE,
      answerCount,
      // Served rather than worked out on each phone, so iOS, Android and
      // anything later cannot drift into labelling the same round two
      // different ways.
      difficulty: difficultyOf(answerCount),
      playedCount: r.played_count,
      lastPlayedAt: r.last_played_at,
    }];
  });
}

// ── The pool a room picks from ───────────────────────────────────────────────
// GET /api/tenable/rounds?category=general
//
// Separate from /schedule/rounds, which is the solo web game's calendar and
// answers "what is today's round". A room does not want a calendar: the host
// picks any round of whichever category they fancy, and the new categories have
// no schedule at all.
//
// Football still comes back scheduled-first so the list opens on the rounds
// that have been vetted by being scheduled, with the rest behind them — there
// are a couple of thousand, and the picker is a search box.
tenableRouter.get("/rounds", (c) => {
  const category = c.req.query("category") ?? "football";
  if (!getCategory(category)) return c.json({ error: "Unknown category" }, 404);
  return c.json(roundsIn(category, bornFromQuery(c)));
});

// GET /api/tenable/rounds/types — the first thing a host picks from.
//
// Thousands of rounds in one list only works for somebody who already knows
// what they are looking for. Grouped by what the board asks of the room, in
// the same kinds the apps' introduction teaches, and served rather than
// built on the phone so a new type turns up without a release.
tenableRouter.get("/rounds/types", (c) => {
  const kinds = ["Top ten", "Any ten", "All different", "Not football"];
  const byType = new Map<string, ReturnType<typeof roundsIn>>();
  for (const category of TENABLE_CATEGORIES) {
    for (const round of roundsIn(category.slug, bornFromQuery(c))) {
      const list = byType.get(round.type);
      if (list) list.push(round);
      else byType.set(round.type, [round]);
    }
  }
  return c.json(
    [...byType]
      .map(([slug, rounds]) => ({
        slug,
        label: getType(slug)?.label ?? slug,
        // A real one, the most played and then the biggest pool, so what is
        // shown is a round that exists, worded the way the board will word it.
        example: rounds.reduce((best, r) =>
          (r.playedCount - best.playedCount || r.answerCount - best.answerCount) > 0 ? r : best,
        ).title,
        kind:
          rounds[0].category !== "football" ? "Not football"
          : uniqueNationality(slug) ? "All different"
          : rounds[0].ordered ? "Top ten"
          : "Any ten",
        rounds: rounds.length,
      }))
      .sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || b.rounds - a.rounds),
  );
});

// GET /api/tenable/rounds/starters — a handful to choose a first game from.
//
// Somebody who has never played cannot pick from five thousand rounds, and an
// "easy" grade is no help on its own: it means a big pool, so it happily
// offers Wigan Athletic's non-English players. Chosen here rather than in the
// apps so the list can change without a release. See STARTER_ROUNDS.
tenableRouter.get("/rounds/starters", (c) => {
  const football = roundsIn("football", bornFromQuery(c));
  return c.json(
    STARTER_ROUNDS.flatMap((title) => football.find((r) => r.title === title) ?? []).slice(0, 6),
  );
});

// ── Schedule ─────────────────────────────────────────────────────────────────
tenableRouter.get("/schedule", (c) => {
  const rows = sqlite
    .prepare(
      `SELECT s.id, s.date, s.round_id, r.title, r.type, r.metric
       FROM tenable_schedule s
       LEFT JOIN tenable_rounds r ON r.id = s.round_id
       ORDER BY s.date ASC`,
    )
    .all();
  return c.json(rows);
});

tenableRouter.put(
  "/schedule/:date",
  zValidator("json", z.object({ roundId: z.number().int() })),
  (c) => {
    const date = c.req.param("date");
    const { roundId } = c.req.valid("json");
    const existing = sqlite.prepare(`SELECT id FROM tenable_schedule WHERE date = ?`).get(date);
    if (existing) {
      sqlite.prepare(`UPDATE tenable_schedule SET round_id = ? WHERE date = ?`).run(roundId, date);
    } else {
      sqlite.prepare(`INSERT INTO tenable_schedule (date, round_id) VALUES (?, ?)`).run(date, roundId);
    }
    return c.json({ ok: true });
  },
);

// POST /api/tenable/schedule/auto-assign — schedule every selected round that
// isn't already on the calendar, onto consecutive free days, in one
// transaction. The client used to issue one request per round, which took
// minutes through the proxy and aborted part-way on any blip or deploy.
tenableRouter.post(
  "/schedule/auto-assign",
  zValidator("json", z.object({ startDate: z.string().optional() }).optional()),
  (c) => {
    const scheduled = sqlite
      .prepare(`SELECT date, round_id FROM tenable_schedule`)
      .all() as { date: string; round_id: number | null }[];
    const takenDates = new Set(scheduled.map((s) => s.date));
    const scheduledRounds = new Set(scheduled.map((s) => s.round_id));

    const pool = (sqlite.prepare(`SELECT id FROM tenable_rounds`).all() as { id: number }[])
      .filter((r) => !scheduledRounds.has(r.id));
    if (pool.length === 0) return c.json({ assigned: 0, from: null, to: null });

    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }

    const today = new Date().toISOString().slice(0, 10);
    const latest = scheduled.length
      ? scheduled.map((s) => s.date).sort().at(-1)!
      : today;
    const addDays = (d: string, n: number) => {
      const dt = new Date(`${d}T00:00:00Z`);
      dt.setUTCDate(dt.getUTCDate() + n);
      return dt.toISOString().slice(0, 10);
    };
    // A fresh schedule starts TODAY, so there's something playable immediately
    // (the gameplay endpoint only serves rounds dated today or earlier).
    // Otherwise carry on the day after the last scheduled round.
    const start = c.req.valid("json")?.startDate
      ?? (scheduled.length === 0 ? today : addDays(latest >= today ? latest : today, 1));

    const insert = sqlite.prepare(
      `INSERT INTO tenable_schedule (date, round_id) VALUES (?, ?)`,
    );
    let offset = 0;
    let first: string | null = null;
    let last: string | null = null;
    const tx = sqlite.transaction(() => {
      for (const r of pool) {
        let date: string;
        do { date = addDays(start, offset++); } while (takenDates.has(date));
        takenDates.add(date);
        insert.run(date, r.id);
        first ??= date;
        last = date;
      }
    });
    tx();

    return c.json({ assigned: pool.length, from: first, to: last });
  },
);

tenableRouter.delete("/schedule/:date", (c) => {
  sqlite.prepare(`DELETE FROM tenable_schedule WHERE date = ?`).run(c.req.param("date"));
  return c.json({ ok: true });
});

tenableRouter.delete("/schedule", (c) => {
  sqlite.prepare(`DELETE FROM tenable_schedule`).run();
  return c.json({ ok: true });
});

// POST /api/tenable/verify — a guess that isn't on the board yet.
//
// The player may be a genuine answer we simply haven't scraped. Resolve (or
// scrape) them, make sure they have career statistics, then RECOMPUTE the
// round. Because answers are derived live, a qualifying newcomer slots into
// their rightful rank and pushes the weakest answer off the board on its own.
tenableRouter.post(
  "/verify",
  zValidator("json", z.object({ roundId: z.number().int(), name: z.string().min(2) })),
  async (c) => {
    const { roundId, name } = c.req.valid("json");
    const round = sqlite
      .prepare(`SELECT type, params, metric FROM tenable_rounds WHERE id = ?`)
      .get(roundId) as { type: string; params: string; metric: string } | undefined;
    if (!round) return c.json({ error: "Unknown round" }, 404);

    const params = JSON.parse(round.params) as Record<string, string>;
    const metric = asMetric(round.metric);

    // The question typed back as an answer. On a board of ten Johnsons the
    // word "Johnson" fits every one of them and tells them apart from none,
    // so it is not a player to go and look up — refused here as well as in
    // the multiplayer game, because the solo game comes through this door.
    const own = roundOwnName(round.type, params);
    // ...unless it is somebody's WHOLE name. Víctor, of Atlético Mineiro, is
    // on the board of Victors and has nothing else to be typed. See the
    // mononym note in submitGuess: the two doors have to agree about this.
    // Whether he is actually an answer to this round is decided below, the
    // same way it is for anyone else.
    // dbFootballerByName and not a LIKE: the word is "Victor" and the man is
    // "Víctor", so the accent-folding the matcher already does is the whole
    // job. The name it finds is read back and compared, because that function
    // is happy to return a player the word only partly names, and a partial
    // name is precisely what is being refused here.
    const mononymId = own ? dbFootballerByName(own) : null;
    const mononym =
      mononymId == null
        ? null
        : (sqlite.prepare(`SELECT name FROM footballers WHERE id = ?`).get(mononymId) as
            { name: string } | undefined) ?? null;
    if (own && norm(name) === norm(own) && (!mononym || norm(mononym.name) !== norm(own)))
      return c.json({ valid: false, reason: "names_the_round" });
    if (onlyGivesBack(name, roundGiveaway(round.type, params)))
      return c.json({ valid: false, reason: "names_the_round" });

    const clubHint = params.club ?? params.clubA ?? "";

    let fid: number | null = null;
    try {
      fid = dbFootballerByName(name);
      if (fid == null) {
        const resolved = await resolveOrCreateFootballer(name, clubHint);
        fid = resolved.id;
      }
    } catch {
      return c.json({ valid: false, reason: "lookup_failed" });
    }
    if (fid == null) return c.json({ valid: false, reason: "not_found" });

    // A player can exist without career statistics (scraped before that landed,
    // or their page had no table) — fill them in so they can qualify.
    const hasStats = (sqlite
      .prepare(`SELECT COUNT(*) AS n FROM career_statistics WHERE footballer_id = ?`)
      .get(fid) as { n: number }).n;
    if (!hasStats) {
      const row = sqlite
        .prepare(`SELECT wikipedia_url FROM footballers WHERE id = ?`)
        .get(fid) as { wikipedia_url: string } | undefined;
      if (row?.wikipedia_url) {
        try {
          const scraped = await scrapeWikipedia(row.wikipedia_url);
          await replaceCareerStatistics(fid, scraped.league_stats ?? []);
        } catch { /* fall through — they just won't qualify */ }
      }
    }

    const answers = answersForRound(round.type, params, metric);
    const ordered = isOrdered(round.type, params);
    const valid = answers.some((a) => a.footballer_id === fid);

    // Where they actually sit, so a guess just off the board can be told how
    // close it was ("12th, 54 goals") rather than a flat "not on the list".
    const placing = valid ? null : rankOf(round.type, params, metric, fid);
    const footballer = sqlite
      .prepare(`SELECT id, name, photo_url FROM footballers WHERE id = ?`)
      .get(fid) as { id: number; name: string; photo_url: string | null } | undefined;

    return c.json({
      valid,
      footballerId: fid,
      footballer,
      rank: placing?.rank ?? null,
      value: placing?.value ?? null,
      unit: placing?.unit ?? null,
      display: placing?.display ?? null,
      metric,
      nearMiss: placing ? placing.rank <= NEAR_MISS_WINDOW : false,
      // The refreshed board, so the client can re-render after a displacement.
      answers: answers.map((a, i) => ({ ...a, rank: ordered ? i + 1 : null })),
    });
  },
);

// ── Gameplay ─────────────────────────────────────────────────────────────────
// GET /api/tenable/schedule/rounds — every scheduled round, metadata only.
//
// Metadata only is the important part: computing answers for all of them took
// 40s and 3MB and blew the proxy timeout. Answers are fetched one round at a
// time below, so any day can be opened without paying for all of them.
tenableRouter.get("/schedule/rounds", (c) => {
  const rows = sqlite
    .prepare(
      `SELECT s.date, r.id AS round_id, r.type, r.params, r.metric, r.title, r.answer_count
       FROM tenable_schedule s
       JOIN tenable_rounds r ON r.id = s.round_id
       ORDER BY s.date ASC`,
    )
    .all() as {
    date: string;
    round_id: number;
    type: string;
    params: string;
    metric: string;
    title: string;
    answer_count: number;
  }[];

  return c.json(
    rows.map((r) => ({
      date: r.date,
      roundId: r.round_id,
      type: r.type,
      title: titleFor(r.type, JSON.parse(r.params), asMetric(r.metric), r.title),
      metric: asMetric(r.metric),
      ordered: isOrdered(r.type, JSON.parse(r.params)),
      target: ROUND_SIZE,
      answerCount: r.answer_count,
      // So the solo game can refuse it before it ever asks the server. See
      // roundOwnName.
      ownName: roundOwnName(r.type, JSON.parse(r.params)),
      giveaway: roundGiveaway(r.type, JSON.parse(r.params)),
    })),
  );
});

// GET /api/tenable/schedule/rounds/:roundId/answers — one round's answers.
tenableRouter.get("/schedule/rounds/:roundId/answers", (c) => {
  const roundId = parseInt(c.req.param("roundId"), 10);
  if (isNaN(roundId)) return c.json({ error: "Invalid round" }, 400);

  const row = sqlite
    .prepare(
      `SELECT r.type, r.params, r.metric, s.date
       FROM tenable_rounds r
       LEFT JOIN tenable_schedule s ON s.round_id = r.id
       WHERE r.id = ?`,
    )
    .get(roundId) as { type: string; params: string; metric: string; date: string | null } | undefined;
  if (!row) return c.json({ error: "Unknown round" }, 404);

  const metric = asMetric(row.metric);
  const params = JSON.parse(row.params) as Record<string, string>;
  const ordered = isOrdered(row.type, params);
  const answers = answersForRound(row.type, params, metric);

  const ids = answers.map((a) => a.footballer_id).filter((x): x is number => x != null);
  const clues = cluesForFootballers(ids, leagueNamedBy(row.type, params));
  // Sent so the browser's matches() can use the real surname rather than the
  // last word of the name, exactly as the server's matchesName does. Without
  // it the solo game and the multiplayer game accept different guesses for the
  // same board — the drift nameMatch.ts warns about at the top.
  const surnames = surnamesForFootballers(ids);

  // The clue a board would carry, which is the career clue without the club
  // the question already named — see clueForBoard.
  const clueOf = (id: number | null) => {
    const clue = id != null ? clues.get(id) : undefined;
    return clue ? clueForBoard(row.type, params, clue) : null;
  };

  return c.json({
    roundId,
    ordered,
    target: ROUND_SIZE,
    impliedClues: impliedCluesFor(row.type, params),
    answers: answers.map((a, i) => ({
      ...a,
      rank: ordered ? i + 1 : null,
      surname: a.footballer_id != null ? surnames.get(a.footballer_id) ?? null : null,
      clue: clueOf(a.footballer_id),
    })),
  });
});

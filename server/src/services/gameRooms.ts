import { randomBytes } from 'node:crypto'
import { wakeRoom } from './roomWaiters.ts'
import { sqlite } from '../db/client.ts'
import {
  answersForRound,
  fillable,
  authoredOrder,
  categoryOf,
  cluesForFootballers,
  clueForBoard,
  leagueNamedBy,
  leagueUnknownFor,
  moveCluesFor,
  impliedCluesFor,
  clueFieldsFor,
  isOrdered,
  asksHeight,
  roundGiveaway,
  roundOwnName,
  surnamesForFootballers,
  titleFor,
  uniqueNationality,
  ROUND_SIZE,
  type Metric,
  type TenableAnswer,
} from './tenable.ts'
import { isPlaceExactly, matchesName, matchesPlace, nameBeside, nameWithout, norm, onlyGivesBack, surnameOf } from './nameMatch.ts'
import { parseAliases } from './general.ts'
import { reduceEvents, type BoardState, type ReplayEvent, type TakenHint } from './boardReplay.ts'
import { resolveOrCreateFootballer, careerMatchesHint, rejectArticle } from './playerImport.ts'
import { WIKI_HEADERS } from './scraper.ts'
import { fillSilentFields, missingSilentFields } from './footballers.ts'
import { heightLabel } from './randomLists.ts'
import { rosterSexForArticle, rosterVerdict, type RosterVerdict } from './rosterLookup.ts'
import { moderateMessage } from './moderation.ts'

// Private multiplayer rooms. See migrations 0087-0089 for the data model and
// the invariants; this file enforces them.
//
// Writes that change the game go through sqlite.transaction() and bump
// state_version in the same transaction, so a client can always tell whether
// it has missed something. Raw SQL rather than Drizzle inside those blocks:
// better-sqlite3 transactions are synchronous and Drizzle's API is not.

// How far past the board we freeze, so a wrong answer can still be told where
// it placed — "57th, 112 goals" — without running a query mid-round.
//
// 200 rather than 50 because at 50 most wrong answers were real players who
// simply fell outside it, and the game had nothing to say about them. These
// are ORDER BY ... LIMIT queries; 200 costs what 50 costs, and 200 rows per
// round instance is nothing.
//
// Deepening this cannot cost anybody a hit. The matcher reads the snapshot
// ORDER BY rank and takes the lowest-ranked unfound match, so a new row at
// rank 150 can only ever win when no lower-ranked answer matched at all.
const SNAPSHOT_DEPTH = 200

// No vowels (so a code can never spell something unfortunate) and no 0/O/1/I,
// because these get read aloud over a video call and typed by someone else.
const CODE_ALPHABET = '23456789BCDFGHJKMNPQRSTVWXYZ'
const CODE_LENGTH = 6

export type Verdict = 'hit' | 'near' | 'duplicate' | 'miss'

export interface GuessResult {
  verdict: Verdict
  /// On a miss: the player the DATABASE knows by that name, if any.
  ///
  /// "wrong" and "never heard of them" are different answers, and a miss
  /// alone cannot tell them apart. A name the database knows but which is not
  /// in this round's frozen answers either does not qualify for the round, or
  /// was added after it kicked off — and a player added mid-round can never
  /// appear on a board that was settled at the freeze.
  known: string | null
  /// A miss whose name has just been queued for a Wikipedia lookup, which
  /// can still land on THIS board and score.
  ///
  /// Without this the only honest answer the client could give was a flat
  /// "no player called Steele" — and then Jason Steele would appear on the
  /// board as a correct answer a few seconds later, having been learned and
  /// placed by the background resolver. The guess was not wrong; the answer
  /// was premature.
  checking: boolean
  rank: number | null
  value: number | null
  unit: string | null
  name: string | null
  replayed: boolean
  /// Every answer this one guess filled, by name.
  ///
  /// Almost always one, and the interesting case is the other one: a surname
  /// several players on the board share. "Hughes" on Northern Irish Premier
  /// League appearances is both Aaron and Michael, and sweepAnswers has
  /// always given the guesser both — silently, in a feed that shows one chip
  /// and a board where two rows go green at once with nothing joining them
  /// up. Reported here so the room can be told.
  ///
  /// Empty on anything but a hit, and on a replay: a resent guess scored
  /// nothing the first answer did not already score, and announcing it twice
  /// would be announcing a dropped connection.
  swept: string[]
  /// A miss nobody can stand behind: he fits the round, and our record of
  /// where his club played has a hole where the answer would be. Absent
  /// means false.
  unconfirmed?: boolean
  stateVersion: number
  complete: boolean
}

/** The number to quote beside a placing, or null when the round has none.
 *
 *  A zero with no unit is how a Ballon d'Or ranking says "there is no number
 *  here". Sent as 0, the toast gave it the round's metric: "12th, 0 goals".
 *  Dropped here as well as in the apps so installed builds are right too. */
export function quotableValue(value: number | null | undefined, unit: string | null | undefined): number | null {
  if (value == null || (value === 0 && !unit)) return null
  return value
}

function randomCode(): string {
  const bytes = randomBytes(CODE_LENGTH)
  let out = ''
  for (let i = 0; i < CODE_LENGTH; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length]
  return out
}

// ── Events ──────────────────────────────────────────────────────────────────
// Only ever called from inside a transaction: seq is MAX(seq)+1, which is safe
// because SQLite serialises writers, and the event has to land atomically with
// the change it describes.
function appendEvent(
  instanceId: number,
  tMs: number,
  type: string,
  actorParticipantId: number | null,
  payload: Record<string, unknown>,
): void {
  const { next } = sqlite
    .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM game_events WHERE instance_id = ?')
    .get(instanceId) as { next: number }
  sqlite
    .prepare(
      `INSERT INTO game_events (instance_id, seq, t_ms, type, actor_participant_id, payload)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(instanceId, next, tMs, type, actorParticipantId, JSON.stringify(payload))
}

function bumpVersion(roomId: number): number {
  sqlite.prepare('UPDATE game_rooms SET state_version = state_version + 1 WHERE id = ?').run(roomId)
  const { state_version } = sqlite
    .prepare('SELECT state_version FROM game_rooms WHERE id = ?')
    .get(roomId) as { state_version: number }
  // Every held request on this room, released. Here rather than beside the
  // four places that broadcast, because all twenty-one writes that move the
  // version are changes somebody is waiting for, and a notifier covering
  // only some of them reads as a dead room. See roomWaiters.
  wakeRoom(roomId)
  return state_version
}

// ── Rooms ───────────────────────────────────────────────────────────────────

export interface RoomRow {
  id: number
  code: string
  livekit_room: string
  host_user_id: number
  name: string | null
  status: string
  max_players: number
  state_version: number
  /// 0 for a game created without video. Set once and never changed — the
  /// clients never dial LiveKit at all, so turning it on later would mean
  /// reconnecting everybody mid-game.
  video_enabled: number
  /// 'collaborate' or 'turns'. See 0150_game_mode_and_lives.sql.
  mode: GameMode
  /// Wrong answers allowed per round: the room's in collaborate, each
  /// player's in turns. Null is unlimited.
  lives: number | null
  /// Only players born in or after this year. Null is everybody.
  born_from: number | null
}

export type GameMode = 'collaborate' | 'turns'

export function roomByCode(code: string): RoomRow | null {
  return (sqlite
    .prepare('SELECT * FROM game_rooms WHERE code = ?')
    .get(code.toUpperCase()) as RoomRow | undefined) ?? null
}

export function createRoom(
  host: { id: number; displayName: string },
  name?: string,
  video = true,
  rules: { mode?: GameMode; lives?: number | null; bornFrom?: number | null } = {},
): RoomRow {
  // Retry on the astronomically unlikely code collision rather than pretending
  // it cannot happen; 28^6 is large but the UNIQUE constraint is the authority.
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = randomCode()
    try {
      const created = sqlite.transaction(() => {
        const info = sqlite
          .prepare(
            `INSERT INTO game_rooms (code, livekit_room, host_user_id, name, max_players, video_enabled, mode, lives, born_from)
             VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
          )
          // The livekit_room name is allocated either way. It costs nothing,
          // it keeps the column NOT NULL and UNIQUE as it has always been,
          // and nothing ever dials it on a room with video off.
          .run(
            code,
            `gtl-${code}-${randomBytes(4).toString('hex')}`,
            host.id,
            name ?? null,
            video ? 1 : 0,
            rules.mode ?? 'collaborate',
            rules.lives ?? null,
            rules.bornFrom ?? null,
          )
        const roomId = Number(info.lastInsertRowid)
        sqlite
          .prepare(
            `INSERT INTO game_participants (room_id, user_id, display_name, role, slot)
             VALUES (?, ?, ?, 'host', 0)`,
          )
          .run(roomId, host.id, host.displayName)
        return roomId
      })()
      return sqlite.prepare('SELECT * FROM game_rooms WHERE id = ?').get(created) as RoomRow
    } catch (err) {
      if (String(err).includes('UNIQUE') && attempt < 9) continue
      throw err
    }
  }
  throw new Error('Could not allocate a room code')
}

export interface ParticipantRow {
  id: number
  room_id: number
  user_id: number | null
  display_name: string
  role: string
  slot: number
  left_at: string | null
  /// 1 when the host removed them, which is a different thing from leaving:
  /// it survives a rejoin attempt. See 0093_participant_removed.sql.
  removed: number
  /// The phone this seat was taken on, when it had a push token to give.
  /// What lets a guest — who has no account to be recognised by — come back
  /// to the seat they already had. See 0116_participant_device.sql.
  device_id: number | null
  /// The last time this seat's app was awake, written by the state poll.
  /// NULL means nothing has polled since the column existed, which is read as
  /// present rather than as an absence. See markSeen.
  last_seen_at: string | null
}

/**
 * Note that this seat's phone is awake, and say whether it had been away.
 *
 * Called from the state poll. That is deliberate rather than lazy: reopening
 * the app restores the saved seat and fetches state, and makes no other call,
 * so the poll is the one place a return is visible — no new endpoint, and no
 * app update on anybody's phone before the ping starts working.
 *
 * The threshold is a floor rather than a promise. A phone that backgrounds
 * while the call's audio is still live goes on polling and so never looks
 * away, which is the right answer — they did not leave the game, they put the
 * screen in a pocket. What this does catch is the app being killed, the phone
 * dying, and the morning after.
 */
export function markSeen(participantId: number, awayMinutes: number): boolean {
  // One query for the question, because the answer has to be read BEFORE the
  // write that destroys it.
  const row = sqlite
    .prepare(
      `SELECT last_seen_at IS NOT NULL AND last_seen_at < datetime('now', ?) AS away
         FROM game_participants WHERE id = ?`,
    )
    .get(`-${awayMinutes} minutes`, participantId) as { away: number } | undefined
  if (!row) return false
  sqlite
    .prepare("UPDATE game_participants SET last_seen_at = datetime('now') WHERE id = ?")
    .run(participantId)
  // Deliberately not a bumpVersion. Presence is not part of the state every
  // client watches, and bumping it here would have four polling phones
  // invalidating each other's snapshots for ever.
  return row.away === 1
}

/**
 * Tie a phone to the seat it is sitting in.
 *
 * A first-time player's phone only learns its push token after it has joined,
 * because the permission prompt is asked inside the room. The seat was taken
 * without a device by then, and nothing went back to fill it in, so a ping
 * meant for one player had nowhere to go for exactly the people playing for
 * the first time.
 */
export function seatOnDevice(participantId: number, deviceId: number): void {
  sqlite
    .prepare('UPDATE game_participants SET device_id = ? WHERE id = ? AND device_id IS NULL')
    .run(deviceId, participantId)
}

export function participantsOf(roomId: number): ParticipantRow[] {
  return sqlite
    .prepare('SELECT * FROM game_participants WHERE room_id = ? ORDER BY slot')
    .all(roomId) as ParticipantRow[]
}

/// How recently somebody must have polled to count as being in the room.
///
/// `left_at` only answers a different question. It is set when a player taps
/// leave, and almost nobody does — they lock the phone, or the app goes to
/// the background, or the battery dies mid-round. Every one of those leaves a
/// row that says the person is still sitting there, which is why a room full
/// of absent people looks identical to a room full of present ones.
///
/// last_seen_at is the honest signal, because GET /state stamps it and every
/// client in a room polls: every ten seconds with video carrying the state
/// broadcast, every second and a half without. A minute is therefore six
/// missed polls at worst — wide enough that a slow network or a phone
/// changing masts does not blink somebody out of the room, narrow enough that
/// putting the phone down shows within a round.
const ACTIVE_SECONDS = 60

/// Who is actually here, now, by participant id.
///
/// One query for the whole room rather than a comparison per row: the cutoff
/// is computed by SQLite from the same clock that wrote the timestamps, which
/// is the only clock that can be trusted to agree with them.
function activeIds(roomId: number): Set<number> {
  const rows = sqlite
    .prepare(
      `SELECT id FROM game_participants
        WHERE room_id = ? AND last_seen_at IS NOT NULL
          AND last_seen_at > datetime('now', ?)`,
    )
    .all(roomId, `-${ACTIVE_SECONDS} seconds`) as { id: number }[]
  return new Set(rows.map((r) => r.id))
}

export class RoomError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409) {
    super(message)
  }
}

// Join by code with a display name. userId is optional on purpose: guests are
// the point of this feature, and requiring a signup from the friend you are
// already on a call with is how you end up playing on your own.
export function joinRoom(
  code: string,
  displayName: string,
  opts: { userId?: number | null; platform?: string | null; deviceId?: number | null } = {},
): { room: RoomRow; participant: ParticipantRow } {
  const room = roomByCode(code)
  if (!room) throw new RoomError('No such room', 404)
  if (room.status === 'ended') throw new RoomError('That game has finished', 409)

  const participant = sqlite.transaction(() => {
    // Who this is, by whatever the caller can prove. An account first, since
    // it survives a new phone; otherwise the handset, which is all a guest
    // has — and without it this used to recognise nobody, so every guest
    // rejoin took a second seat and left the first one on the list forever.
    const existing = (opts.userId != null
      ? sqlite
          .prepare('SELECT * FROM game_participants WHERE room_id = ? AND user_id = ?')
          .get(room.id, opts.userId)
      : opts.deviceId != null
        ? sqlite
            .prepare(
              `SELECT * FROM game_participants
                WHERE room_id = ? AND device_id = ? AND user_id IS NULL
                ORDER BY slot LIMIT 1`,
            )
            .get(room.id, opts.deviceId)
        : undefined) as ParticipantRow | undefined

    // Removed means removed. Without this the host's only sanction lasts
    // exactly as long as it takes the removed player to tap Join again.
    if (existing?.removed) throw new RoomError('You were removed from that game', 403)
    // Rejoining is not a new seat — it keeps the slot, so tile order in a
    // recording survives someone's phone dying. The name comes along, because
    // the one just typed is the one they want on their card.
    if (existing) {
      sqlite
        .prepare(
          `UPDATE game_participants
           SET left_at = NULL, display_name = ?, device_id = COALESCE(device_id, ?) WHERE id = ?`,
        )
        .run(displayName, opts.deviceId ?? null, existing.id)
      bumpVersion(room.id)
      return sqlite.prepare('SELECT * FROM game_participants WHERE id = ?').get(existing.id) as ParticipantRow
    }

    const taken = new Set(
      (sqlite.prepare('SELECT slot FROM game_participants WHERE room_id = ?').all(room.id) as { slot: number }[])
        .map((r) => r.slot),
    )
    // Lowest free index, with no ceiling unless the room asks for one.
    // max_players of 0 means unlimited, which is every room — the column is
    // kept for a host-set cap that does not exist yet.
    let slot = 0
    while (taken.has(slot)) slot++
    if (room.max_players > 0 && slot >= room.max_players) {
      throw new RoomError('That game is full', 409)
    }

    const info = sqlite
      .prepare(
        `INSERT INTO game_participants (room_id, user_id, display_name, role, slot, platform, device_id)
         VALUES (?, ?, ?, 'player', ?, ?, ?)`,
      )
      .run(room.id, opts.userId ?? null, displayName, slot, opts.platform ?? null, opts.deviceId ?? null)
    // The lobby is part of the state everyone watches, so arriving and leaving
    // bump the version like any other change.
    bumpVersion(room.id)
    return sqlite
      .prepare('SELECT * FROM game_participants WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as ParticipantRow
  })()

  return { room: roomByCode(code)!, participant }
}

export function leaveRoom(participantId: number): void {
  sqlite.transaction(() => {
    const info = sqlite
      .prepare("UPDATE game_participants SET left_at = datetime('now') WHERE id = ? AND left_at IS NULL")
      .run(participantId)
    if (info.changes === 0) return
    const row = sqlite
      .prepare('SELECT room_id FROM game_participants WHERE id = ?')
      .get(participantId) as { room_id: number } | undefined
    if (!row) return
    bumpVersion(row.room_id)
    settleLiveRound(row.room_id)
  })()
}

// Remove someone from a room, host's orders.
//
// Returns the row so the caller can cut their call too — the LiveKit identity
// is derived from it. Throws rather than returning quietly, because every
// refusal here is something the host should be told: you cannot remove
// yourself (that is Leave), and you cannot remove the host (that is End game).
export function removeParticipant(roomId: number, actor: ParticipantRow, targetId: number): ParticipantRow {
  if (actor.role !== 'host') throw new RoomError('Only the host can remove a player', 403)
  if (actor.id === targetId) throw new RoomError('Use Leave to leave your own game', 400)

  const target = sqlite
    .prepare('SELECT * FROM game_participants WHERE id = ? AND room_id = ?')
    .get(targetId, roomId) as ParticipantRow | undefined
  if (!target) throw new RoomError('No such player in this game', 404)
  if (target.role === 'host') throw new RoomError('The host cannot be removed', 400)

  // Same revocation as leaving — the seat is what authorises everything, a
  // guess, a poll, a fresh LiveKit token — plus the flag that stops it being
  // handed straight back at the door.
  sqlite.transaction(() => {
    sqlite
      .prepare("UPDATE game_participants SET left_at = datetime('now'), removed = 1 WHERE id = ?")
      .run(target.id)
    bumpVersion(roomId)
    settleLiveRound(roomId)
  })()
  return target
}

/// File a report against another player. Nothing is enforced automatically:
/// the row exists to be read, and the host still has mute and remove for the
/// moment itself.
export function reportParticipant(
  roomId: number,
  reporter: ParticipantRow,
  targetId: number,
  reason: string,
  note: string | null,
): void {
  if (reporter.id === targetId) throw new RoomError('You cannot report yourself', 400)
  const target = sqlite
    .prepare('SELECT id FROM game_participants WHERE id = ? AND room_id = ?')
    .get(targetId, roomId) as { id: number } | undefined
  if (!target) throw new RoomError('No such player in this game', 404)

  // The most recent message from the reported player, if there is one. A
  // report about something said is far more use with the thing said attached.
  const lastMessage = sqlite
    .prepare('SELECT id FROM game_messages WHERE room_id = ? AND participant_id = ? ORDER BY id DESC LIMIT 1')
    .get(roomId, targetId) as { id: number } | undefined

  sqlite
    .prepare(
      `INSERT INTO game_reports (room_id, reporter_participant_id, target_participant_id, message_id, reason, note)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(roomId, reporter.id, targetId, lastMessage?.id ?? null, reason, note)
}

/**
 * Rooms that have been ended, newest first, with enough to recognise one.
 *
 * For reopenRoom: a host who ended the wrong game knows what it was called
 * and roughly when, not which of several codes it ran under.
 */
export function endedRooms(limit = 20): {
  code: string
  name: string | null
  ended_at: string | null
  rounds: number
}[] {
  return sqlite
    .prepare(
      `SELECT r.code, r.name, r.ended_at,
              (SELECT COUNT(*) FROM game_round_instances i
                WHERE i.room_id = r.id AND i.started_at_ms IS NOT NULL) AS rounds
         FROM game_rooms r
        WHERE r.status = 'ended'
        ORDER BY r.ended_at DESC
        LIMIT ?`,
    )
    .all(limit) as { code: string; name: string | null; ended_at: string | null; rounds: number }[]
}

/**
 * Undo endRoom.
 *
 * No route reaches this. It was exposed for ten minutes to undo one ending
 * and then taken down again, because the only shape that works is an
 * unauthenticated one — a host who has just ended a game is back in the
 * lobby with no screen left to press an undo from — and a game anybody with
 * the code can resurrect is not a trade worth making standing. The function
 * and its tests stay: next time it is one route away, and the knowledge of
 * WHICH statuses go back is the part that took the thinking.
 *
 * Ending a game destroys nothing — it flips the room's status and marks the
 * rounds that had not finished — so the undo is the same two writes read
 * backwards, and the boards, guesses, events and messages were never touched.
 *
 * A round that had already started comes back live with its original
 * started_at_ms. That stamp is the zero point every event on the round is
 * measured from, and restamping it would move the whole replay; the cost is
 * that the gap between ending and reopening shows up in the replay as a long
 * quiet stretch, which is true, and better than a replay that lies.
 *
 * A round that never started goes back to pending, for the host to run when
 * they choose. The room itself is live if any round ever started and lobby if
 * none did, which is the same rule startRound uses in the other direction.
 */
export function reopenRoom(roomId: number): { rounds: number } {
  return sqlite.transaction(() => {
    const started = (sqlite
      .prepare(
        `SELECT COUNT(*) AS n FROM game_round_instances
          WHERE room_id = ? AND started_at_ms IS NOT NULL`,
      )
      .get(roomId) as { n: number }).n

    sqlite
      .prepare('UPDATE game_rooms SET status = ?, ended_at = NULL WHERE id = ?')
      .run(started > 0 ? 'live' : 'lobby', roomId)

    sqlite
      .prepare(
        `UPDATE game_round_instances SET status = 'pending'
          WHERE room_id = ? AND status = 'abandoned' AND started_at_ms IS NULL`,
      )
      .run(roomId)

    // The round that was being played when the game ended, if there was one:
    // the LAST round this room ever started, and still abandoned. Anything
    // older that is abandoned was abandoned by an earlier ending and is not
    // this undo's business, and if the host ended between rounds the last one
    // started is complete, so nothing matches and nothing comes back live —
    // which is right, because there was no live round to restore.
    sqlite
      .prepare(
        `UPDATE game_round_instances SET status = 'live'
          WHERE id = (SELECT id FROM game_round_instances
                       WHERE room_id = ? AND started_at_ms IS NOT NULL
                       ORDER BY started_at_ms DESC LIMIT 1)
            AND status = 'abandoned'`,
      )
      .run(roomId)

    bumpVersion(roomId)
    return { rounds: started }
  })()
}

export function endRoom(roomId: number): void {
  sqlite.transaction(() => {
    sqlite.prepare("UPDATE game_rooms SET status = 'ended', ended_at = datetime('now') WHERE id = ?").run(roomId)
    sqlite
      .prepare("UPDATE game_round_instances SET status = 'abandoned' WHERE room_id = ? AND status IN ('pending','live')")
      .run(roomId)
    bumpVersion(roomId)
  })()
}

// ── Freezing a round ────────────────────────────────────────────────────────

export interface InstanceRow {
  id: number
  room_id: number
  round_id: number
  seq: number
  type: string
  params_json: string
  metric: string
  title: string
  ordered: number
  target: number
  implied_clues: string
  status: string
  started_at_ms: number | null
  ended_at_ms: number | null
  /// Whose turn it is. Null in every collaborate round.
  turn_participant_id: number | null
}

// The surname to freeze onto an answer row: the one the database recorded for
// this player, or the last word of their name when there is no player to ask.
//
// See surnamesForFootballers. The fallback is what every board used before and
// is right most of the time; it is wrong for a multi-part surname, which is
// exactly the case the lookup covers.
function surnameFor(
  footballerId: number | null,
  normalized: string,
  surnames: Map<number, string>,
): string {
  const known = footballerId != null ? surnames.get(footballerId) : undefined
  return known ? norm(known) : surnameOf(normalized)
}

// How a board's clues get written, for whoever is writing one.
//
// Most rounds describe the PLAYER — nationality, position, career span, the
// club they turned out for most. A transfer round describes the MOVE instead,
// because the move is the question: on "Arsenal's record signings", "Manchester
// United, shirt 7" is perfectly true of the player and no help whatsoever.
//
// Move clues are keyed by name rather than footballer id, since a scraped
// transfer row can name somebody the database has no footballer for, and they
// win over the career clue where both exist.
function clueWriter(
  type: string,
  params: Record<string, string>,
  ids: number[],
): (a: { footballer_id: number | null }, normalized: string) => string | null {
  // The club fact is read inside the league the question named, where it
  // named one — see cluesForFootballers.
  const careers = cluesForFootballers(ids, leagueNamedBy(type, params))
  const moves = moveCluesFor(type, params)
  return (a, normalized) => {
    const move = moves?.get(normalized)
    if (move) return JSON.stringify(move)
    const career = a.footballer_id != null ? careers.get(a.footballer_id) : undefined
    // Frozen without the club the question already named — see clueForBoard.
    if (career) return JSON.stringify(clueForBoard(type, params, career))
    return null
  }
}

/**
 * The board as the question would answer it NOW, derived at most once per
 * round per change to the data behind it.
 *
 * Deriving one is not cheap and never was: a club board is a scan of every
 * career-statistics row and every stint in the database, and on production it
 * measured 13.8 SECONDS. better-sqlite3 is synchronous, so those fourteen
 * seconds are not this request being slow — they are the whole server
 * stopped, every other phone in the room with it, and /api/health too.
 *
 * And reshuffleForPlayer ran one on EVERY miss that named a player we already
 * knew. "Arsenal players who have won the Champions League" was played
 * through Bergkamp, Lehmann, Petit, Ashley Cole, Cech, Gallas, Ozil and
 * Fabregas — every one of them a real Arsenal player, none of them an answer,
 * each one fourteen seconds of frozen room. The spinner that would not stop
 * turning was a lookup queued behind all of it.
 *
 * Keyed on a FINGERPRINT of the data rather than on anybody remembering to
 * call an invalidate. A board that is quietly stale is a far worse bug than a
 * slow one — it would tell somebody a real answer is wrong — and a cache that
 * depends on every future caller knowing to clear it will go stale the first
 * time one does not. The three numbers below move whenever a player arrives,
 * leaves or is rewritten, which is the whole of what can change the answer to
 * a round's question, and reading them costs a count of two tables.
 */
function dataFingerprint(): string {
  const f = sqlite
    .prepare(
      `SELECT (SELECT COUNT(*) FROM footballers) AS players,
              (SELECT COALESCE(MAX(updated_at), '') FROM footballers) AS touched,
              (SELECT COUNT(*) FROM career_statistics) AS stats,
              (SELECT COUNT(*) FROM career_stints) AS stints`,
    )
    .get() as { players: number; touched: string; stats: number; stints: number }
  return `${f.players}:${f.touched}:${f.stats}:${f.stints}`
}

const answerCache = new Map<number, { fingerprint: string; rows: TenableAnswer[] }>()

/// One entry per instance, and rounds are played in order, so the old ones
/// are dead weight rather than a leak waiting to happen. Trimmed oldest
/// first: a Map iterates in insertion order.
const ANSWER_CACHE_MAX = 200

function cacheAnswers(instanceId: number, rows: TenableAnswer[]): TenableAnswer[] {
  answerCache.set(instanceId, { fingerprint: dataFingerprint(), rows })
  while (answerCache.size > ANSWER_CACHE_MAX) {
    const oldest = answerCache.keys().next()
    if (oldest.done) break
    answerCache.delete(oldest.value)
  }
  return rows
}

function derivedAnswers(inst: InstanceRow): TenableAnswer[] {
  const hit = answerCache.get(inst.id)
  if (hit && hit.fingerprint === dataFingerprint()) return hit.rows
  return cacheAnswers(
    inst.id,
    answersForRound(
      inst.type,
      JSON.parse(inst.params_json) as Record<string, string>,
      inst.metric as Metric,
      SNAPSHOT_DEPTH,
    ),
  )
}

// Freeze the board. After this returns, answersForRound() has no further say
// over this instance — see the comment at the top of migration 0088.
//
// Deliberately separate from startRound(): the derivation SQL is a heavy
// aggregate for several round types, and started_at_ms is the zero point every
// recording will be aligned against, so it must not be stamped after a
// multi-second query.
export function freezeRound(roomId: number, roundId: number): InstanceRow {
  const round = sqlite
    .prepare('SELECT id, type, params, metric, title FROM tenable_rounds WHERE id = ?')
    .get(roundId) as { id: number; type: string; params: string; metric: string; title: string } | undefined
  if (!round) throw new RoomError('Unknown round', 404)

  const params = JSON.parse(round.params) as Record<string, string>
  // The room's rule becomes part of the question, and is frozen with it.
  const { born_from } = sqlite
    .prepare('SELECT born_from FROM game_rooms WHERE id = ?')
    .get(roomId) as { born_from: number | null }
  if (born_from != null && categoryOf(round.type) === 'football') params.bornFrom = String(born_from)
  const metric = round.metric as Metric
  const ordered = isOrdered(round.type, params)
  const answers = answersForRound(round.type, params, metric, SNAPSHOT_DEPTH)
  const possible = params.bornFrom ? fillable(round.type, answers) : answers.length
  if (possible < ROUND_SIZE) {
    throw new RoomError(
      params.bornFrom
        ? `That round only has ${possible} answers born ${params.bornFrom} onwards. Pick another.`
        : `That round only has ${possible} answers right now`,
      409,
    )
  }

  // Clues for everybody who can be clued, which on an unordered round is the
  // whole pool — a squad is twenty-three deep and a random list two hundred,
  // and once the first ten ranks were found the next clue came back blank.
  const ids = (ordered ? answers.slice(0, ROUND_SIZE) : answers)
    .map((a) => a.footballer_id)
    .filter((x): x is number => x != null)
  const clueFor = clueWriter(round.type, params, ids)
  // Frozen with the board, like everything else about it, so a later import
  // re-splitting somebody's name cannot change what a live round accepts.
  const surnames = surnamesForFootballers(
    answers.map((a) => a.footballer_id).filter((x): x is number => x != null),
  )

  const instanceId = sqlite.transaction(() => {
    const { next } = sqlite
      .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM game_round_instances WHERE room_id = ?')
      .get(roomId) as { next: number }

    const info = sqlite
      .prepare(
        `INSERT INTO game_round_instances
           (room_id, round_id, seq, type, params_json, metric, title, ordered, target, implied_clues)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        roomId, roundId, next, round.type, JSON.stringify(params), metric,
        titleFor(round.type, params, metric, round.title),
        ordered ? 1 : 0, ROUND_SIZE, JSON.stringify(impliedCluesFor(round.type, params)),
      )
    const id = Number(info.lastInsertRowid)

    const insert = sqlite.prepare(
      `INSERT INTO game_round_answers
         (instance_id, rank, on_board, footballer_id, name, name_norm, surname_norm,
          nationality, photo_url, value, unit, display, aliases, clue_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    answers.forEach((a, i) => {
      const rank = i + 1
      const normalized = norm(a.name)
      insert.run(
        // On an UNORDERED round — "name any ten of this squad" — every answer
        // is on the board. The rank is only the order they happen to be
        // listed in, and ranking the first ten of a squad list meant the
        // other thirteen players were told they were near misses.
        id, rank, ordered ? (rank <= ROUND_SIZE ? 1 : 0) : 1,
        a.footballer_id, a.name, normalized,
        surnameFor(a.footballer_id, normalized, surnames),
        a.nationality, a.photo_url, a.value, a.unit ?? null,
        // An authored round says how its badge should read; a derived one
        // leaves it to the client, which has only ever had the number.
        a.display ?? null,
        a.aliases?.length ? JSON.stringify(a.aliases) : null,
        clueFor(a, normalized),
      )
    })

    // Picking a different round before starting replaces the last pick rather
    // than stacking up behind it. Without this every unstarted choice stayed
    // pending for the rest of the game.
    sqlite
      .prepare("UPDATE game_round_instances SET status = 'abandoned' WHERE room_id = ? AND status = 'pending' AND id != ?")
      .run(roomId, id)

    bumpVersion(roomId)
    return id
  })()

  // The freeze has just derived exactly what the first miss would ask for,
  // so hand it over rather than paying for it twice. Without this the first
  // guess of every round still waits the full derivation.
  cacheAnswers(instanceId, answers)

  return sqlite.prepare('SELECT * FROM game_round_instances WHERE id = ?').get(instanceId) as InstanceRow
}

// roomId is required rather than checked afterwards by the caller: starting a
// round is what stamps started_at_ms, and a host of one room must not be able
// to stamp T0 on another room's instance even if the response is then thrown
// away.
export function startRound(roomId: number, instanceId: number): InstanceRow {
  const inst = sqlite
    .prepare('SELECT * FROM game_round_instances WHERE id = ?')
    .get(instanceId) as InstanceRow | undefined
  if (!inst) throw new RoomError('Unknown round instance', 404)
  if (inst.room_id !== roomId) throw new RoomError('That round belongs to another room', 403)
  if (inst.status !== 'pending') throw new RoomError(`That round is already ${inst.status}`, 409)

  sqlite.transaction(() => {
    const startedAtMs = Date.now()
    sqlite
      .prepare("UPDATE game_round_instances SET status = 'live', started_at_ms = ? WHERE id = ?")
      .run(startedAtMs, instanceId)
    // Starting settles it: no other pick is waiting any more. Without this a
    // round frozen and never started — including ones left behind by older
    // builds, which could be frozen DURING a live round and so carry a higher
    // seq — outranks the round you just finished and takes the board the
    // moment it ends. That is what made Give up jump to another round.
    sqlite
      .prepare("UPDATE game_round_instances SET status = 'abandoned' WHERE room_id = ? AND status = 'pending' AND id != ?")
      .run(inst.room_id, instanceId)
    sqlite.prepare("UPDATE game_rooms SET status = 'live' WHERE id = ? AND status = 'lobby'").run(inst.room_id)
    appendEvent(instanceId, 0, 'round_start', null, {
      title: inst.title,
      target: inst.target,
      ordered: !!inst.ordered,
      category: categoryOf(inst.type),
      metric: inst.metric,
      impliedClues: JSON.parse(inst.implied_clues),
    })
    openTurns(inst)
    bumpVersion(inst.room_id)
  })()

  return sqlite.prepare('SELECT * FROM game_round_instances WHERE id = ?').get(instanceId) as InstanceRow
}

// ── Guessing ────────────────────────────────────────────────────────────────

interface AnswerRow {
  id: number
  rank: number
  on_board: number
  name: string
  name_norm: string
  surname_norm: string
  value: number
  unit: string | null
  nationality: string | null
  photo_url: string | null
  /// Null for an answer with no footballer record — a transfer row can name
  /// somebody the footballers table has never heard of, and an authored answer
  /// is often not a person at all.
  footballer_id: number | null
  display: string | null
  aliases: string | null
  found_at_ms: number | null
}

// Choose which answer a guess refers to.
//
// Taking the first fuzzy match is wrong, and a real board proves it: Serie A
// surnames starting Z contains BOTH Javier Zanetti (1st) and Cristiano Zanetti
// (8th). matchesName accepts a bare surname, so "Cristiano Zanetti" was being
// credited to Javier and rank 8 became unreachable — the same bug that showed
// up in the web game crediting every Taylor to Ian Taylor.
//
// So: an exact full-name match is unambiguous and always wins. Failing that,
// prefer someone not yet found, so repeating an ambiguous surname moves on to
// the next player it fits rather than endlessly re-hitting the first.
//
// With one thing ahead of both: an OPEN SLOT ON THIS BOARD. "Doni" is the
// whole name of a Roma goalkeeper, 23rd on Serie A four-letter surnames, and
// also the surname of Cristiano Doni, 8th on it and still unfound. The exact
// match won, the keeper is not on the board, and a guess that was sitting in
// an empty slot came back as a near miss. Nobody shouting a name at a board
// means the man who is not on it.
function pickAnswer(
  raw: string,
  answers: AnswerRow[],
  category: string,
  /**
   * Countries this board has already spent, on a round that holds one player
   * per country — null on every other round, which is all of them bar one.
   *
   * Threaded in here rather than applied to the result because the choice is
   * the thing it changes. "Cole" at an Arsenal nationalities board names
   * Ashley (England) and Carlo (Italy); with England gone, Ashley is not an
   * open slot any more and Carlo is the only reading left. Deciding that
   * afterwards means picking Ashley, refusing the guess, and never noticing
   * the Italian the room actually earned.
   */
  spent: Set<string> | null = null,
  /**
   * The name this round's question is about, on the two rounds that have one.
   *
   * It turns the other half of every answer into a name in its own right: on
   * a board of ten Johnsons the surname is the question, so "Bradley" is how
   * a player names Bradley Johnson, and demanding both words asks them to
   * type the word printed above the board ten times over. Null everywhere
   * else, where the surname is still the name.
   */
  asked: string | null = null,
  /** Words the question hands over, on the colour round. See roundGiveaway. */
  giveaway: string[] = [],
): AnswerRow | null {
  const prefer = (rows: AnswerRow[]) => rows.find((a) => a.found_at_ms == null) ?? rows[0]

  const g = norm(raw)
  const exact = answers.filter((a) => a.name_norm === g)

  // Read as exactly as a whole name is, and before the surname rules, because
  // it IS a whole name here — everything the round left the player to say.
  const halves = g ? answers.filter((a) => isOtherHalf(g, a.name, asked, giveaway)) : []

  // Places are matched whole, with their authored aliases; people are matched
  // by the surname rules. See matchesPlace for why the two cannot be the same
  // function — "York" is not New York.
  if (category !== 'football') {
    if (exact.length) return prefer(exact)
    // An exact alias before any fuzzy name, or the latitude that forgives a
    // typo lets one answer be credited to another: "The Gambia" is one edit
    // from Zambia and both are on the same board.
    const alias = answers.filter((a) => isPlaceExactly(raw, a.name, parseAliases(a.aliases)))
    if (alias.length) return prefer(alias)
    // Unfound only, for the reason spelled out on the football branch below.
    // The hazard is already named above: Zambia is one edit from The Gambia,
    // and once Zambia is up there a guess at The Gambia must not be told it
    // is a repeat of it.
    const close = answers
      .filter((a) => matchesPlace(raw, a.name, parseAliases(a.aliases)))
      .filter((a) => a.found_at_ms == null)
    return close.length ? prefer(close) : null
  }

  // Somebody whose WHOLE name is exactly what was typed. Not the surname
  // rule knownPlayerNamed uses: "Thuram" names a real surname and must stay
  // free to reach Lilian, while "Pedri" is a complete name of its own.
  const named = sqlite
    .prepare('SELECT id FROM footballers WHERE normalize(name) = normalize(?) LIMIT 1')
    .get(raw) as { id: number } | undefined

  const fuzzy = answers
    .filter((a) => matchesName(raw, a.name, a.surname_norm))
    // "Gary" is one slip from Gray, and a colour is no way to name anybody here.
    .filter((a) => !isGivenAway(raw, a, giveaway))
    // A guess that is exactly somebody's name is not a misspelling of
    // somebody else's. Without this, Pedri stays a typo of Pedro even after
    // the miss below has taught the database he exists — the fix would have
    // been half a fix, right up until the first unfound Pedro.
    //
    // Scoped to answers reached ONLY by the typo rule, which is the whole
    // point: "Doni" is the exact surname of Cristiano Doni AND the exact
    // whole name of the Roma keeper, and the bare surname must still fill
    // Cristiano's open slot. Spelled right, it is not a misspelling of
    // anybody. Only where the answer has a footballer of its own to
    // disagree with, so authored answers keep the latitude they had.
    .filter(
      (a) =>
        matchesName(raw, a.name, a.surname_norm, false) ||
        !named ||
        a.footballer_id == null ||
        a.footballer_id === named.id,
    )

  // A slot still waiting to be filled, by the strongest reading of the guess
  // that reaches one. Exactness still breaks the tie — it is only being asked
  // second, after whether the answer is even in play.
  const free = (a: AnswerRow) => !spent || !a.nationality || !spent.has(a.nationality)
  const open = (rows: AnswerRow[]) =>
    rows.find((a) => a.on_board && a.found_at_ms == null && free(a))
  const live = open(exact) ?? open(halves) ?? open(fuzzy)
  if (live) return live

  // Nothing open fits, so fall back to the old order and let the near-miss
  // feedback do its job: 23rd with 149 apps is a useful thing to be told.
  //
  // An exact name may still come back as a duplicate — typing "Pedro" when
  // Pedro is up there deserves to be told so.
  if (exact.length) return prefer(exact)
  if (halves.length) return prefer(halves)

  // A SPELLING is not allowed to, and this is the whole fix. Forgiving a typo
  // exists to get a name onto the board; once the answer is already found,
  // forgiving one buys nothing — nobody needs "you already had that" to be
  // spelling-tolerant — and it costs the case this was reported for: "Pedri"
  // is one edit from "Pedro", so a correct guess at a different player came
  // back as a duplicate. That is the same objection as a contradicting first
  // name, reached by another route — it asserts the man you named is on the
  // board when he is not.
  //
  // It also unblocks learning him. A football guess that matches nothing is
  // queued for a Wikipedia lookup, so swallowing it as a duplicate meant
  // Pedri could never be discovered: the guess that would have taught us he
  // exists was being credited to somebody else.
  //
  // A near miss is unaffected. Rank 23 is not found either, so it still
  // answers, and that is where the fuzzy latitude earns its keep.
  const unclaimed = fuzzy.filter((a) => a.found_at_ms == null)
  if (unclaimed.length) return prefer(unclaimed)

  // Nothing open, and nothing typed in full. One case left, and it is the
  // common one: a SURNAME, spelled right, for somebody the room already has.
  //
  // Everything above this line can only answer "you already had that" to a
  // guess that was the player's whole name — `exact` compares against
  // name_norm, and "remy" is not "loic remy". So Loïc Rémy goes up on
  // Damiano's "Remy", and the next person to shout "Remy" is told in red
  // that they are wrong. Surnames are how the game is actually played; the
  // duplicate verdict was reachable almost exclusively by people typing more
  // than they needed to.
  //
  // The typo allowance stays off, which is the whole of the care needed
  // here. That is the distinction the rule above was reaching for and could
  // only express as "not found": forgiving a misspelling exists to get a
  // name ONTO the board, and must never be stretched into a claim that the
  // man you named is already on it. "Pedri" reaches Pedro by one edit and
  // nothing else, so it still misses, still gets queued, and is still learnt
  // — while "Remy", which is exactly this player's surname and a
  // misspelling of nobody, is finally allowed to say so.
  const claimed = fuzzy.filter((a) => matchesName(raw, a.name, a.surname_norm, false))
  return claimed.length ? prefer(claimed) : null
}

// Every open slot the guess names, not just the first of them.
//
/**
 * The name a round's question is about, on the two rounds that have one.
 *
 * It does two jobs, and they are the same observation from either end.
 *
 * Typed in on its own it is the question read back: "Footballers named
 * Johnson" is a board of ten Johnsons, so shouting "Johnson" at it names
 * every one of them, and the sweep below — which exists so that "Cole" at a
 * board of Coles takes the Coles — handed over nine slots for a word printed
 * at the top of the screen.
 *
 * The sweep is still right everywhere else. On a board of C surnames the
 * Coles are a crowd somebody picked out of a wider field; here they are the
 * entire field, and the word distinguishes nobody from anybody. So it is a
 * miss, and it is scored in submitGuess rather than inside sweepAnswers:
 * letting it take one slot would be just as unearned, only quieter, and the
 * player would never learn why the other nine did not come.
 *
 * And taken OUT of an answer it leaves the half that does name somebody —
 * see nameWithout, and pickAnswer's `asked`. The word carrying none of the
 * information is exactly the word the player should not have to type.
 *
 * Only the two name rounds can be answered with their own question. They keep
 * the name under different param keys for reasons of history — see
 * NAMED_IN_LEAGUE and NAMED_IN_CAREER in tenable.ts.
 */
function askedNameOf(type: string, paramsJson: string): string | null {
  try {
    return roundOwnName(type, JSON.parse(paramsJson) as Record<string, string>)
  } catch {
    return null
  }
}

/** The words the question hands over, on a round about a kind of word. */
function giveawayOf(type: string, paramsJson: string): string[] {
  try {
    return roundGiveaway(type, JSON.parse(paramsJson) as Record<string, string>)
  } catch {
    return []
  }
}

/** Whether the guess is the half of this name that the question left unsaid. */
function isOtherHalf(g: string, name: string, asked: string | null, giveaway: string[]): boolean {
  return (
    (asked != null && nameWithout(name, asked) === g) ||
    (giveaway.length > 0 && nameBeside(name, giveaway) === g)
  )
}

/** Whether the guess reaches this answer only by the word the question gave. */
function isGivenAway(raw: string, a: AnswerRow, giveaway: string[]): boolean {
  return giveaway.includes(a.surname_norm || surnameOf(norm(a.name))) && onlyGivesBack(raw, giveaway)
}

// A board of Premier League surnames starting C has Andy Cole, Ashley Cole
// and Joe Cole on it, and "Cole" filled one of them per guess — so you typed
// the same word three times for three answers you had plainly already got.
// Nobody shouting "Cole" at that board means one particular Cole; they mean
// the Coles, and the second and third typing taught the game nothing it did
// not already know.
//
// Two guards, and the same one does both jobs: matchesName with the typo
// allowance off.
//
//   A misspelling never claims a crowd. One edit is forgiven to get a name
//   onto the board, and forgiving it three times over, on three different
//   players, is a different and much larger favour than the rule intends.
//
//   A guess that can tell them apart still takes one slot. "Andy Cole"
//   carries a first name the other two contradict, so firstNamesAgree
//   already rejects them and this returns the one answer it named.
//
// Football only. Places are matched whole, so two answers one guess fits are
// two names for one place rather than two places.
function sweepAnswers(
  raw: string,
  answers: AnswerRow[],
  category: string,
  match: AnswerRow,
  /** See pickAnswer: on a name round the other half of the name is the name. */
  asked: string | null = null,
  giveaway: string[] = [],
): AnswerRow[] {
  if (category !== 'football') return [match]
  const g = norm(raw)
  const named = answers.filter(
    (a) =>
      a.on_board &&
      a.found_at_ms == null &&
      ((matchesName(raw, a.name, a.surname_norm, false) && !isGivenAway(raw, a, giveaway)) ||
        (g !== '' && isOtherHalf(g, a.name, asked, giveaway))),
  )
  // Empty when the guess only reached its answer through the typo rule, which
  // is exactly the case that must not sweep.
  return named.length ? named : [match]
}

/**
 * A sweep cannot take more of the board than is left of it.
 *
 * On a ranked round this never bites: the board rows ARE the ten slots, so
 * everyone a surname names is somewhere a player can see. An unordered round
 * freezes its whole pool on the board — all 136 English strikers, of which
 * the game draws ten — and there the two are nothing like the same number.
 *
 * Reported from a real game of "English strikers": "Cole" was the tenth
 * answer and took Andy and Carlton together, so the round ended eleven found
 * out of ten with Carlton in no slot at all. The board showed one Cole, the
 * banner celebrated two, and a man nobody was ever shown had quietly been on
 * the board all along. A slot the game cannot draw is not a slot it can
 * award.
 *
 * The named answer is kept first whatever its rank, because it is the one the
 * guesser is being told about — the toast, the feed and the chip all name it,
 * and dropping it for someone further up the pool would answer a guess with
 * somebody else.
 */
function withinSlots(rows: AnswerRow[], match: AnswerRow | null, instanceId: number): AnswerRow[] {
  const open = slotsRemaining(instanceId)
  if (!match || rows.length <= open) return rows
  return [match, ...rows.filter((r) => r.id !== match.id)]
    .slice(0, Math.max(1, open))
    .sort((a, b) => a.rank - b.rank)
}

/**
 * The open slot a guess level with the bottom of the board is entitled to.
 *
 * Tenth place on a ranked board is a NUMBER, not a person. "African Newcastle
 * United players, most goals" runs out at one goal and six men on it, and
 * which one of the six the freeze put tenth was settled by
 * `ORDER BY value DESC, f.name ASC` — alphabetical order, in a game nobody is
 * playing alphabetically. Abdoulaye Faye is tenth and Cheick Tioté eleventh
 * because F comes before T, and the room that shouts Tioté is told it is
 * wrong by a tie-break the question never mentioned.
 *
 * So the slots at the cut belong to whoever names them first. There are still
 * exactly as many as the board froze: name the seventh man on one goal and
 * the tie is spent, and that is a real near miss rather than this one.
 *
 * Deepest slot first, because the tenth is the one a tie at the cut is
 * actually about — but a slot the host has already spent a clue on is kept if
 * there is another at the same number. Otherwise the clue the room paid for
 * describes somebody who has just been pushed off the board, and the slot it
 * was taken on fills with a different man in the same instant.
 */
function tiedForLast(
  answers: AnswerRow[],
  value: number,
  told: (rank: number) => boolean,
): AnswerRow | null {
  const open = answers
    .filter((a) => a.on_board === 1 && a.found_at_ms == null && a.value === value)
    .sort((a, b) => b.rank - a.rank)
  return open.find((a) => !told(a.rank)) ?? open[0] ?? null
}

/**
 * Ranks this round has already given something away about.
 *
 * Clues and initials are both taken on a slot and both describe the player
 * standing in it, so either one makes that slot worth keeping where it is.
 */
function ranksToldAbout(instanceId: number): Set<number> {
  const out = new Set<number>()
  for (const row of sqlite
    .prepare("SELECT payload FROM game_events WHERE instance_id = ? AND type IN ('hint', 'initials')")
    .all(instanceId) as { payload: string }[]) {
    const p = JSON.parse(row.payload) as { rank?: number }
    if (typeof p.rank === 'number') out.add(p.rank)
  }
  return out
}

/**
 * Which countries this board has already spent.
 *
 * Only asked on a round that groups by nationality, where the ten slots are
 * really ten countries and the player is how you name one. Read from the
 * answers themselves rather than kept in a column, for the reason the clue
 * count and the quiet check are: the board IS the record, and a tally beside
 * it is a second answer that can disagree with the first.
 */
function claimedNations(instanceId: number): Set<string> {
  const rows = sqlite
    .prepare(
      `SELECT DISTINCT nationality FROM game_round_answers
       WHERE instance_id = ? AND found_at_ms IS NOT NULL
         AND nationality IS NOT NULL AND nationality <> ''`,
    )
    .all(instanceId) as { nationality: string }[]
  return new Set(rows.map((r) => r.nationality))
}

/**
 * Thin a sweep down to one player per country.
 *
 * A surname can name two men of the same nationality — Arsenal have had more
 * than one Cole — and on an ordinary board taking both is the whole point of
 * sweeping. Here it would put two Englishmen on a board whose rule is that it
 * holds one, and the round would end two countries short of what it claimed
 * to ask for.
 *
 * Also drops anyone whose country is already up there, so a sweep cannot do
 * what a single guess is refused.
 */
function oneEach(rows: AnswerRow[], claimed: Set<string>): AnswerRow[] {
  const taken = new Set(claimed)
  const out: AnswerRow[] = []
  for (const r of rows) {
    const nation = r.nationality
    if (!nation || taken.has(nation)) continue
    taken.add(nation)
    out.push(r)
  }
  return out
}

/**
 * Has anybody taken a clue in this round yet?
 *
 * Asked immediately BEFORE a clue is given, so the first one answers false
 * and every one after it answers true — the same trick roomWentQuiet uses,
 * and for the same reason: the events are already the record of what has
 * happened, so there is no flag to keep and nothing to reset when the next
 * round starts.
 *
 * Reading the event log rather than a counter because that is where a clue
 * lives. takeHint writes nothing else, deliberately — the board, the replay
 * and the recording are all rebuilt from these events, so a clue that was not
 * one would be a clue the recording never shows.
 */
export function clueAlreadyTaken(instanceId: number): boolean {
  const taken = sqlite
    .prepare("SELECT 1 FROM game_events WHERE instance_id = ? AND type = 'hint' LIMIT 1")
    .get(instanceId)
  return !!taken
}

/**
 * How many slots on this board are still empty.
 *
 * The two ways a round finishes are the two ways to count what is left of it,
 * and they are not the same sum — see the `done` test in submitGuess, which
 * this mirrors deliberately. A ranked round wants every slot filled. An
 * unordered one wants ENOUGH of them: there are twenty-three in a squad and
 * ten slots, so waiting for all the answers would never end, and an allowed
 * answer adds a row to the table without adding a slot to the board.
 *
 * Zero means the round is over, so a caller asking "is this the last one?"
 * should ask for exactly 1 rather than anything below 2.
 */
export function slotsRemaining(instanceId: number): number {
  const inst = sqlite
    .prepare('SELECT ordered, target FROM game_round_instances WHERE id = ?')
    .get(instanceId) as { ordered: number; target: number } | undefined
  if (!inst) return 0
  if (inst.ordered) {
    return (sqlite
      .prepare('SELECT COUNT(*) AS n FROM game_round_answers WHERE instance_id = ? AND on_board = 1 AND found_at_ms IS NULL')
      .get(instanceId) as { n: number }).n
  }
  const found = (sqlite
    .prepare('SELECT COUNT(*) AS n FROM game_round_answers WHERE instance_id = ? AND found_at_ms IS NOT NULL')
    .get(instanceId) as { n: number }).n
  return Math.max(0, inst.target - found)
}

/**
 * Has this room been sitting untouched long enough that a guess is news?
 *
 * Asked immediately BEFORE a guess is recorded, so the guess that breaks the
 * silence is the one that answers true and every guess after it answers
 * false. That is what makes the notification one per quiet spell rather than
 * one per guess — no flag to store and nothing to reset, because the guesses
 * themselves are the record of when the room was last awake.
 *
 * Two kinds of activity count, and leaving either out sends a notification
 * nobody needed:
 *
 *   guesses, which are the game being played; and
 *   a round starting, which already sent a ping of its own. Without it, a
 *   round opened after a long gap would be announced twice within seconds —
 *   once for the round, once for whoever typed first.
 *
 * A room that has never been guessed in is NOT quiet. It was created minutes
 * ago, and creating it told everybody; the first guess of a brand new game is
 * the game working, not news.
 */
export function roomWentQuiet(roomId: number, gapMinutes: number): boolean {
  const everGuessed = sqlite
    .prepare(
      `SELECT 1 FROM game_guesses g
         JOIN game_round_instances i ON i.id = g.instance_id
        WHERE i.room_id = ? LIMIT 1`,
    )
    .get(roomId)
  if (!everGuessed) return false

  const recentGuess = sqlite
    .prepare(
      `SELECT 1 FROM game_guesses g
         JOIN game_round_instances i ON i.id = g.instance_id
        WHERE i.room_id = ? AND g.created_at > datetime('now', ?) LIMIT 1`,
    )
    .get(roomId, `-${gapMinutes} minutes`)
  if (recentGuess) return false

  // Epoch milliseconds here, not a datetime string: started_at_ms is the zero
  // point every media timestamp in the recording is measured from, and it is
  // written as Date.now().
  const recentStart = sqlite
    .prepare('SELECT 1 FROM game_round_instances WHERE room_id = ? AND started_at_ms > ? LIMIT 1')
    .get(roomId, Date.now() - gapMinutes * 60_000)
  return !recentStart
}

// Anyone in the room may guess. It started host-only — everyone else shouts,
// one person types — but that made the game unplayable for whoever's
// microphone had failed, and the same fix that gave them chat should give
// them the keyboard.
//
// What stays host-only is everything that changes the shape of the game:
// freezing, starting, ending and taking a clue. Those are the host's calls.
// Guessing is just playing.
//
// Attribution is unaffected: found_by_participant_id has always recorded the
// participant who guessed, so the event log and the recording already know
// who got it.
export function submitGuess(
  instanceId: number,
  participant: ParticipantRow,
  clientGuessId: string,
  raw: string,
): GuessResult {
  const result = scoreGuess(instanceId, participant, clientGuessId, raw)
  if (result.replayed) return result
  // A duplicate keeps the turn: naming something already up there is not an
  // answer, so it is not a go either.
  if (result.verdict !== 'duplicate') passTurn(instanceId, participant.id)
  settleRound(instanceId)
  // `complete` is left as the guess found it. It is what announces that
  // somebody FINISHED the board, and running out of lives is the opposite.
  const { state_version } = sqlite
    .prepare('SELECT state_version FROM game_rooms WHERE id = ?')
    .get(participant.room_id) as { state_version: number }
  return { ...result, stateVersion: state_version }
}

function scoreGuess(
  instanceId: number,
  participant: ParticipantRow,
  clientGuessId: string,
  raw: string,
): GuessResult {
  const inst = sqlite
    .prepare('SELECT * FROM game_round_instances WHERE id = ?')
    .get(instanceId) as InstanceRow | undefined
  if (!inst) throw new RoomError('Unknown round instance', 404)
  if (inst.room_id !== participant.room_id) throw new RoomError('Wrong room', 403)
  if (inst.status !== 'live') throw new RoomError(`That round is ${inst.status}`, 409)

  const room = sqlite.prepare('SELECT * FROM game_rooms WHERE id = ?').get(inst.room_id) as RoomRow

  // Replay a duplicate submission rather than scoring it twice. A phone on a
  // bad connection will send the same guess more than once.
  const prior = sqlite
    .prepare('SELECT * FROM game_guesses WHERE instance_id = ? AND client_guess_id = ?')
    .get(instanceId, clientGuessId) as { verdict: string; matched_rank: number | null } | undefined
  if (prior) {
    const hit = prior.matched_rank
      ? (sqlite.prepare('SELECT * FROM game_round_answers WHERE instance_id = ? AND rank = ?')
          .get(instanceId, prior.matched_rank) as AnswerRow | undefined)
      : undefined
    return {
      verdict: prior.verdict as Verdict,
      // A replay answers exactly as the first attempt did, so the same
      // lookup rather than a null — the retry is the same guess, not a
      // different one that happens to know less.
      known: hit ? null : knownForRound(instanceId, raw).reported?.name ?? null,
      // A replay never queues a second lookup — the first attempt already
      // did, and the name is in the skip list by now.
      checking: false,
      rank: prior.matched_rank,
      value: quotableValue(hit?.value, hit?.unit),
      unit: hit?.unit ?? null,
      name: hit?.name ?? null,
      replayed: true,
      // Nothing was swept, because nothing was scored: this answer is the
      // first attempt's, read back. See GuessResult.swept.
      swept: [],
      stateVersion: room.state_version,
      complete: inst.status !== 'live',
    }
  }

  // After the replay above, so a retry of a guess that was theirs to make is
  // not refused because the turn has moved on since.
  refuseOutOfTurn(room, inst, participant)

  // Server clock, always. Four phones disagreeing about the time must never
  // reach the board track that the recording is rendered from.
  const tMs = Date.now() - (inst.started_at_ms ?? Date.now())

  const answers = sqlite
    .prepare('SELECT * FROM game_round_answers WHERE instance_id = ? ORDER BY rank')
    .all(instanceId) as AnswerRow[]

  // Which game this round is. Everything in this function that reaches for the
  // footballer database — parking an unknown name for review, looking it up,
  // putting a late-arriving player on the board — is football's and only
  // football's. An authored round's answers are the round, so a name that is
  // not among them is simply wrong, and there is nothing to go and find out.
  const category = categoryOf(inst.type)
  // See the block below: a board of ten countries decides a guess partly on
  // what is already up there, so the reading has to know before it is made.
  const perNation = category === 'football' && uniqueNationality(inst.type)
  const claimed = perNation ? claimedNations(instanceId) : null
  // Decided before the answer is picked, because a guess that is the round's
  // own name reaches every answer on the board. See askedNameOf. It is
  // a miss, and a miss that must not go on to be looked up: the word is not an
  // unrecognised player, it is the question, and the three things football
  // does for a name it does not know would each find a Johnson and act on him.
  const asked = askedNameOf(inst.type, inst.params_json)
  const giveaway = giveawayOf(inst.type, inst.params_json)
  const ownName = (asked != null && norm(raw) === norm(asked)) || giveaway.includes(norm(raw))
  // The one exception, and the board of Victors found it: Víctor, 602 games
  // for Atlético Mineiro, who has no other name. The word that distinguishes
  // nobody from anybody is the whole of his, so the refusal above left a slot
  // on that board no guess could ever take — not a hard round, an impossible
  // one, and the clue sheet could not help either because his initials are
  // the question.
  //
  // He takes his own slot and only his. The sweep is skipped for him below:
  // everything it would reach is a different Victor with a surname, and those
  // are exactly the nine the refusal is still right about.
  const mononym = ownName
    ? (answers.find((a) => a.on_board && norm(a.name) === norm(raw)) ?? null)
    : null
  const match = ownName ? mononym : pickAnswer(raw, answers, category, claimed, asked, giveaway)
  // Nothing to look up, either: the search would find some other Gray and put
  // him on the board for it.
  const isQuestion = ownName || (!match && onlyGivesBack(raw, giveaway))
  let verdict: Verdict
  if (!match) verdict = 'miss'
  else if (!match.on_board) verdict = 'near'
  else if (match.found_at_ms != null) verdict = 'duplicate'
  else verdict = 'hit'

  // A board of ten countries, named by naming players. The first rule in the
  // game whose answer depends on what is already up there: Bukayo Saka is a
  // correct answer to "ten Arsenal nationalities" right up until somebody
  // says Tony Adams, and after that England is spent and he is not.
  //
  // Reported as a duplicate rather than a miss, because that is what it is —
  // "you already have England" — and said in those words: the name handed
  // back is the COUNTRY, so the toast reads "England · already up there"
  // rather than claiming a man who is nowhere near the board is on it.
  let spent: string | null = null
  if (verdict === 'hit' && match && claimed && match.nationality && claimed.has(match.nationality)) {
    verdict = 'duplicate'
    spent = match.nationality
  }

  // Level with the bottom of the board is on it. See tiedForLast: the tenth
  // slot is a number rather than a person, and the man the freeze happened to
  // put eleventh on the same number is not an eleventh of anything.
  //
  // Decided here and written in the transaction below, so everything after
  // this line — the sweep, the reveal, the verdict in the feed — sees the
  // board the guess has just earned rather than the one it was shouted at.
  let promoted: { slot: AnswerRow; off: number; on: number } | null = null
  if (verdict === 'near' && match && inst.ordered && match.value > 0 && !authoredOrder(inst.type)) {
    const told = ranksToldAbout(instanceId)
    const slot = tiedForLast(answers, match.value, (rank) => told.has(rank))
    if (slot) {
      promoted = { slot, off: match.rank, on: slot.rank }
      // They swap places rather than the board growing an eleventh row. Each
      // row keeps everything else it has — its clue above all, which is about
      // the PLAYER and travels with him down to the tail.
      slot.rank = promoted.off
      slot.on_board = 0
      match.rank = promoted.on
      match.on_board = 1
      verdict = 'hit'
    }
  }

  // Everyone the guess named, worked out BEFORE the transaction rather than
  // in the loop that used to ask for it, because the guess event is written
  // first and now has to say how many it took. sweepAnswers is a filter over
  // rows already in hand — no query, nothing to reorder.
  const reached =
    verdict === 'hit' && match
      ? (mononym ? [match] : sweepAnswers(raw, answers, category, match, asked, giveaway))
      : []
  const swept = withinSlots(claimed ? oneEach(reached, claimed) : reached, match, instanceId)

  const stateVersion = sqlite.transaction(() => {
    if (promoted && match) {
      // Three statements for a swap because (instance_id, rank) is unique, so
      // the slot steps out of the way before the other takes it.
      sqlite.prepare('UPDATE game_round_answers SET rank = -rank WHERE id = ?').run(promoted.slot.id)
      sqlite
        .prepare('UPDATE game_round_answers SET rank = ?, on_board = 1 WHERE id = ?')
        .run(promoted.on, match.id)
      sqlite
        .prepare('UPDATE game_round_answers SET rank = ?, on_board = 0 WHERE id = ?')
        .run(promoted.off, promoted.slot.id)
      // Anybody told "near, 11th" about this player earlier was pointed at a
      // rank that now belongs to the man who stepped aside. The feed reads
      // those ranks back to draw who nearly had what, so they follow him up.
      sqlite
        .prepare("UPDATE game_guesses SET matched_rank = ? WHERE instance_id = ? AND matched_rank = ? AND verdict = 'near'")
        .run(promoted.on, instanceId, promoted.off)
    }

    sqlite
      .prepare(
        `INSERT INTO game_guesses
           (instance_id, participant_id, client_guess_id, raw, raw_norm, verdict, matched_rank, t_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(instanceId, participant.id, clientGuessId, raw, norm(raw), verdict, match?.rank ?? null, tMs)

    appendEvent(instanceId, tMs, 'guess', participant.id, {
      raw,
      verdict,
      matchedRank: match?.rank ?? null,
      // The stat behind the rank, so a near miss can say "12th (4 goals)" on
      // every screen rather than only in the toast the guesser saw. The toast
      // is three and a half seconds of one person's phone; the feed is the
      // whole room's, and the recording's.
      value: match?.value ?? null,
      unit: match?.unit ?? null,
      // And how the badge reads it, for the rounds where the raw number is
      // not a stat: a shirt round's value is a season year. See rankOf.
      display: match?.display ?? null,
      // Only when there was more than one, so an ordinary guess writes the
      // payload it always wrote. Present means "this was a sweep", and the
      // replay does not have to count reveals sharing a timestamp to guess
      // at it — the same reason `discovered` rides on the reshuffle rather
      // than being inferred downstream.
      ...(swept.length > 1
        ? { swept: swept.map((a) => ({ rank: a.rank, name: a.name })) }
        : {}),
    })

    if (verdict === 'hit' && match) {
      // Everyone the guess named, which is usually just the one. A reveal
      // apiece, because the board, the replay and the recording are all
      // built from these events and a slot that filled without one would be
      // missing from every screen that was not watching live.
      for (const answer of swept) {
        sqlite
          .prepare('UPDATE game_round_answers SET found_at_ms = ?, found_by_participant_id = ? WHERE id = ?')
          .run(tMs, participant.id, answer.id)
        appendEvent(instanceId, tMs, 'reveal', participant.id, {
          rank: answer.rank,
          name: answer.name,
          value: answer.value,
          unit: answer.unit,
          display: answer.display,
          nationality: answer.nationality,
          photoUrl: answer.photo_url,
          footballerId: answer.footballer_id,
        })
      }

      // Ordered: done when every slot is filled. Unordered: done when enough
      // have been named — there are twenty-three in a squad and only ten
      // slots, so waiting for them all would never end.
      const done = inst.ordered
        ? (sqlite
            .prepare('SELECT COUNT(*) AS n FROM game_round_answers WHERE instance_id = ? AND on_board = 1 AND found_at_ms IS NULL')
            .get(instanceId) as { n: number }).n === 0
        : (sqlite
            .prepare('SELECT COUNT(*) AS n FROM game_round_answers WHERE instance_id = ? AND found_at_ms IS NOT NULL')
            .get(instanceId) as { n: number }).n >= inst.target
      if (done) {
        sqlite
          .prepare("UPDATE game_round_instances SET status = 'complete', ended_at_ms = ? WHERE id = ?")
          .run(tMs, instanceId)
        appendEvent(instanceId, tMs, 'round_end', null, { reason: 'complete', found: inst.target, target: inst.target })
      }
    }

    // An unrecognised name is parked for review, and looked up in the
    // background once the answer has already gone back — see
    // learnUnknownName, which is fired after this transaction commits.
    if (verdict === 'miss' && category === 'football' && !isQuestion) {
      sqlite
        .prepare(
          `INSERT INTO game_guess_reviews (instance_id, raw, raw_norm) VALUES (?, ?, ?)
           ON CONFLICT (instance_id, raw_norm) DO NOTHING`,
        )
        .run(instanceId, raw, norm(raw))
    }

    return bumpVersion(inst.room_id)
  })()

  const after = sqlite
    .prepare('SELECT status FROM game_round_instances WHERE id = ?')
    .get(instanceId) as { status: string }

  const named =
    match || isQuestion || category !== 'football'
      ? { reported: null, fitting: null }
      : knownForRound(instanceId, raw)
  // The one the round means, and the only one worth acting on: putting him on
  // the board, or deciding nobody here is him and going to look.
  const known = named.fitting
  let checking = false
  let unconfirmed: string | null = null

  if (verdict === 'miss' && category === 'football' && !isQuestion) {
    if (known == null) {
      // Nobody has heard of them. Look them up on its own, in the background,
      // after this answer has gone back — nothing waits on Wikipedia.
      checking = learnUnknownName(raw, instanceId)
    } else {
      // The database DOES know them, and they are not on this board. If they
      // belong on it, put them there now and answer the guess as the hit it
      // always was.
      //
      // This used to run only for names that were newly LEARNED, which meant
      // the fix worked exactly once per player: the first person to say a
      // missing name got the board corrected, and everybody who said it
      // afterwards — in any later round frozen before the data caught up —
      // was told they were wrong.
      //
      // Synchronous, unlike the scrape, because it is only SQL: a re-derivation
      // and a rewrite, no network. Worth the few hundred milliseconds to
      // answer the guess correctly rather than a beat later.
      const outcome = reshuffleForPlayer(instanceId, known.id, norm(raw))
      const { placed, neared } = outcome
      if (placed) {
        sqlite
          .prepare("UPDATE game_guesses SET verdict = 'hit', matched_rank = ? WHERE instance_id = ? AND client_guess_id = ?")
          .run(placed.rank, instanceId, clientGuessId)
        return {
          verdict: 'hit',
          known: null,
          checking: false,
          rank: placed.rank,
          value: placed.value,
          unit: placed.unit,
          name: placed.name,
          replayed: false,
          // One player, put on the board by a lookup rather than found on
          // it. A correction is never a sweep — reshuffleForPlayer places
          // the one man it was given.
          swept: [placed.name],
          stateVersion: roomByCode(room.code)?.state_version ?? stateVersion,
          complete: (sqlite.prepare('SELECT status FROM game_round_instances WHERE id = ?')
            .get(instanceId) as { status: string }).status === 'complete',
        }
      }
      // Not on the board, but in the round — and the tail has just been
      // rewritten to say so. The guesser gets the same answer the feed is
      // about to show everybody else; without this their own toast is the
      // only screen in the room still calling it a miss.
      if (neared) {
        return {
          verdict: 'near',
          known: null,
          checking: false,
          rank: neared.rank,
          value: quotableValue(neared.value, neared.unit),
          unit: neared.unit,
          name: neared.name,
          replayed: false,
          swept: [],
          stateVersion: roomByCode(room.code)?.state_version ?? stateVersion,
          complete: false,
        }
      }

      // In the round, and the board has already spent his country. Told the
      // same way a second Englishman shouted at the frozen board is: the name
      // handed back is the COUNTRY, so the toast reads "England · already up
      // there" rather than claiming a man who is nowhere near the board is on
      // it. Without this the guesser is the only person in the room being
      // told they were wrong about a player the game agrees is an answer.
      if (outcome.spent) {
        sqlite
          .prepare("UPDATE game_guesses SET verdict = 'duplicate' WHERE instance_id = ? AND client_guess_id = ?")
          .run(instanceId, clientGuessId)
        return {
          verdict: 'duplicate',
          known: null,
          checking: false,
          rank: null,
          value: null,
          unit: null,
          name: outcome.spent,
          replayed: false,
          swept: [],
          stateVersion: roomByCode(room.code)?.state_version ?? stateVersion,
          complete: false,
        }
      }

      // The man we settled on is not an answer to this round AT ALL, so the
      // name is still unaccounted for and nobody has gone looking.
      //
      // knownForRound already refuses a candidate who does not fit the round,
      // and says so in as many words: "a name where none of them fits is
      // treated as a name we have never heard... The lookup still runs either
      // way, so a board that can be corrected still is." It did not. Nothing
      // downstream of `fitting` ever reached learnUnknownName, so the promise
      // held only for a name with no candidates at all.
      //
      // What gets through is a stranger who fits the HINT, and a hint is
      // often a whole league. Shout "Moore" at a board of Australian Premier
      // League players and Darren Moore answers for it — Jamaican, never an
      // answer to that board, and fitted to it purely by having played in the
      // same league. The name is then accounted for by somebody nobody meant,
      // and the man the room was reaching for is never looked up.
      //
      // Cheap to be wrong about. A lookup that finds nothing new costs one
      // background search, after the answer has already gone back, and the
      // round-level and hour-long guards still apply.
      if (!outcome.inRound) checking = learnUnknownName(raw, instanceId)
    }

    // Nobody is going to look, so this is the final word, and it may only be
    // "we cannot tell". A lookup that IS running says so itself when it ends.
    if (!checking) {
      const maybe = unconfirmedByName(instanceId, raw)
      if (maybe) {
        markUnconfirmed(instanceId, raw, maybe.id)
        unconfirmed = maybe.name
      }
    }
    if (named.reported) measureMiss(instanceId, raw, named.reported.id)
  }

  return {
    verdict,
    known: unconfirmed ?? named.reported?.name ?? null,
    checking,
    rank: match?.rank ?? null,
    value: quotableValue(match?.value, match?.unit),
    unit: match?.unit ?? null,
    // Named on a near miss too: the host already said it, and confirming who
    // the server thinks they meant is the useful half of "16th, 54 goals".
    //
    // And the COUNTRY, where a country is what was already taken. The player
    // named is not up there and saying he is would be a plain lie; the thing
    // the guess ran into is England, so England is what it says.
    name: spent ?? match?.name ?? null,
    replayed: false,
    swept: swept.map((a) => a.name),
    unconfirmed: unconfirmed != null,
    // Marking the chip moved the room on again after the guess was written.
    stateVersion: verdict === 'miss' ? (roomByCode(room.code)?.state_version ?? stateVersion) : stateVersion,
    complete: after.status === 'complete',
  }
}

// ── Hints ───────────────────────────────────────────────────────────────────

export interface HintResult {
  rank: number
  clue: Record<string, string | number | null> | null
  /// What the host can still ask for on this one, in the order to offer it.
  hidden: string[]
  stateVersion: number
  replayed: boolean
}

// Take a clue on a slot that is still blank.
//
// The clue comes out of the frozen snapshot, not from the footballer tables,
// so it describes the player who was the answer when the round started even if
// the database has moved on since.
//
// It is appended to the event log rather than just returned, because the board
// track of the recording has to show the clue appearing when it was asked for.
// A hint that existed only in the host's browser would be invisible in the
// video, and the round would make no sense to watch.
// The host decides when to spend a clue — it is a shared resource, and four
// people all tapping for one is not a decision anybody made. But the CLUE
// itself is not the host's: the moment it is taken it goes in the event log,
// every client sees it on the next state, and every client opens it. Nobody
// has to read it out.
// The clues this round is currently showing, folded from the event log the
// same way every client folds it. Reading the hint events directly would miss
// the corrections a board reshuffle writes into them.
function foldOf(inst: InstanceRow) {
  const events = sqlite
    .prepare('SELECT seq, t_ms, type, actor_participant_id, payload FROM game_events WHERE instance_id = ? ORDER BY t_ms, seq')
    .all(inst.id) as ReplayEvent[]
  return reduceEvents(events, Number.POSITIVE_INFINITY, {
    title: inst.title,
    target: inst.target,
    ordered: !!inst.ordered,
    category: categoryOf(inst.type),
    metric: inst.metric,
    impliedClues: JSON.parse(inst.implied_clues),
  })
}

function foldedHints(inst: InstanceRow): TakenHint[] {
  return foldOf(inst).hints
}

/** The half of an answer row a clue is read off. */
interface AnswerClue {
  rank: number
  on_board: number
  clue_json: string | null
  found_at_ms: number | null
  footballer_id: number | null
  nationality: string | null
}

export function takeHint(instanceId: number, participant: ParticipantRow, rank: number): HintResult {
  const inst = sqlite
    .prepare('SELECT * FROM game_round_instances WHERE id = ?')
    .get(instanceId) as InstanceRow | undefined
  if (!inst) throw new RoomError('Unknown round instance', 404)
  if (inst.room_id !== participant.room_id) throw new RoomError('Wrong room', 403)
  if (participant.role !== 'host') throw new RoomError('Only the host can take a clue', 403)
  if (inst.status !== 'live') throw new RoomError(`That round is ${inst.status}`, 409)

  const fold = foldOf(inst)

  // WHO the clue is about and WHICH ROW it is shown on. On a ranked board
  // they are the same number, and that is the only reason they were ever one.
  //
  // An unordered board — "name any ten of this squad" — has no rank to hold.
  // Its rows fill from the top in the order people are named, and its answers
  // are a frozen pool that can be seventy-nine deep, so the Nth row is not the
  // Nth answer and the two numbers have to be worked out separately. They were
  // not, and the board could hold exactly one clue because of it:
  //
  //   - the ANSWER was always the lowest-ranked one still missing, so the
  //     second press of the round resolved to the same player, found its own
  //     clue already taken, and returned `replayed` — no event, no state
  //     change, nothing on any screen. Ten rows, one clue, and nine buttons
  //     that did nothing at all;
  //   - the ROW was that answer's rank in the pool, which the board can only
  //     show while it is still empty. The first name found takes row 1 and the
  //     clue goes with it, and a pool rank past ten could never be shown.
  //
  // So: the answer is the first one still missing that nobody has had a clue
  // about yet, which keeps the rule that one player cannot be clued ten times
  // over. The row is the LOWEST blank one, counting up from the bottom of the
  // pyramid — because finds fill downwards from the top, clues fill upwards
  // from the bottom, and the two only meet when the round is over anyway.
  //
  // The row the host pressed is not used on these boards. It cannot be: it is
  // a slot, the clue is about a player, and the host has no way of knowing
  // which player any given slot is going to turn out to be.
  let answer: AnswerClue | undefined
  let clued: number
  if (inst.ordered) {
    answer = sqlite
      .prepare('SELECT rank, on_board, clue_json, found_at_ms, footballer_id, nationality FROM game_round_answers WHERE instance_id = ? AND rank = ?')
      .get(instanceId, rank) as AnswerClue | undefined
    clued = rank
  } else {
    const cluedAlready = new Set(
      fold.hints.map((h) => h.footballerId).filter((x): x is number => x != null),
    )
    // A country the board has already spent cannot be scored, so the player
    // wearing it is not an answer any more however blank the row is. Cluing
    // one hands the room a name it is about to be told is wrong — see the
    // `spent` block in submitGuess, which is the same rule read the same way.
    const gone = uniqueNationality(inst.type) ? claimedNations(instanceId) : new Set<string>()
    answer = (
      sqlite
        .prepare(
          `SELECT rank, on_board, clue_json, found_at_ms, footballer_id, nationality
           FROM game_round_answers
           WHERE instance_id = ? AND on_board = 1 AND found_at_ms IS NULL ORDER BY rank`,
        )
        .all(instanceId) as AnswerClue[]
    ).find(
      (a) =>
        (a.footballer_id == null || !cluedAlready.has(a.footballer_id)) &&
        !(a.nationality != null && gone.has(a.nationality)),
    )

    const spokenFor = new Set(fold.hints.map((h) => h.rank))
    clued = 0
    for (let r = inst.target; r > fold.revealed.length; r--) {
      if (!spokenFor.has(r)) { clued = r; break }
    }
    // Every blank row already carries one, or every answer still missing has
    // already been clued. Both mean the same thing to the host and neither is
    // an error on their part.
    if (!answer || clued === 0) throw new RoomError('No clue left on this board', 409)
  }
  if (!answer || !answer.on_board) throw new RoomError('No such slot on this board', 404)
  if (answer.found_at_ms != null) throw new RoomError('That one is already found', 409)

  const room = sqlite.prepare('SELECT * FROM game_rooms WHERE id = ?').get(inst.room_id) as RoomRow
  const frozen = answer.clue_json
    ? (JSON.parse(answer.clue_json) as Record<string, string | number | null>)
    : null

  // A clue is no longer one act. The first fact comes with it and the rest
  // are asked for one at a time, so that a host can give the room a
  // nationality and hold the club back for when they are really stuck.
  //
  // Which fact comes free is decided HERE rather than on a phone, because
  // every screen in the room and the recording all have to agree about what
  // was given away and when. See CLUE_FIELDS.
  const keys = clueFieldsFor(frozen, JSON.parse(inst.implied_clues) as string[])
  const first = keys[0]
  const clue = first && frozen ? { [first]: frozen[first] } : null
  const hidden = keys.slice(1)

  // Asking twice is not a second clue, and must not move the version — the
  // board already shows it, and a recording should not blink.
  //
  // Asked of the fold rather than of the raw events, because a reshuffle moves
  // clues between slots: the hint event says rank 9 and the board now shows it
  // on 10, and only the fold knows that. This is the same answer every client
  // is looking at, which is the point — the live board and the replayed board
  // are one function.
  const already = foldedHints(inst).find((h) => h.rank === clued)
  if (already) {
    return {
      rank: clued,
      clue: already.clue,
      hidden: already.hidden,
      stateVersion: room.state_version,
      replayed: true,
    }
  }

  const stateVersion = sqlite.transaction(() => {
    // Who the clue is about, so it can follow them if the board is rewritten
    // underneath it. See reshuffleForPlayer.
    appendEvent(instanceId, Date.now() - (inst.started_at_ms ?? Date.now()), 'hint', participant.id, {
      rank: clued,
      clue,
      // Everything this answer COULD say, so the fold knows what is still on
      // offer without a database behind it. The values are not here: a
      // replay reads these events, and a fact nobody asked for must not be
      // sitting in the log where the board could draw it.
      keys,
      footballerId: answer.footballer_id,
    })
    return bumpVersion(inst.room_id)
  })()

  return { rank: clued, clue, hidden, stateVersion, replayed: false }
}

/**
 * Give the room one more fact about an answer whose clue is already up.
 *
 * The same shape as takeInitials, which has always worked this way: the host
 * decides, mid-round, to give something away, and it becomes its own event so
 * the recording can show it arriving at the moment it did.
 *
 * The value is read from the frozen answer here rather than trusted from the
 * caller. A phone asking for a fact must not be able to decide what the fact
 * says.
 */
/**
 * The answer a clue already on the board is about.
 *
 * A clue's rank is the ROW it is shown on. On a ranked board that is also the
 * answer's rank, which is the only reason these two ever read the answer
 * straight off it. An unordered board separates them — see takeHint — so the
 * row says nothing about who the clue describes, and reading by it hands out
 * facts belonging to whichever player happens to be that deep in the pool.
 * Quietly: the wrong man's position is still a position, and his nulls look
 * exactly like a Reveal button that will not fire.
 *
 * The clue has carried `footballerId` since it was first written, so that a
 * board rewritten underneath it could follow the player rather than the slot.
 * Same question, same answer. Rank stays as the fallback, for an authored
 * answer with no footballer behind it and for clues taken before the event
 * carried one.
 */
function cluedAnswer(
  instanceId: number,
  taken: TakenHint,
  rank: number,
  cols: string,
): Record<string, unknown> | undefined {
  return (
    taken.footballerId != null
      ? sqlite
          .prepare(`SELECT ${cols} FROM game_round_answers WHERE instance_id = ? AND footballer_id = ?`)
          .get(instanceId, taken.footballerId)
      : sqlite
          .prepare(`SELECT ${cols} FROM game_round_answers WHERE instance_id = ? AND rank = ?`)
          .get(instanceId, rank)
  ) as Record<string, unknown> | undefined
}

export function revealClueField(
  instanceId: number,
  participant: ParticipantRow,
  rank: number,
  key: string,
): HintResult {
  const inst = sqlite
    .prepare('SELECT * FROM game_round_instances WHERE id = ?')
    .get(instanceId) as InstanceRow | undefined
  if (!inst) throw new RoomError('Unknown round instance', 404)
  if (inst.room_id !== participant.room_id) throw new RoomError('Wrong room', 403)
  if (participant.role !== 'host') throw new RoomError('Only the host can take a clue', 403)
  if (inst.status !== 'live') throw new RoomError(`That round is ${inst.status}`, 409)

  const room = sqlite.prepare('SELECT * FROM game_rooms WHERE id = ?').get(inst.room_id) as RoomRow
  const taken = foldedHints(inst).find((h) => h.rank === rank)
  if (!taken) throw new RoomError('No clue on that slot yet', 409)
  // Asking twice is not a second fact, and must not move the version — the
  // board already shows it, and a recording should not blink. Same rule
  // takeHint and takeInitials follow.
  if (taken.clue && key in taken.clue) {
    return { rank, clue: taken.clue, hidden: taken.hidden, stateVersion: room.state_version, replayed: true }
  }
  if (!taken.hidden.includes(key)) throw new RoomError('Nothing like that on this clue', 404)

  const answer = cluedAnswer(instanceId, taken, rank, 'clue_json, on_board, found_at_ms, footballer_id') as
    | { clue_json: string | null; on_board: number; found_at_ms: number | null; footballer_id: number | null }
    | undefined
  if (!answer || !answer.on_board) throw new RoomError('No such slot on this board', 404)
  // On a ranked board the row IS the answer, so finding them fills the row and
  // there is nothing left on it to give away. On an unordered board it is not:
  // the clue's row stays blank until the finds climb that far, so the host can
  // be looking at a card full of Reveal buttons for somebody the room has
  // already named. Refusing there leaves them pressing a button that never
  // answers, to protect a secret the board is showing anyway.
  if (answer.found_at_ms != null && inst.ordered) {
    throw new RoomError('That one is already found', 409)
  }

  const frozen = answer.clue_json
    ? (JSON.parse(answer.clue_json) as Record<string, string | number | null>)
    : null
  const value = frozen?.[key] ?? null

  const stateVersion = sqlite.transaction(() => {
    // footballerId for the same reason the hint carries one: a reshuffle has
    // to be able to send this down the board after the player it describes.
    appendEvent(instanceId, Date.now() - (inst.started_at_ms ?? Date.now()), 'clue_field', participant.id, {
      rank,
      key,
      value,
      footballerId: answer.footballer_id,
    })
    return bumpVersion(inst.room_id)
  })()

  return {
    rank,
    clue: { ...(taken.clue ?? {}), [key]: value },
    hidden: taken.hidden.filter((k) => k !== key),
    stateVersion,
    replayed: false,
  }
}

export interface InitialsResult {
  rank: number
  initials: string
  stateVersion: number
  replayed: boolean
}

/**
 * "David Ginola" -> "DG"
 *
 * Every word contributes its first letter, so "Virgil van Dijk" is VVD and a
 * mononym is a single letter — which is a thin clue, but an honest one, and
 * the alternative is pretending Ronaldinho has a surname.
 *
 * A double-barrelled name counts once: Allan Saint-Maximin is AS, not ASM.
 * Splitting on the hyphen would hand over the shape of the name as well as
 * its letters, which is most of the answer on a board with one hyphenated
 * name on it.
 *
 * No full stops. They are how initials are punctuated in prose and this is
 * not prose — it is two letters on a row, read at a glance, and the dots are
 * half the characters on screen saying nothing.
 */
export function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .map((word) => word.trim()[0])
    .filter((ch): ch is string => !!ch && /\p{L}/u.test(ch))
    .map((ch) => ch.toUpperCase())
    .join('')
}

/**
 * Give away the initials of an answer whose clue is already up.
 *
 * A second, deliberate spend on the same slot rather than a tenth field in
 * the clue. The rest of the clue was frozen when the round was: it says what
 * was true of the player, and a room reading it is reading the snapshot. The
 * initials say what the ANSWER is, in the one way that is short of saying it,
 * so handing them over is a decision somebody makes at the time — which is
 * why it is its own event, its own tap, and its own moment in the recording.
 *
 * Reached only from a clue sheet, so the hint has to exist first. That is not
 * a UI convenience being enforced twice: the fold hangs the initials off the
 * hint, and there is nowhere to put them on a slot that has not got one.
 */
export function takeInitials(
  instanceId: number,
  participant: ParticipantRow,
  rank: number,
): InitialsResult {
  const inst = sqlite
    .prepare('SELECT * FROM game_round_instances WHERE id = ?')
    .get(instanceId) as InstanceRow | undefined
  if (!inst) throw new RoomError('Unknown round instance', 404)
  if (inst.room_id !== participant.room_id) throw new RoomError('Wrong room', 403)
  if (participant.role !== 'host') throw new RoomError('Only the host can take a clue', 403)
  if (inst.status !== 'live') throw new RoomError(`That round is ${inst.status}`, 409)

  // The rank comes off a clue the client is already looking at, so it is the
  // row that clue is on — which is not the answer's rank on an unordered
  // board. See cluedAnswer.
  const taken = foldedHints(inst).find((h) => h.rank === rank)
  if (!taken) throw new RoomError('No clue on that slot yet', 409)
  if (taken.initials) {
    const room = sqlite.prepare('SELECT * FROM game_rooms WHERE id = ?').get(inst.room_id) as RoomRow
    return { rank, initials: taken.initials, stateVersion: room.state_version, replayed: true }
  }

  const answer = cluedAnswer(instanceId, taken, rank, 'name, on_board, found_at_ms, footballer_id') as
    | { name: string; on_board: number; found_at_ms: number | null; footballer_id: number | null }
    | undefined
  if (!answer || !answer.on_board) throw new RoomError('No such slot on this board', 404)
  // Found since the clue was taken is a refusal only where the row and the
  // answer are the same thing — see revealClueField.
  if (answer.found_at_ms != null && inst.ordered) {
    throw new RoomError('That one is already found', 409)
  }

  const initials = initialsOf(answer.name)
  const stateVersion = sqlite.transaction(() => {
    // footballerId for the same reason the hint carries one: a reshuffle has
    // to be able to send these down the board after the player they describe.
    appendEvent(instanceId, Date.now() - (inst.started_at_ms ?? Date.now()), 'initials', participant.id, {
      rank,
      initials,
      footballerId: answer.footballer_id,
    })
    return bumpVersion(inst.room_id)
  })()

  return { rank, initials, stateVersion, replayed: false }
}

// Which of the players we already hold by this name is the one the round
// means?
//
// Knowing SOMEBODY of that name is not knowing THIS somebody. The database
// held exactly one Gueye — a Senegalese teenager at Génération Foot — so
// "Gueye" shouted at an African Everton board matched his surname, counted as
// a name we already knew, and went straight to a miss without ever looking
// anybody up. Idrissa Gana Gueye, second on that board, was unreachable behind
// a namesake who had never played in England.
//
// A WHOLE name used to be exempt from that test, on the grounds that it is an
// identification rather than a guess at one: "Marcus Thuram" at a Parma board
// holding Lilian names Marcus exactly, and the useful answer is "Marcus Thuram
// is not on this list" rather than a search for a second Marcus Thuram who
// does not exist. But a name identifies a player far less firmly than that
// assumed. The only Éderson in the database is the Atalanta midfielder born
// in 1999, and normalising away the accent makes him the only Ederson too —
// so the Manchester City goalkeeper, who has more Premier League appearances
// than anyone else on a Brazilian board, could never be reached by typing his
// name. The same thing hid Raúl Jiménez behind a Valencia B goalkeeper of
// the same name, and that one was a full name, not a mononym.
//
// So every candidate has to fit the round that asked, however completely it
// was named, and a name where none of them fits is treated as a name we have
// never heard — which is what it is: somebody of that name exists, it is not
// the one meant, and the one meant has yet to be found. The cost is Thuram:
// one background Wikipedia search that finds nothing new, after the same
// answer has already gone back.
interface Candidate {
  id: number
  name: string
  whole: boolean
}

function knownForRound(
  instanceId: number,
  raw: string,
): { reported: Candidate | null; fitting: Candidate | null } {
  const candidates = knownPlayersNamed(raw)
  if (candidates.length === 0) return { reported: null, fitting: null }

  // No hint to judge them by — a surname-initial round, say — so the best
  // reading available is the one the ordering already prefers.
  const hint = hintForInstance(instanceId)
  const fitting =
    hint === '' ? candidates[0] : candidates.find((c) => careerMatchesHint(c.id, hint)) ?? null

  // Telling the guesser who we thought they meant is a separate question from
  // whether to go looking for somebody better, and the two part company
  // exactly here. Nobody fits the round, so a lookup is warranted — and we
  // name the best candidate anyway. "Andrej Kramarić is not on this list"
  // says the spelling was fine, the man is real, and the board is the thing
  // refusing him; "No player called Kramaric" says none of that and is not
  // even true. That message is reachable whenever the lookup is skipped — a
  // name already reviewed in the last hour, or settled for good — so the
  // silence was not rare.
  //
  // A surname is reported on the same terms. It can land on a stranger — the
  // Gueye the database held was a Senegalese teenager, not Idrissa — and
  // naming him is a worse answer than naming the right man, but it is a far
  // better one than claiming nobody of that name exists. The lookup still
  // runs either way, so a board that can be corrected still is.
  return { reported: fitting ?? candidates[0], fitting }
}

// Does the database know anybody by this name, whatever the round thinks?
//
// Matched on the whole name or on the surname as a WHOLE WORD — `LIKE '%egan'`
// would have answered "Kevin Keegan" to "Egan", which is precisely the
// confusion this is meant to clear up.
//
// All of them, not the first: two players share a name far more often than the
// old LIMIT 1 allowed for, and which one is meant is the caller's question.
function knownPlayersNamed(raw: string): Candidate[] {
  const rows = sqlite
    .prepare(
      // The whole name, or the surname. Deliberately NOT any word of the
      // name, which is what this asked before: a bare forename identifies
      // nobody, and this path can put the player it picks ONTO the board.
      // "La Liga players named Fernando" was solved by typing Fernando, half
      // of it through matchesName and the other half through here.
      //
      // Matched on the recorded surname rather than the last word of the
      // name, for the same reason matchesName does — Zheng Zhi's surname is
      // the first word, and seventy-seven players in the database are like
      // him.
      // Whole names first. A whole name is an identification and a bare
      // surname is a guess at one, so when both kinds of match exist the
      // whole name is the likelier reading — and the caller takes the first
      // candidate whenever the round gives it nothing to judge them by.
      `SELECT id, name, normalize(name) = normalize(?) AS whole FROM footballers
       WHERE normalize(name) = normalize(?)
          OR (surname IS NOT NULL AND normalize(surname) = normalize(?))
       ORDER BY whole DESC
       LIMIT 8`,
    )
    .all(raw, raw, raw) as { id: number; name: string; whole: number }[]
  return rows.map((r) => ({ id: r.id, name: r.name, whole: r.whole === 1 }))
}

// ── Unknown names ───────────────────────────────────────────────────────────

/**
 * Say why a lookup ended as it did, on the row that records it.
 *
 * `unresolved` has always covered four entirely different histories — the
 * search found nobody, the article was judged not to be a man who played
 * association football, the article could not be judged at all, or the round
 * that asked declined the player — and `pending` covers a fifth, which is
 * that no lookup ever ran. From outside they are one word, and in one evening
 * that cost two correct answers: Charly Musonda on a Chelsea youth board and
 * Neco Williams on a Welsh Nottingham Forest board, both of whom resolve
 * perfectly on replay, both red, with nothing on file to say which door they
 * went out of.
 *
 * Scoped to the round that asked, because the skip guards below are: a name
 * can be refused here and queued somewhere else in the same breath.
 */
function noteReason(normalized: string, instanceId: number, reason: string): void {
  sqlite
    .prepare(
      `UPDATE game_guess_reviews SET reason = ?
       WHERE raw_norm = ? AND instance_id = ? AND status = 'pending'`,
    )
    .run(reason, normalized, instanceId)
}

// Look a name up in the background, and never make anyone wait.
//
// This fires AFTER the guess has been answered, so nothing in the round waits
// on Wikipedia — the thing the plan rightly forbids is BLOCKING on a scrape
// mid-round, not learning from one. It cannot disturb the game either: the
// round's answers were frozen at kickoff, so a player added now can only ever
// show up in the NEXT round, or through reshuffleForPlayer.
//
// It is deduped because it is expensive: three Wikipedia searches, up to five
// article scrapes and a category check, on the container that is also running
// the game. In a party game people shout nonsense constantly, so a name has
// to cost one lookup rather than one per shout.
//
// What it is NOT is permanent. It used to be — a name was attempted once and
// never again, forever, globally — and that is wrong twice over, because the
// thing being remembered is a name and a name is shared. One article judged
// not-a-footballer wrote off every namesake; worse, one article judged
// correctly locked every OTHER player of that name out of the database for
// good, which looked like a success. Three guards now, none of them forever:
// the burst, the round, and the question. See migration 0123.
/// Returns whether a lookup was actually queued, so the guess that triggered
/// it can say "checking" rather than "never heard of them" — a name that is
/// about to be looked up may yet turn out to belong on the board.
export function learnUnknownName(raw: string, instanceId: number): boolean {
  const normalized = norm(raw)
  // Not worth a network round trip: a couple of characters cannot identify
  // anybody, and the resolver would only guess.
  if (normalized.length < 4) {
    noteReason(normalized, instanceId, 'name_too_short')
    return false
  }

  // Already queued, or being looked up as we speak. This is the burst the
  // dedup was really written for — four people shouting the same name at one
  // board — and it is the only guard that has to be exact, because the row
  // below is still `pending` while the lookup runs.
  if (inFlight.has(normalized)) {
    noteReason(normalized, instanceId, 'already_looking')
    return false
  }

  // This round has already had its look. Asking twice cannot help: the
  // answers were frozen at kickoff, and the one thing a second lookup could
  // change — reshuffleForPlayer putting a newly learned player on the board —
  // already happened, or already declined to.
  const triedHere = sqlite
    .prepare(
      `SELECT 1 FROM game_guess_reviews
       WHERE raw_norm = ? AND instance_id = ? AND status <> 'pending' LIMIT 1`,
    )
    .get(normalized, instanceId)
  // Unless the answer turned on a height we never saved. Marco Verratti, 165cm,
  // was refused by "5'6\" and under" for that, and asking his article settles it.
  const unmeasured = instanceAsksHeight(instanceId)
    && knownPlayersNamed(raw).some((c) => missingSilentFields(c.id))
  if (triedHere && unmeasured) {
    sqlite
      .prepare("UPDATE game_guess_reviews SET status = 'pending', reason = NULL WHERE raw_norm = ? AND instance_id = ?")
      .run(normalized, instanceId)
  } else if (triedHere) {
    noteReason(normalized, instanceId, 'asked_this_round')
    return false
  }

  // Another round asking the SAME QUESTION, recently enough that the answer
  // cannot have changed. The question is the name plus the hint the round
  // gives Wikipedia, because that is what the search actually receives:
  // "Carrasco" on an Atlético board and "Carrasco" on a Chelsea board are
  // different queries with different right answers, and a cooldown that
  // cannot tell them apart is the bug this replaced — see migration 0123.
  //
  // Nothing here is permanent. A name is not evidence about a person; only
  // an article is, and those are blacklisted by URL in wikipedia_rejections.
  const hint = hintForInstance(instanceId)
  const recent = sqlite
    .prepare(
      `SELECT DISTINCT instance_id AS id FROM game_guess_reviews
       WHERE raw_norm = ? AND status <> 'pending'
         AND created_at > datetime('now', ?)`,
    )
    .all(normalized, `-${LOOKUP_COOLDOWN_MINUTES} minutes`) as { id: number }[]
  if (!unmeasured && recent.some((r) => hintForInstance(r.id) === hint)) {
    noteReason(normalized, instanceId, 'asked_recently')
    return false
  }

  // Queued, not fired. Four people guessing wildly used to start four
  // scrapes at once, each one a run of Wikipedia fetches and a parse, on a
  // container that is also running the game.
  inFlight.add(normalized)
  learnQueue.push({ raw, normalized })

  // Said out loud, so every screen in the room can show the chip waiting
  // rather than wrong. A miss is three answers wearing one word and this is
  // the one that is not an answer YET — red lands instantly and a few
  // seconds later the same name can turn out to be eleventh, which reads as
  // a bug even though both states were honest when they were drawn.
  //
  // In the event log rather than only in the reply, because the guesser's
  // phone is not the only screen the chip is on, and the recording has to
  // show the wait it actually had.
  const inst = sqlite
    .prepare('SELECT room_id, started_at_ms FROM game_round_instances WHERE id = ?')
    .get(instanceId) as { room_id: number; started_at_ms: number | null } | undefined
  if (inst) {
    appendEvent(instanceId, Date.now() - (inst.started_at_ms ?? Date.now()), 'lookup', null, { raw })
    bumpVersion(inst.room_id)
    roomChanged?.(inst.room_id, 'lookup')
  }

  // Next tick, not this one.
  //
  // The chip has just been written and broadcast, and the resolver's first
  // act is synchronous SQLite -- better-sqlite3 has no other kind. Called
  // here, that work runs before this tick ends, so the socket carrying the
  // chip does not flush until it finishes, and the next guess's request is
  // not read until then either. The room saw a name it had typed sit there
  // with nothing next to it while somebody else's lookup ran.
  //
  // setImmediate puts the lookup after the I/O that is already waiting. The
  // queue still drains one name at a time, which is the point of having a
  // queue; it just stops holding the door shut behind it.
  setImmediate(() => void drainLearnQueue())
  return true
}

/**
 * Is this article a man who played association football?
 *
 * The auto-scrape used to take whatever Wikipedia's search returned for a name
 * somebody shouted at a camera, which is how a database of men's footballers
 * acquires actors and women's internationals. Both are real people with real
 * articles; neither can ever appear on one of these boards, so creating them
 * is pure pollution of the table every round is derived from.
 *
 * Categories are the test, because they are the thing Wikipedia maintains
 * deliberately: "English men's footballers", "21st-century American
 * sportswomen", "American male film actors".
 *
 * Note the word boundaries. "women's" CONTAINS the substring "men's", so a
 * naive check for men's football passes every women's footballer on the site.
 */
type FootballerVerdict = 'yes' | 'no' | 'unknown'

export async function isMensFootballer(wikipediaUrl: string): Promise<FootballerVerdict> {
  const title = decodeURIComponent(wikipediaUrl.split('/wiki/').pop() ?? '').replace(/_/g, ' ')
  // No title to ask about is a broken row, not a slow network: there is
  // nothing to come back for.
  if (!title) return 'no'

  // The roster answers this without asking, for every article it holds, which
  // is the question it was built for: Wikidata files the occupation and the
  // sex, and the only reason this was ever a network call is that we did not
  // hold them locally.
  //
  // Only a POSITIVE record decides it. A female row is a 'no' and a male row
  // is a 'yes'; a row with the sex left off, or an article the roster has
  // never heard of, falls through to the categories exactly as before. The
  // roster is a shadow of the source, and where it is silent the source still
  // speaks.
  const known = rosterSexForArticle(wikipediaUrl)
  if (known === 'female') return 'no'
  if (known === 'male') return 'yes'

  const url =
    `https://en.wikipedia.org/w/api.php?action=query&format=json&redirects=1&prop=categories` +
    `&cllimit=max&titles=${encodeURIComponent(title)}`

  let cats: string[]
  try {
    const res = await fetch(url, {
      headers: WIKI_HEADERS,
      signal: AbortSignal.timeout(15000),
    })
    // A 503 or a rate limit is Wikipedia having a moment, not an answer.
    if (!res.ok) return 'unknown'
    const data = (await res.json()) as {
      query?: { pages?: Record<string, { categories?: { title: string }[] }> }
    }
    cats = Object.values(data.query?.pages ?? {}).flatMap((pg) =>
      (pg.categories ?? []).map((c) => c.title),
    )
  } catch {
    // Unreachable Wikipedia is not evidence of anything.
    return 'unknown'
  }
  // Every article on the site has categories, so none coming back means the
  // question did not get asked properly — a redirect we did not follow, a
  // response shape that changed — rather than that the answer is no.
  if (cats.length === 0) return 'unknown'

  // Rejected outright, before anything else is considered.
  if (cats.some((c) => /\bwomen'?s\b|sportswomen/i.test(c))) return 'no'
  // And it has to be football at all, which is what keeps the actors out.
  return cats.some((c) => /footballer|association football|soccer/i.test(c)) ? 'yes' : 'no'
}

/** Undo a scrape we should not have made. Career rows cascade with the row. */
function discardScrapedFootballer(id: number, why: string, raw: string): void {
  sqlite.prepare('DELETE FROM footballers WHERE id = ?').run(id)
  console.log(`[reviews] discarded "${raw}" (${why})`)
}

// What the round can tell Wikipedia about the name being looked up.
//
// A surname on its own identifies nobody: "Ivanovic" shouted at "Eastern
// European Chelsea players" went to the search with nothing attached, came
// back as a different Ivanović entirely, and — being correctly judged not to
// be on that board — was discarded, so the guess was wrong and typing
// "Branislav Ivanović" in full was the only way through. The round knows it is
// a Chelsea round. The solo game has always passed this hint; this path never
// did.
export function hintFor(normalized: string): string {
  const row = sqlite
    .prepare(
      `SELECT r.instance_id AS id
       FROM game_guess_reviews r
       WHERE r.raw_norm = ? AND r.status = 'pending'
       ORDER BY r.id DESC LIMIT 1`,
    )
    .get(normalized) as { id: number } | undefined
  return row ? hintForInstance(row.id) : ''
}

// The same question asked of a round directly, for the callers that have one
// in their hand and do not need to go looking through the reviews.
export function hintForInstance(instanceId: number): string {
  const row = sqlite
    .prepare('SELECT params_json AS params FROM game_round_instances WHERE id = ?')
    .get(instanceId) as { params: string } | undefined
  if (!row) return ''
  try {
    const p = JSON.parse(row.params) as Record<string, string>
    // A club names a squad, so it narrows hardest. A league is weaker but
    // still better than nothing, and a round with neither gives nothing.
    return p.club ?? p.clubA ?? p.league ?? ''
  } catch {
    return ''
  }
}

/**
 * Point every old near miss back at the player it was actually about.
 *
 * A guess records WHICH ANSWER it was by the slot that answer was in, and
 * until the fix next door a man inserted into the tail pushed everybody below
 * him down without taking those numbers with him. Rounds played before that
 * have tails reading several names out of step — a Leeds board with six late
 * arrivals credited Djed Spence's row to somebody who never said his name.
 *
 * The raw text is the one thing those rows did not lose, so the repair is to
 * match it against the pool again and believe the answer rather than the
 * number. Exactly the game's own matcher, asked the game's own way round:
 * spelled right first, and the typo allowance only if that reaches nobody.
 *
 * Nothing is written unless exactly one answer fits and it is not the one
 * already recorded. A guess that now matches two names, or none — the man was
 * pushed out of the pool altogether — keeps what it has: a number that may be
 * wrong is no reason to replace it with a guess that certainly is.
 *
 * Idempotent, so it runs on every boot and does nothing from the second one
 * onwards. Only 'near' guesses: a hit is recorded on the answer row itself,
 * by id, and never had a rank to lose.
 */
export function repairNearMissRanks(): number {
  const instances = sqlite
    .prepare("SELECT id FROM game_round_instances WHERE status != 'live'")
    .all() as { id: number }[]

  const setRank = sqlite.prepare('UPDATE game_guesses SET matched_rank = ? WHERE id = ?')
  let fixed = 0

  for (const inst of instances) {
    const answers = sqlite
      .prepare('SELECT rank, name, surname_norm FROM game_round_answers WHERE instance_id = ?')
      .all(inst.id) as { rank: number; name: string; surname_norm: string | null }[]
    if (answers.length === 0) continue

    const guesses = sqlite
      .prepare(
        `SELECT id, raw, matched_rank FROM game_guesses
          WHERE instance_id = ? AND verdict = 'near' AND matched_rank IS NOT NULL`,
      )
      .all(inst.id) as { id: number; raw: string; matched_rank: number }[]

    for (const g of guesses) {
      const exact = answers.filter((a) => matchesName(g.raw, a.name, a.surname_norm, false))
      const hits = exact.length > 0
        ? exact
        : answers.filter((a) => matchesName(g.raw, a.name, a.surname_norm))
      if (hits.length !== 1 || hits[0].rank === g.matched_rank) continue
      setRank.run(hits[0].rank, g.id)
      fixed++
    }
  }

  if (fixed > 0) console.log(`[rooms] repaired ${fixed} near-miss rank(s)`)
  return fixed
}

/**
 * Forget the hour-long skips, because this process is new.
 *
 * An `unresolved` review buys a name an hour off, so that shouting it again
 * during the same round does not start the same doomed search. That is right
 * for a round and wrong for a deploy: the lookups most likely to be sitting
 * in that window are the ones that just failed, and the reason a deploy
 * happened is usually that they should not have. Fixing the resolver and then
 * being unable to prove it for an hour — on exactly the names that exposed
 * the bug — is the wrong way round.
 *
 * Only `unresolved`. A `resolved` row is a lookup that worked, and clearing
 * it would buy a repeat of a search that already succeeded; its own cooldown
 * expires soon enough. Nothing is permanent here any more — the one verdict
 * that outlives a deploy is a rejected ARTICLE, in wikipedia_rejections,
 * which a restart has no opinion about either.
 */
export function clearLookupCooldowns(): void {
  const { changes } = sqlite
    .prepare(`DELETE FROM game_guess_reviews WHERE status = 'unresolved'`)
    .run()
  if (changes > 0) console.log(`[reviews] cleared ${changes} lookup cooldown(s) on boot`)
}

/** Whether this round turned the player down only for want of a league record. */
function unconfirmedFor(instanceId: number, footballerId: number): boolean {
  const inst = sqlite
    .prepare('SELECT type, params_json, metric FROM game_round_instances WHERE id = ?')
    .get(instanceId) as { type: string; params_json: string; metric: string } | undefined
  if (!inst) return false
  return leagueUnknownFor(
    inst.type, JSON.parse(inst.params_json) as Record<string, string>, inst.metric as Metric, footballerId,
  )
}

/**
 * The one player we hold by this name, if this round cannot rule him out.
 *
 * Only when the name settles on one man: a surname eight players share would
 * make a maybe out of nearly every wrong answer.
 */
function unconfirmedByName(instanceId: number, raw: string): Candidate | null {
  const named = knownPlayersNamed(raw)
  const whole = named.filter((c) => c.whole)
  const pool = whole.length > 0 ? whole : named
  return pool.length === 1 && unconfirmedFor(instanceId, pool[0].id) ? pool[0] : null
}

/**
 * Put the "can't confirm" on the chip, and on file.
 *
 * The review row keeps the player on it, resolved, so the rows wearing this
 * reason are a list of the club histories worth filling in. It is never left
 * `unresolved`, because those are swept on every boot. See migration 0149.
 */
function markUnconfirmed(instanceId: number, raw: string, footballerId: number): void {
  const inst = sqlite
    .prepare('SELECT room_id, started_at_ms FROM game_round_instances WHERE id = ?')
    .get(instanceId) as { room_id: number; started_at_ms: number | null } | undefined
  if (!inst) return
  sqlite
    .prepare(
      `UPDATE game_guess_reviews
       SET status = 'resolved', reason = 'league_unknown', resolved_footballer_id = ?
       WHERE instance_id = ? AND raw_norm = ?`,
    )
    .run(footballerId, instanceId, norm(raw))
  appendEvent(instanceId, Date.now() - (inst.started_at_ms ?? Date.now()), 'guess_unconfirmed', null, { raw })
  bumpVersion(inst.room_id)
  roomChanged?.(inst.room_id, 'guess_unconfirmed')
}

/**
 * Read the heights we never saved for the players of this name, and return the
 * one who turns out to be an answer to a round that asked.
 *
 * Before the search, which looks for people we do NOT hold: "Verratti" is a
 * surname on a player already in the database, and it came back with nobody.
 */
async function heldButUnmeasured(raw: string, normalized: string): Promise<number | null> {
  const rounds = (sqlite
    .prepare("SELECT DISTINCT instance_id AS id FROM game_guess_reviews WHERE raw_norm = ? AND status = 'pending'")
    .all(normalized) as { id: number }[]).filter((r) => instanceAsksHeight(r.id))
  if (rounds.length === 0) return null
  const filled: number[] = []
  for (const c of knownPlayersNamed(raw)) {
    if (!missingSilentFields(c.id)) continue
    try {
      await fillSilentFields(c.id)
      filled.push(c.id)
    } catch (err) {
      console.warn(`[reviews] could not fill in footballer ${c.id}:`, err)
    }
  }
  if (filled.length === 0) return null
  // The fingerprint counts in whole seconds, and this may be the second write
  // of this one.
  answerCache.clear()
  for (const r of rounds) {
    const inst = sqlite.prepare('SELECT * FROM game_round_instances WHERE id = ?').get(r.id) as InstanceRow
    const fits = derivedAnswers(inst).find((a) => a.footballer_id != null && filled.includes(a.footballer_id))
    if (fits) return fits.footballer_id
  }
  return null
}

function instanceAsksHeight(instanceId: number): boolean {
  const inst = sqlite
    .prepare('SELECT type, params_json FROM game_round_instances WHERE id = ?')
    .get(instanceId) as { type: string; params_json: string } | undefined
  return inst != null && asksHeight(inst.type, JSON.parse(inst.params_json) as Record<string, string>)
}

/**
 * On a round about height, tell the room how tall the wrong answer is.
 *
 * His name goes with it when several players share the one that was typed:
 * "Silva" is eight men, and a bare figure would not say whose it is.
 */
function measureMiss(instanceId: number, raw: string, footballerId: number): void {
  if (!instanceAsksHeight(instanceId)) return
  const him = sqlite
    .prepare('SELECT name, height_cm FROM footballers WHERE id = ?')
    .get(footballerId) as { name: string; height_cm: number | null } | undefined
  if (him?.height_cm == null) return
  const inst = sqlite
    .prepare('SELECT room_id, started_at_ms FROM game_round_instances WHERE id = ?')
    .get(instanceId) as { room_id: number; started_at_ms: number | null }
  const height = heightLabel(him.height_cm)
  const shared = norm(him.name) !== norm(raw) && knownPlayersNamed(raw).length > 1
  appendEvent(instanceId, Date.now() - (inst.started_at_ms ?? Date.now()), 'guess_measured', null, {
    raw,
    actual: shared ? `${him.name}, ${height}` : height,
  })
  bumpVersion(inst.room_id)
  roomChanged?.(inst.room_id, 'guess_measured')
}

/**
 * Tell every round that asked about this name that the asking is over.
 *
 * Rounds, not live rounds. A round that ended while Wikipedia was being slow
 * still has the chip in its feed and in its recording, and a spinner frozen
 * at the end of a video is exactly the thing this was added to stop.
 */
function endLookup(raw: string, normalized: string): void {
  const asked = sqlite
    .prepare('SELECT DISTINCT instance_id AS id FROM game_guess_reviews WHERE raw_norm = ?')
    .all(normalized) as { id: number }[]
  for (const { id } of asked) {
    const inst = sqlite
      .prepare('SELECT room_id, started_at_ms FROM game_round_instances WHERE id = ?')
      .get(id) as { room_id: number; started_at_ms: number | null } | undefined
    if (!inst) continue
    appendEvent(id, Date.now() - (inst.started_at_ms ?? Date.now()), 'lookup_done', null, { raw })
    bumpVersion(inst.room_id)
    // The guess has its final verdict now, and it may have been the last life.
    settleRound(id)
    roomChanged?.(inst.room_id, 'lookup_done')
  }
}

const learnQueue: { raw: string; normalized: string }[] = []

/**
 * How many names may be looked up at once.
 *
 * It was one, and one was right when every unknown name meant four Wikipedia
 * searches and up to five scrapes: four people shouting at a board would
 * have started four of those at once on the container running the game.
 *
 * The roster changed what is in the queue. Most names now cost no network at
 * all -- they are refused from disk -- and the ones that do are fewer and
 * already know which article to read. What is left is a queue where a guess
 * that needs nothing waits behind one that needs Wikipedia, which is what
 * five quick guesses all spinning at once actually was.
 *
 * Three, not more: the politeness gaps inside a single resolve still hold,
 * so this is three paced conversations rather than a burst, and a round has
 * never had more than a handful of unknown names in flight anyway.
 */
const LEARN_WORKERS = 3
let workers = 0

/// Names queued or in the resolver right now. The review row is still
/// `pending` for the whole of that, so the database cannot answer this.
const inFlight = new Set<string>()

/// How long the same question gets the same answer for. Long enough that a
/// round full of shouting costs one lookup, short enough that a player is
/// never lost — which is the entire lesson of 0119 and 0123.
const LOOKUP_COOLDOWN_MINUTES = 60

/**
 * Start workers until the queue is covered or the limit is reached.
 *
 * Synchronous on purpose: it is called from the guess path by way of
 * setImmediate, and all it does is decide whether anybody needs to start.
 */
function drainLearnQueue(): void {
  while (workers < LEARN_WORKERS && learnQueue.length > 0) {
    workers += 1
    void runLearnWorker()
  }
}

async function runLearnWorker(): Promise<void> {
  try {
    while (learnQueue.length > 0) {
      const next = learnQueue.shift()!
      // EVERYTHING in here is inside a catch. This runs detached from any
      // request, so an escaping rejection is an unhandled rejection, and an
      // unhandled rejection takes the whole server down — which is what a
      // guess answering 502 looks like from a phone.
      try {
        let id: number | null = null
        let created = false
        // What the roster said, carried back from the resolver rather than
        // asked again. It is the same question over the same 221,000 rows,
        // and the second asking was pure duplicate work on the one thread the
        // room is running on.
        let said: RosterVerdict['kind'] | undefined
        // Which door this went out of, for the row that records it. Null all
        // the way through means nothing went wrong, which is what a resolved
        // row has to say. See noteReason.
        let reason: string | null = null
        try {
          id = await heldButUnmeasured(next.raw, next.normalized)
          if (id == null) {
            ;({ id, created, verdict: said } = await resolveOrCreateFootballer(
              next.raw,
              hintFor(next.normalized),
            ))
          }
        } catch (err) {
          console.warn(`[reviews] could not resolve "${next.raw}":`, err)
          id = null
          // The resolver threw, which is Wikipedia or the parse falling over
          // — a different thing entirely from the search answering and
          // naming nobody, and the two used to be indistinguishable.
          reason = 'lookup_failed'
        }
        if (id == null && reason == null) {
          // Why nobody was found, which the resolver answers in two quite
          // different ways. "The roster has never heard of that name" is a
          // fact about the name; "the search came back with nobody usable" is
          // a fact about the search. Both used to be `no_match`, and a red
          // chip that should have been green could not say which it was.
          const kind = said ?? rosterVerdict(next.raw).kind
          reason =
            kind === 'nobody' ? 'not_in_roster'
            : kind === 'not_male' ? 'not_a_mens_footballer'
            : 'no_match'
        }

        // What the search found is not necessarily anybody who could be on a
        // Tenable board. Checked only for rows this scrape CREATED: somebody
        // already in the database got there by a route that is not this one,
        // and is not ours to second-guess or delete.
        if (id != null && created) {
          const wiki = (sqlite
            .prepare('SELECT wikipedia_url FROM footballers WHERE id = ?')
            .get(id) as { wikipedia_url: string | null } | undefined)?.wikipedia_url
          const verdict = wiki ? await isMensFootballer(wiki) : 'no'
          if (verdict !== 'yes') {
            // 'no' is a judgement about the person; 'unknown' is Wikipedia
            // not answering. They discard the same row and they are not the
            // same event, so they do not get the same word.
            reason = verdict === 'no' ? 'not_a_mens_footballer' : 'identity_unchecked'
            discardScrapedFootballer(
              id,
              verdict === 'no' ? 'not a male association footballer' : 'could not check who they are',
              next.raw,
            )
            id = null
            created = false
            // The permanent record goes against the ARTICLE, which is what
            // was actually judged. An actor will still be an actor tomorrow,
            // so there is no reason to pay for that search twice — but the
            // name somebody shouted is shared by every namesake on the site,
            // and writing the verdict there wrote off all of them. Yannick
            // Carrasco, 198 Atlético appearances, lost to a board of Atlético
            // wingers that way. See migration 0123.
            //
            // 'unknown' records nothing at all: Wikipedia being down says
            // nothing about the person, and the name's own cooldown is the
            // whole of the protection it deserves.
            if (verdict === 'no' && wiki) {
              rejectArticle(wiki, 'not a male association footballer', next.raw)
            }
            sqlite
              .prepare(
                `UPDATE game_guess_reviews SET status = 'unresolved', reason = ?
                 WHERE raw_norm = ? AND status = 'pending'`,
              )
              .run(reason, next.normalized)
            continue
          }
        }

        // Which rounds actually asked for this name — read BEFORE the status
        // update below clears the pending rows that identify them. Rounds, not
        // live rounds: a round that ended while Wikipedia was being slow still
        // asked, and the player is no less an answer to it for that.
        const asked = sqlite
          .prepare(
            `SELECT DISTINCT instance_id FROM game_guess_reviews
             WHERE raw_norm = ? AND status = 'pending'`,
          )
          .all(next.normalized) as { instance_id: number }[]

        // Mark every pending row for this name, in whatever room it was said,
        // so the next attempt is skipped whether it worked or not.
        sqlite
          .prepare(
            `UPDATE game_guess_reviews
             SET status = ?, reason = ?, resolved_footballer_id = ?
             WHERE raw_norm = ? AND status = 'pending'`,
          )
          .run(id == null ? 'unresolved' : 'resolved', reason, id, next.normalized)
        // The search found nobody, which says nothing about a man we already
        // hold and could not place.
        if (id == null) {
          for (const row of asked) {
            const held = knownForRound(row.instance_id, next.raw).reported
            if (held) measureMiss(row.instance_id, next.raw, held.id)
            const maybe = unconfirmedByName(row.instance_id, next.raw)
            if (maybe) markUnconfirmed(row.instance_id, next.raw, maybe.id)
          }
        }
        if (id != null) {
          console.log(`[reviews] learned "${next.raw}" -> footballer ${id}`)
          // If they belong on a board being played right now, put them there.
          let belongs = false
          // A throw in here looks exactly like a player who did not belong —
          // same discard, same `unresolved` — and it is the opposite: the
          // board failed to answer, not the player. Remembered so the row
          // can tell them apart.
          let threw = false
          for (const row of asked) {
            try {
              const outcome = reshuffleForPlayer(row.instance_id, id, next.normalized, created)
              if (outcome.belongs || outcome.inRound) belongs = true
            } catch (err) {
              threw = true
              console.error(`[reviews] reshuffle failed for instance ${row.instance_id}:`, err)
            }
          }

          // Scraped for this round, kept only if it was for this round. A
          // name shouted at a board it has nothing to do with is a wrong
          // answer, and a wrong answer is not a reason to add somebody to the
          // database every future round is derived from.
          //
          // Again, only what this scrape created. And the test is whether
          // they are an answer to the ROUND, not whether they made the board:
          // the frozen fifty is the question, the ten is only the scoreboard.
          // A near miss is a right answer ranked too low, and deleting one is
          // how the game lost Subotić eleventh on a Bundesliga board, over
          // and over, with nothing to show for it but a red chip.
          //
          // A live board can also decline a correct answer (see
          // ReshuffleOutcome), and that too is not a reason to delete a real
          // player from the database every future round is derived from.
          // Nor is "we cannot tell" a no. He is kept, because he may well be
          // an answer and the next person to say him should not wait on
          // Wikipedia to hear the same thing.
          let unconfirmed = false
          if (!belongs && !threw) {
            for (const row of asked) {
              if (!unconfirmedFor(row.instance_id, id)) continue
              unconfirmed = true
              markUnconfirmed(row.instance_id, next.raw, id)
            }
          }
          // Before the discard, which is the last moment his height is known.
          if (!belongs) for (const row of asked) measureMiss(row.instance_id, next.raw, id)
          if (created && !belongs && !unconfirmed) {
            discardScrapedFootballer(id, 'not on the board of the round that asked', next.raw)
            // 'unresolved', not 'rejected'. Rejection is permanent and global
            // — right for an actor, who will still be an actor tomorrow, and
            // wrong for this, which says nothing about the person and
            // everything about the board they were shouted at. Egil Østenstad
            // is a real footballer with real Premier League goals who was
            // discarded here because a bug kept Ø out of the O round, and the
            // permanent skip then meant no amount of guessing him again would
            // ever try once more.
            //
            // The hour window does the job instead: long enough that nobody
            // re-scrapes him by shouting during the same round, short enough
            // that the next round gets a fresh look. The row ends with no
            // footballer attached, which is what unresolved means.
            sqlite
              .prepare(
                `UPDATE game_guess_reviews SET status = 'unresolved', reason = ?, resolved_footballer_id = NULL
                 WHERE raw_norm = ? AND status = 'resolved'`,
              )
              .run(threw ? 'reshuffle_failed' : 'not_in_round', next.normalized)
          }
        }
      } catch (err) {
        console.error(`[reviews] background lookup failed for "${next.raw}":`, err)
      } finally {
        // Whatever happened — resolved, discarded, thrown, or `continue`d
        // past — the name is no longer in the resolver, so the next person
        // to shout it is subject to the database's rules and not this set.
        inFlight.delete(next.normalized)
        // And the chip stops waiting, in the same breath and on the same
        // terms. A lookup that threw has still finished; a spinner left
        // turning on a guess nobody is still looking at is a worse answer
        // than the red one it replaced.
        //
        // The verdict it settles on is somebody else's business: the board
        // correction, if there was one, has already rewritten it above, and
        // this only takes the spinner off whatever is underneath.
        endLookup(next.raw, next.normalized)
      }
    }
  } finally {
    workers -= 1
  }
}

export interface ReviewResolution {
  added: string[]
  alreadyKnown: string[]
  failed: string[]
}

// Turn the names the game did not recognise into players it does.
//
// Every unrecognised guess has been recorded in game_guess_reviews since the
// room code was written, and nothing has ever read it. This is what it was
// for: a guess the database has never heard of is not a bug report, it is a
// gap, and the person who found it has just told us exactly which one.
//
// AFTER the round, never during it. Resolving means fetching Wikipedia, which
// is unbounded, and the round's answers are frozen anyway — a player added
// mid-round could not appear on a board that was settled at kickoff. What it
// buys is the NEXT time somebody says that name.
//
// Bounded per call, because each name is a handful of network round trips and
// this runs inside a request.
const REVIEW_BATCH = 8

export async function resolvePendingReviews(roomId: number): Promise<ReviewResolution> {
  const pending = sqlite
    .prepare(
      `SELECT r.id, r.raw FROM game_guess_reviews r
       JOIN game_round_instances i ON i.id = r.instance_id
       WHERE i.room_id = ? AND r.status = 'pending'
       ORDER BY r.id LIMIT ?`,
    )
    .all(roomId, REVIEW_BATCH) as { id: number; raw: string }[]

  const out: ReviewResolution = { added: [], alreadyKnown: [], failed: [] }

  for (const review of pending) {
    let id: number | null = null
    let created = false
    try {
      // No club hint: the guess was a bare name, which is the whole reason it
      // did not match anything.
      ;({ id, created } = await resolveOrCreateFootballer(review.raw, ''))
    } catch {
      // A scrape that throws is a name we could not resolve, not a reason to
      // abandon the rest of the batch.
      id = null
    }

    if (id == null) {
      out.failed.push(review.raw)
      sqlite.prepare("UPDATE game_guess_reviews SET status = 'unresolved' WHERE id = ?").run(review.id)
      continue
    }

    ;(created ? out.added : out.alreadyKnown).push(review.raw)
    sqlite
      .prepare("UPDATE game_guess_reviews SET status = 'resolved', resolved_footballer_id = ? WHERE id = ?")
      .run(id, review.id)
  }

  return out
}

/**
 * Two different questions, which used to be one and should never have been.
 *
 * `belongs` is about the PLAYER: are they an answer to this round? That is
 * what decides whether a scrape is kept, because the rule is that Tenable
 * only learns people who were on the board of the round that asked.
 *
 * `placed` is about the BOARD: was the live one actually rewritten? That is
 * what decides whether the guess scores, and it can fail for reasons that
 * say nothing about the player — the round ended while Wikipedia was slow, or
 * slotting them in would have pushed somebody's found answer off the bottom.
 *
 * Conflating them cost us İlkay Gündoğan. He is sixth on Germany's Premier
 * League goals, the board had an empty sixth slot, and adding him pushed the
 * already-found tenth off the board — so the reshuffle correctly declined,
 * and the caller read that as "not on this board" and deleted him.
 */
/**
 * Everyone who was right about this player, not only whoever happened to
 * trigger the correction.
 *
 * Matched by NAME, not by the string that fired the reshuffle. The trigger is
 * one spelling of one guess, and the people who were right said it their own
 * way: "Dejan stefanovic" and "Stefanovic" are two raws with two raw_norms, so
 * correcting the one that fired left the other sitting in red beside it — in
 * the feed, and in the recording, for good. The question is who was right
 * about this player, and matchesName is the function that answers it
 * everywhere else in the game.
 *
 * The trigger is still included outright. It is the guess being answered, and
 * it does not have to pass a name test to deserve its own correction.
 */
function vindicatedRaws(
  instanceId: number,
  rawNorm: string,
  name: string,
  surname: string | null,
): { raw: string }[] {
  const inst = sqlite
    .prepare('SELECT type, params_json FROM game_round_instances WHERE id = ?')
    .get(instanceId) as { type: string; params_json: string } | undefined
  const giveaway = inst ? giveawayOf(inst.type, inst.params_json) : []
  return (
    sqlite
      .prepare('SELECT DISTINCT raw FROM game_guesses WHERE instance_id = ?')
      .all(instanceId) as { raw: string }[]
  ).filter(
    (g) =>
      norm(g.raw) === rawNorm ||
      // "Black" was no answer before this player arrived and is none now.
      (matchesName(g.raw, name, surname) && !onlyGivesBack(g.raw, giveaway)),
  )
}

// The surname as recorded, which is the one matchesName wants — Zheng Zhi's is
// the first word of his name, and seventy-seven players are like him.
function recordedSurname(footballerId: number | null | undefined): string | null {
  if (footballerId == null) return null
  const row = sqlite
    .prepare('SELECT surname FROM footballers WHERE id = ?')
    .get(footballerId) as { surname: string | null } | undefined
  return row?.surname ?? null
}

/// A player who turned out to be an answer to the round but not to the board.
interface NearMiss {
  rank: number
  name: string
  value: number
  unit: string | null
}

interface ReshuffleOutcome {
  belongs: boolean
  /**
   * Whether they are an answer to this round AT ALL — anywhere in the frozen
   * fifty, not just the ten on the board.
   *
   * `belongs` is about the board and this is about the round, and the scrape
   * is worth keeping for either. Neven Subotić has 232 Bundesliga appearances
   * against a board that cut at 235: eleventh, which is exactly the near miss
   * the frozen tail exists to report. Judging him by `belongs` alone deleted
   * him on arrival, every time he was shouted, so the game could never say
   * "eleventh, 232" and he could never be anything but wrong.
   */
  inRound: boolean
  placed: { rank: number; name: string; value: number; unit: string | null } | null
  /**
   * Where the frozen tail has just put them, when they are an answer to the
   * round but below the board.
   *
   * Null on every outcome that did not rewrite a tail — including one that
   * already had them in it, where there was nothing to correct. See
   * placeInTail.
   */
  neared?: NearMiss | null
  /**
   * The country this board had already spent, when that is the only reason a
   * correct answer was turned away.
   *
   * Carries the COUNTRY rather than the player, for the same reason the
   * duplicate verdict does: "England · already up there" is the true thing to
   * say, and "Freddie Woodman is already up there" is not.
   */
  spent?: string | null
  /**
   * Who the arrival pushed off the board, if anybody.
   *
   * Only names the room had already FOUND. The board is ten rows, so a late
   * answer always displaces the tenth — but if nobody had found them their
   * row was a blank slot before and is a blank slot after, nothing visible
   * happened, and announcing it would hand over a frozen answer the room
   * never earned. A green row turning back into an empty one is the case
   * that needs explaining, and it is the only one this reports.
   */
  bumped?: string[]
}

const NOT_THIS_ROUND: ReshuffleOutcome = { belongs: false, inRound: false, placed: null }

// A late answer joining an unordered board.
//
// Nothing moves: the name is appended to the pool, takes the next slot, and
// everybody already on the board stays exactly where they are. It goes out as
// a board_reshuffle rather than a plain reveal so the guess feed gets its
// correction too — everyone who said the name has been shown in red next to
// the right answer, on camera, and they were right all along.
function placeOnUnorderedBoard(
  inst: InstanceRow,
  answer: TenableAnswer,
  rawNorm: string,
  discovered: boolean,
): ReshuffleOutcome {
  const instanceId = inst.id
  const already = sqlite
    .prepare('SELECT 1 FROM game_round_answers WHERE instance_id = ? AND footballer_id = ?')
    .get(instanceId, answer.footballer_id)
  if (already) return { belongs: true, inRound: true, placed: null }

  // A board of ten countries can only take one of each, and a player who
  // arrives mid-round came in by a door that never asked.
  //
  // The guess engine refuses a second Englishman shouted at the frozen board
  // — see the `spent` block in submitGuess — but that rule is read off the
  // answers the freeze dealt, and a name LEARNED from Wikipedia while the
  // round is live is appended straight to the pool and marked found. So
  // Freddie Woodman went up on a Liverpool board that already had Trent
  // Alexander-Arnold on it, and the round was about to end one country short
  // of the ten it asked for.
  //
  // He is still an answer to the round, so `belongs` stays true and the
  // scrape is kept: this says nothing about the player and everything about
  // the board he was shouted at. The country he came for is simply gone.
  if (
    uniqueNationality(inst.type) &&
    answer.nationality &&
    claimedNations(instanceId).has(answer.nationality)
  ) {
    return { belongs: true, inRound: true, placed: null, spent: answer.nationality }
  }

  const tMs = Date.now() - (inst.started_at_ms ?? Date.now())
  const guesser = sqlite
    .prepare('SELECT participant_id FROM game_guesses WHERE instance_id = ? AND raw_norm = ? ORDER BY id DESC LIMIT 1')
    .get(instanceId, rawNorm) as { participant_id: number } | undefined
  const vindicated = vindicatedRaws(
    instanceId, rawNorm, answer.name, recordedSurname(answer.footballer_id),
  )

  const params = JSON.parse(inst.params_json) as Record<string, string>
  const normalized = norm(answer.name)
  const ids = answer.footballer_id != null ? [answer.footballer_id] : []
  const clueFor = clueWriter(inst.type, params, ids)
  const surnames = surnamesForFootballers(ids)

  // Read back outside the transaction, so a ping is never sent for a write
  // that then rolled back.
  let completed = false
  const rank = sqlite.transaction(() => {
    const { next } = sqlite
      .prepare('SELECT COALESCE(MAX(rank), 0) + 1 AS next FROM game_round_answers WHERE instance_id = ?')
      .get(instanceId) as { next: number }

    sqlite
      .prepare(
        `INSERT INTO game_round_answers
           (instance_id, rank, on_board, footballer_id, name, name_norm, surname_norm,
            nationality, photo_url, value, unit, display, aliases, clue_json,
            found_at_ms, found_by_participant_id, discovered)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        instanceId, next, answer.footballer_id, answer.name, normalized,
        surnameFor(answer.footballer_id, normalized, surnames),
        answer.nationality, answer.photo_url, answer.value, answer.unit ?? null,
        answer.display ?? null, answer.aliases?.length ? JSON.stringify(answer.aliases) : null,
        clueFor(answer, normalized),
        tMs, guesser?.participant_id ?? null, discovered ? 1 : 0,
      )

    sqlite
      .prepare("UPDATE game_guesses SET verdict = 'hit', matched_rank = ? WHERE instance_id = ? AND raw_norm = ?")
      .run(next, instanceId, rawNorm)

    // The whole revealed set at its ranks, in the order it was found, because
    // that is the order an unordered board shows. No hints travel with it:
    // nothing was renumbered, so every clue is still about the same player.
    const revealed = sqlite
      .prepare(
        `SELECT rank, name, value, unit, display, nationality, photo_url, footballer_id,
                found_by_participant_id
         FROM game_round_answers
         WHERE instance_id = ? AND on_board = 1 AND found_at_ms IS NOT NULL
         ORDER BY found_at_ms, rank`,
      )
      .all(instanceId) as {
        rank: number; name: string; value: number; unit: string | null; display: string | null
        nationality: string | null; photo_url: string | null; footballer_id: number | null
        found_by_participant_id: number | null
      }[]

    appendEvent(instanceId, tMs, 'board_reshuffle', guesser?.participant_id ?? null, {
      name: answer.name,
      rank: next,
      revealed: revealed.map((r) => ({
        rank: r.rank, name: r.name, value: r.value, unit: r.unit, display: r.display,
        nationality: r.nationality, photoUrl: r.photo_url, footballerId: r.footballer_id,
        byParticipantId: r.found_by_participant_id,
      })),
      vindicated: vindicated.map((v) => v.raw),
      matchedRank: next,
      discovered,
    })

    if (revealed.length >= inst.target) {
      sqlite.prepare("UPDATE game_round_instances SET status = 'complete', ended_at_ms = ? WHERE id = ?").run(tMs, instanceId)
      appendEvent(instanceId, tMs, 'round_end', null, { reason: 'complete', found: inst.target, target: inst.target })
      completed = true
    }

    bumpVersion(inst.room_id)
    return next
  })()

  // Outside the transaction, like every other announcement: a ping sent for a
  // write that then rolled back is a story about a board nobody can see.
  if (discovered) {
    playerDiscovered?.(inst.room_id, answer.name, rank, false, guesser?.participant_id ?? null)
  }

  // And the round ending, which happened with nobody's request in flight to
  // say so. See onRoundCompleted.
  if (completed) roundCompleted?.(inst.room_id, guesser?.participant_id ?? null)

  return {
    belongs: true,
    inRound: true,
    placed: { rank, name: answer.name, value: answer.value, unit: answer.unit ?? null },
  }
}

/**
 * A player the round had never heard of turns out to be a NEAR MISS.
 *
 * The board does not move for him — he is below it, and that is the whole
 * finding — but "below it" and "not an answer at all" are different verdicts
 * and the game was giving the wrong one. Samuel Iling-Junior is the case:
 * 66 Serie A appearances, thirteenth on "Serie A players, surnames starting
 * I", and the chip came back red because his row was created by that very
 * guess, two minutes after the board froze. Red says nobody of that name
 * plays football. Orange says you were close, and he was.
 *
 * Only the tail is rewritten, never the board. Everything at a rank above him
 * keeps the rank it had, so the ten slots cannot move for a player who did not
 * make them — which is the one thing the belongs-branch is allowed to do and
 * this is not.
 */
function placeInTail(
  inst: InstanceRow,
  answer: TenableAnswer,
  rank: number,
  rawNorm: string,
  /// Nobody had ever recorded this man until the guess that brought him here.
  /// True of a near miss as often as of a hit, and the review says so either
  /// way — he is still a name the room gave the database. See migration 0136.
  discovered = false,
): NearMiss | null {
  // An unordered board has no tail to be in: every frozen answer is on it, so
  // a player who is not on it is not in the round either.
  if (!inst.ordered || inst.status !== 'live' || rank <= ROUND_SIZE) return null
  // Already frozen in, so the guess that brought us here was not a miss for
  // want of this row and nothing needs correcting.
  const already = sqlite
    .prepare('SELECT 1 FROM game_round_answers WHERE instance_id = ? AND footballer_id = ? LIMIT 1')
    .get(inst.id, answer.footballer_id)
  if (already) return null

  // Everybody who said the name, not only the last of them — the same rule
  // the board correction uses, and for the same reason: they were all right
  // about him being an answer, and the feed has been calling them wrong.
  const raws = vindicatedRaws(inst.id, rawNorm, answer.name, recordedSurname(answer.footballer_id))
  const params = JSON.parse(inst.params_json) as Record<string, string>
  const normalized = norm(answer.name)
  const surnames = surnamesForFootballers(
    answer.footballer_id != null ? [answer.footballer_id] : [],
  )
  const clueFor = clueWriter(
    inst.type, params, answer.footballer_id != null ? [answer.footballer_id] : [],
  )
  const tMs = Date.now() - (inst.started_at_ms ?? Date.now())

  // Who is about to move, read before they do. Everything from this rank down
  // goes one lower, so the pairs are the whole shift.
  const reranked: [number, number][] = (
    sqlite
      .prepare('SELECT rank FROM game_round_answers WHERE instance_id = ? AND rank >= ? ORDER BY rank')
      .all(inst.id, rank) as { rank: number }[]
  ).map((r) => [r.rank, r.rank + 1])

  sqlite.transaction(() => {
    // Down through the negatives and back, because (instance_id, rank) is
    // unique and a straight +1 over a run of rows collides with itself
    // halfway.
    sqlite
      .prepare('UPDATE game_round_answers SET rank = -(rank + 1) WHERE instance_id = ? AND rank >= ?')
      .run(inst.id, rank)
    sqlite
      .prepare('UPDATE game_round_answers SET rank = -rank WHERE instance_id = ? AND rank < 0')
      .run(inst.id)

    // And every guess that pointed at one of those ranks follows it.
    //
    // A guess records WHICH ANSWER it was by the slot that answer was in —
    // "near, 12th" — so inserting a man at 12 left every one of those numbers
    // describing his neighbour. The review screen reads them back to say who
    // nearly had what, and credited near misses to the wrong names: a board
    // with six late arrivals on it had its tail off by six.
    //
    // The board rewrite next door has done this since it was written; this
    // path shifts ranks the same way and was simply missed. No negatives
    // needed here — nothing is unique about matched_rank — but it must run
    // BEFORE the vindicated guesses below are pointed at the new row, or they
    // would be shifted off it again.
    sqlite
      .prepare(
        'UPDATE game_guesses SET matched_rank = matched_rank + 1 WHERE instance_id = ? AND matched_rank >= ?',
      )
      .run(inst.id, rank)

    sqlite
      .prepare(
        `INSERT INTO game_round_answers
           (instance_id, rank, on_board, footballer_id, name, name_norm, surname_norm,
            nationality, photo_url, value, unit, display, aliases, clue_json, discovered)
         VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        inst.id, rank, answer.footballer_id, answer.name, normalized,
        surnameFor(answer.footballer_id, normalized, surnames),
        answer.nationality, answer.photo_url, answer.value, answer.unit ?? null,
        answer.display ?? null,
        answer.aliases?.length ? JSON.stringify(answer.aliases) : null,
        clueFor(answer, normalized),
        discovered ? 1 : 0,
      )

    // Only the misses. A guess already sitting at some other verdict was
    // decided on grounds this knows nothing about.
    const fix = sqlite.prepare(
      "UPDATE game_guesses SET verdict = 'near', matched_rank = ? WHERE instance_id = ? AND raw = ? AND verdict = 'miss'",
    )
    for (const g of raws) fix.run(rank, inst.id, g.raw)

    appendEvent(inst.id, tMs, 'near_miss', null, {
      name: answer.name,
      rank,
      value: answer.value,
      unit: answer.unit ?? null,
      display: answer.display ?? null,
      footballerId: answer.footballer_id,
      // The raws rather than a re-match, so the fold has one place that
      // decides which chips turn orange and the recording cannot disagree
      // with the live board about it.
      neared: raws.map((g) => g.raw),
      // The same move, for the recording. A guess chip reads its rank back as
      // "12th (4 goals)" and opens the card of whoever is in that slot, so the
      // fold has to follow the players too. Same shape the board rewrite
      // sends, and read by the same code.
      reranked,
      // A name nobody had ever recorded is the best thing that happens in a
      // round whether or not it made the ten. He was thirteenth and he exists
      // because somebody in this room said so, and that is the whole finding
      // — so the banner fires here too, off the same flag the board branch
      // uses. The ping does not: see onPlayerDiscovered.
      discovered,
    })

    bumpVersion(inst.room_id)
  })()

  console.log(`[reviews] near miss on instance ${inst.id}: ${answer.name} is ${rank}`)
  roomChanged?.(inst.room_id, 'near_miss')
  return { rank, name: answer.name, value: answer.value, unit: answer.unit ?? null }
}

// A player the database had never heard of turns out to belong on the board.
//
// The frozen snapshot exists so answers cannot move under people mid-round,
// and that still holds for everything the round knew at kickoff. This is the
// one case it was never protecting against: the board was wrong, somebody
// said so out loud, and the database has now caught up. Leaving it wrong to
// protect a snapshot of a wrong board helps nobody.
//
// It is ONE event carrying the whole revealed set at its new ranks, so the
// fold stays a fold and the recording reproduces exactly what players saw.
// Exported for the test that pins the distinction above. Nothing else should
// call it: the two callers below are the only places it makes sense from.
export function reshuffleForPlayer(
  instanceId: number,
  footballerId: number,
  rawNorm: string,
  /**
   * Whether this lookup is what put the player in the database, rather than
   * finding somebody who was already in it.
   *
   * Only the caller that ran the scrape knows, and it travels on the event so
   * the recording shows the moment too. A board corrected from data the game
   * already held is housekeeping; a board corrected because somebody named a
   * player nobody had ever recorded is the best thing that happens in a
   * round, and the two used to look identical.
   */
  discovered = false,
): ReshuffleOutcome {
  const inst = sqlite
    .prepare('SELECT * FROM game_round_instances WHERE id = ?')
    .get(instanceId) as InstanceRow | undefined
  if (!inst) return NOT_THIS_ROUND

  const params = JSON.parse(inst.params_json) as Record<string, string>
  const fresh = derivedAnswers(inst)

  const newIndex = fresh.findIndex((a) => a.footballer_id === footballerId)
  // The same rule the freeze uses: on an ordered round the board is the top
  // ten, and on an unordered one — "name any ten of this squad" — every
  // derived answer is on it.
  const belongs = inst.ordered ? newIndex >= 0 && newIndex < ROUND_SIZE : newIndex >= 0
  // They qualify for the round but not the board. Nothing on the board moves
  // for them — the near-miss feedback is the whole of what they get — but
  // they are still an answer to the question that was asked, so say so and
  // let the caller keep the scrape.
  if (!belongs) {
    if (newIndex < 0) return NOT_THIS_ROUND
    const neared = placeInTail(inst, fresh[newIndex], newIndex + 1, rawNorm, discovered)
    return { belongs: false, inRound: true, placed: null, neared }
  }

  // From here they ARE an answer to this round, so the scrape is worth
  // keeping whatever happens to the live board next.
  const ONLY_BELONGS: ReshuffleOutcome = { belongs: true, inRound: true, placed: null }
  // Rewriting a board is a different question from being on it, and a round
  // that has ended cannot be rewritten.
  if (inst.status !== 'live') return ONLY_BELONGS

  // An unordered board has no ranking to reshuffle, which used to mean a
  // correct answer arriving late could never get on one at all. But that cuts
  // the other way: with nothing ranked, nobody can be pushed off, so the name
  // simply joins the pool and takes the next empty slot. This is the only
  // board a late answer is entirely safe on, and it was the only one refusing
  // them — Fernando Hierro, a defender with 127 goals that the position rule
  // had filed under midfielder, shouted at "Defenders with 50+ senior career
  // goals" and told he was wrong.
  if (!inst.ordered) return placeOnUnorderedBoard(inst, fresh[newIndex], rawNorm, discovered)

  // Read back outside the transaction, so a ping is never sent for a write
  // that then rolled back. See onRoundCompleted.
  let completed = false

  const current = sqlite
    .prepare('SELECT footballer_id, name, on_board, found_at_ms, found_by_participant_id FROM game_round_answers WHERE instance_id = ? AND found_at_ms IS NOT NULL')
    .all(instanceId) as {
      footballer_id: number | null
      name: string
      on_board: number
      found_at_ms: number
      found_by_participant_id: number | null
    }[]

  // Who the room is about to lose. Worked out BEFORE the rewrite, because
  // afterwards the old board is gone and nothing remembers it was ever on it.
  const staysOnBoard = new Set(
    fresh.slice(0, ROUND_SIZE).map((a) => a.footballer_id).filter((x): x is number => x != null),
  )
  const bumped = current
    .filter((c) => c.on_board === 1 && c.footballer_id != null && !staysOnBoard.has(c.footballer_id))
    .map((c) => c.name)

  // A clue is about a PLAYER, not about a row of the pyramid. Importing Pablo
  // Armero pushed everyone below him down a slot, and the clues already taken
  // stayed on the slots they were taken on — so the clue on 9 still described
  // the man who had just moved to 10, and taking the clue on 10 produced the
  // same man a second time. The hints travel with the players they were
  // about, and anybody pushed off the bottom takes their clue with them.
  const wasAt = new Map(
    (
      sqlite
        .prepare('SELECT rank, footballer_id FROM game_round_answers WHERE instance_id = ?')
        .all(instanceId) as { rank: number; footballer_id: number | null }[]
    ).map((r) => [r.rank, r.footballer_id] as const),
  )
  const nowAt = new Map(
    fresh
      .map((a, i) => [a.footballer_id, i + 1] as const)
      .filter((pair): pair is readonly [number, number] => pair[0] != null),
  )
  // Taken from the FOLD rather than from the raw hint events, because a clue
  // is no longer one event: its first fact arrives with it and the rest are
  // separate, and the initials are separate again. Rebuilding from the hint
  // events alone used to be enough and now quietly drops everything the host
  // gave away afterwards. The fold is the one place that already knows what
  // a clue currently says.
  const correctedHints = foldedHints(inst).flatMap((h) => {
    // Clues taken before this field existed say only which slot they were on,
    // and the board as it stands says who was in it.
    const who = h.footballerId ?? wasAt.get(h.rank) ?? null
    // An authored answer has no footballer to follow, so its clue stays put.
    const rank = who == null ? h.rank : nowAt.get(who)
    return rank != null && rank <= ROUND_SIZE
      ? [{ rank, clue: h.clue, footballerId: who, initials: h.initials, hidden: h.hidden }]
      : []
  })

  // A correction is allowed to push somebody off the bottom, even somebody
  // who has already been found. This used to leave the board alone rather
  // than take a find away, on the reasoning that losing an answer you earned
  // is worse than the board being one name short — which is a scoring
  // argument, and this is not a scoring game. It is four people filling in a
  // board together, so the board being RIGHT beats anybody's tenth place.
  //
  // Nothing is destroyed by it. The pushed-off player keeps their found_at_ms
  // on the rewritten row, their guess stays a hit in the feed and in the
  // recording, and the slot that opens up at the bottom is one more for the
  // room to fill.

  // Whoever said the name gets the credit for it. They did guess correctly;
  // the database was the one that was wrong.
  const guesser = sqlite
    .prepare('SELECT participant_id FROM game_guesses WHERE instance_id = ? AND raw_norm = ? ORDER BY id DESC LIMIT 1')
    .get(instanceId, rawNorm) as { participant_id: number } | undefined

  // Everyone who said the name, not only the last of them. They were all
  // right, and the guess feed has been calling them wrong ever since — in red,
  // next to the answer they supplied, on camera. The verdicts go back and get
  // corrected, and the raws travel on the event so the fold can correct the
  // feed it already drew without having to re-match anything.
  const vindicated = vindicatedRaws(
    instanceId, rawNorm, fresh[newIndex].name, recordedSurname(fresh[newIndex].footballer_id),
  )

  const foundBefore = new Map(current.map((c) => [c.footballer_id, c]))
  // Discoveries already on this board, read before the rewrite wipes them.
  // A reshuffle deletes every row and writes the pool back out, so anything
  // not carried across is lost — the same reason found_at_ms is carried.
  // Each reshuffle discovers at most one man, and the round may have several.
  const discoveredBefore = new Set(
    (
      sqlite
        .prepare('SELECT footballer_id FROM game_round_answers WHERE instance_id = ? AND discovered = 1')
        .all(instanceId) as { footballer_id: number | null }[]
    ).map((r) => r.footballer_id).filter((x): x is number => x != null),
  )
  const ids = fresh.slice(0, ROUND_SIZE).map((a) => a.footballer_id).filter((x): x is number => x != null)
  const clueFor = clueWriter(inst.type, params, ids)
  const surnames = surnamesForFootballers(
    fresh.map((a) => a.footballer_id).filter((x): x is number => x != null),
  )
  const tMs = Date.now() - (inst.started_at_ms ?? Date.now())

  sqlite.transaction(() => {
    sqlite.prepare('DELETE FROM game_round_answers WHERE instance_id = ?').run(instanceId)
    const insert = sqlite.prepare(
      `INSERT INTO game_round_answers
         (instance_id, rank, on_board, footballer_id, name, name_norm, surname_norm,
          nationality, photo_url, value, unit, display, aliases, clue_json,
          found_at_ms, found_by_participant_id, discovered)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )

    const revealed: Record<string, unknown>[] = []
    fresh.forEach((a, i) => {
      const rank = i + 1
      const normalized = norm(a.name)
      const prior = a.footballer_id != null ? foundBefore.get(a.footballer_id) : undefined
      const isTheNewOne = a.footballer_id === footballerId
      const foundAt = prior?.found_at_ms ?? (isTheNewOne ? tMs : null)
      const foundBy = prior?.found_by_participant_id ?? (isTheNewOne ? guesser?.participant_id ?? null : null)
      // The man this reshuffle brought in, when the lookup had to go and find
      // out who he was — and everyone the earlier reshuffles of this round
      // found the same way.
      const wasDiscovered =
        (isTheNewOne && discovered) ||
        (a.footballer_id != null && discoveredBefore.has(a.footballer_id))

      insert.run(
        instanceId, rank, rank <= ROUND_SIZE ? 1 : 0, a.footballer_id, a.name, normalized,
        surnameFor(a.footballer_id, normalized, surnames),
        a.nationality, a.photo_url, a.value, a.unit ?? null,
        a.display ?? null, a.aliases?.length ? JSON.stringify(a.aliases) : null,
        clueFor(a, normalized),
        foundAt, foundBy, wasDiscovered ? 1 : 0,
      )

      if (rank <= ROUND_SIZE && foundAt != null) {
        revealed.push({
          rank, name: a.name, value: a.value, unit: a.unit ?? null, display: a.display ?? null,
          nationality: a.nationality, photoUrl: a.photo_url,
          footballerId: a.footballer_id, byParticipantId: foundBy,
        })
      }
    })

    // Every guess already made points at a rank, and the ranks have just
    // moved. A guess records WHICH ANSWER it was — "near, 12th", "hit, 5th" —
    // by the slot that answer was in, so importing one player pushed everyone
    // below him down and left every one of those numbers describing somebody
    // else. The history screen reads them back to say who nearly had what,
    // and credited the near misses to the wrong names.
    //
    // The same correction the clues get, and for the same reason: a guess is
    // about a PLAYER, not about a row of the pyramid, so it follows him.
    // Anybody pushed out of the pool altogether loses the rank rather than
    // keeping one that now belongs to a stranger.
    const reranked: [number, number | null][] = []
    for (const [was, who] of wasAt) {
      const now = who == null ? null : nowAt.get(who) ?? null
      if (now !== was) reranked.push([was, now])
    }
    // By id, in one pass over the rows as they stand. Updating rank by rank
    // would re-read rows an earlier statement had just moved — 11 becomes 12,
    // and the statement for 12 then picks it up again.
    if (reranked.length) {
      const moved = new Map(reranked)
      const setRank = sqlite.prepare('UPDATE game_guesses SET matched_rank = ? WHERE id = ?')
      for (const g of sqlite
        .prepare('SELECT id, matched_rank FROM game_guesses WHERE instance_id = ? AND matched_rank IS NOT NULL')
        .all(instanceId) as { id: number; matched_rank: number }[]) {
        if (moved.has(g.matched_rank)) setRank.run(moved.get(g.matched_rank) ?? null, g.id)
      }
    }

    sqlite
      .prepare(
        "UPDATE game_guesses SET verdict = 'hit', matched_rank = ? WHERE instance_id = ? AND raw_norm = ?",
      )
      .run(newIndex + 1, instanceId, rawNorm)

    appendEvent(instanceId, tMs, 'board_reshuffle', guesser?.participant_id ?? null, {
      name: fresh[newIndex].name,
      rank: newIndex + 1,
      revealed,
      vindicated: vindicated.map((v) => v.raw),
      matchedRank: newIndex + 1,
      hints: correctedHints,
      // The same move, for the feed. A guess chip reads its rank back as
      // "12th (4 goals)" and opens the card of whoever is in that slot, so
      // the fold has to follow the players too or the recording disagrees
      // with the screen the room was looking at.
      reranked,
      discovered,
    })

    const remaining = sqlite
      .prepare('SELECT COUNT(*) AS n FROM game_round_answers WHERE instance_id = ? AND on_board = 1 AND found_at_ms IS NULL')
      .get(instanceId) as { n: number }
    if (remaining.n === 0) {
      sqlite.prepare("UPDATE game_round_instances SET status = 'complete', ended_at_ms = ? WHERE id = ?").run(tMs, instanceId)
      appendEvent(instanceId, tMs, 'round_end', null, { reason: 'complete', found: inst.target, target: inst.target })
      completed = true
    }

    bumpVersion(inst.room_id)
  })()

  console.log(`[reviews] reshuffled instance ${instanceId}: ${fresh[newIndex].name} is ${newIndex + 1}`)
  roomChanged?.(inst.room_id, 'board_reshuffle')

  const landed = fresh[newIndex]

  // A name the room earned has just left the board, and from across the
  // room that looks like the app losing it rather than the board being
  // corrected. Said out loud, on every phone but the one that caused it.
  //
  // Through a hook for the same reason roomChanged is: this can happen with
  // no request to answer — the background lookup rewrites a live board on
  // its own — so the service has to be able to say so without importing the
  // transport or the push stack into itself.
  if (bumped.length) {
    playerBumped?.(inst.room_id, bumped, landed.name, guesser?.participant_id ?? null)
  }

  // And the other way round: a name the game did not have is now on the board.
  if (discovered) {
    playerDiscovered?.(inst.room_id, landed.name, newIndex + 1, true, guesser?.participant_id ?? null)
  }

  // And the round ending, which happened with nobody's request in flight to
  // say so. See onRoundCompleted.
  if (completed) roundCompleted?.(inst.room_id, guesser?.participant_id ?? null)

  return {
    belongs: true,
    inRound: true,
    placed: { rank: newIndex + 1, name: landed.name, value: landed.value, unit: landed.unit ?? null },
    bumped,
  }
}

// Set by the router at boot, so this service can tell the room something
// changed without importing the transport.
let roomChanged: ((roomId: number, kind: string) => void) | null = null
export function onRoomChanged(fn: (roomId: number, kind: string) => void): void {
  roomChanged = fn
}

// The sibling of roomChanged, for the one thing worth a lock screen rather
// than a redraw. Separate rather than another `kind` on that one, because
// that hook carries no detail and this needs the names.
let playerBumped:
  | ((roomId: number, bumped: string[], arrival: string, byParticipantId: number | null) => void)
  | null = null
export function onPlayerBumped(
  fn: (roomId: number, bumped: string[], arrival: string, byParticipantId: number | null) => void,
): void {
  playerBumped = fn
}

/**
 * Somebody named a player the database had never heard of, and he went on the
 * board.
 *
 * The rarest thing that happens in a round, and the one phone in the room that
 * does not need telling is the one that caused it — so this travels the same
 * road as playerBumped, for the same reason: the background lookup rewrites a
 * live board with no request in flight, and the service must be able to say so
 * without importing the push stack.
 *
 * ONLY from the two board paths. A discovery that lands in the tail still
 * lights the gold banner — he exists, and that is the finding — but it does
 * not light up four lock screens. A near miss is a fact about a name; a name
 * on the board is a fact about the game anyone watching came for, and only
 * that one is worth interrupting someone for.
 */
let playerDiscovered:
  | ((
      roomId: number,
      name: string,
      rank: number,
      /// Whether that rank is a placing or a row id. An unordered pool numbers
      /// its answers to store them, so only a ranked board can say "third".
      ordered: boolean,
      byParticipantId: number | null,
    ) => void)
  | null = null
export function onPlayerDiscovered(
  fn: (
    roomId: number,
    name: string,
    rank: number,
    ordered: boolean,
    byParticipantId: number | null,
  ) => void,
): void {
  playerDiscovered = fn
}

/**
 * The last slot was filled by a late arrival, so the round is over.
 *
 * The guess route announces its own completions, and does not need this: it
 * knows the board filled because the guess that filled it said so. But a name
 * the database had never heard of is queued for a Wikipedia lookup and comes
 * back SECONDS LATER, after the request has already answered — and when that
 * arrival is the tenth answer, the round ended with nobody's request in flight
 * to say so. Everyone watching saw the board fill; every phone that was face
 * down heard nothing, which is exactly the case the ping exists for.
 *
 * Only from here, never from submitGuess, or a round would be announced twice.
 */
let roundCompleted: ((roomId: number, byParticipantId: number | null) => void) | null = null
export function onRoundCompleted(
  fn: (roomId: number, byParticipantId: number | null) => void,
): void {
  roundCompleted = fn
}

// ── Everybody's rooms ───────────────────────────────────────────────────────

export interface RoomSummary {
  code: string
  name: string | null
  participantId: number
  isHost: boolean
  /// Everybody else with a seat, for telling one game from another.
  players: string[]
  /// The question on the board, and whether it is being played.
  roundTitle: string | null
  live: boolean
  yourTurn: boolean
}

/** How many rooms a person is offered. They are newest first, and a list
 *  longer than this is one nobody is reading. */
const MY_ROOMS = 30

/**
 * Every game this person is still sitting in, most recently used first.
 *
 * By account, by phone, or by a seat they can already prove is theirs, since a
 * host has the first, a guest the second, and a guest who said no to
 * notifications only the third. Walking out of a game takes it off the list;
 * looking at a different one does not.
 */
export function roomsFor(who: {
  userId: number | null
  deviceId: number | null
  participantIds: number[]
}): (RoomSummary & { roomId: number })[] {
  const rows = sqlite
    .prepare(
      `SELECT p.id AS pid, p.role, r.id AS room_id, r.code, r.name,
              i.title, i.status, i.turn_participant_id AS turn
       FROM game_participants p
       JOIN game_rooms r ON r.id = p.room_id
       LEFT JOIN game_round_instances i ON i.id = (
         SELECT id FROM game_round_instances
         WHERE room_id = r.id AND status IN ('live', 'complete', 'pending')
         ORDER BY CASE status WHEN 'live' THEN 0 WHEN 'complete' THEN 1 ELSE 2 END, seq DESC LIMIT 1)
       WHERE p.left_at IS NULL AND p.removed = 0 AND r.status != 'ended'
         AND (p.user_id = ? OR (p.device_id = ? AND p.user_id IS NULL)
              OR p.id IN (SELECT value FROM json_each(?)))
       ORDER BY COALESCE(p.last_seen_at, p.joined_at) DESC, p.id DESC LIMIT ?`,
    )
    .all(who.userId, who.deviceId, JSON.stringify(who.participantIds), MY_ROOMS) as {
      pid: number; role: string; room_id: number; code: string; name: string | null
      title: string | null; status: string | null; turn: number | null
    }[]
  return rows.map((r) => ({
    roomId: r.room_id,
    code: r.code,
    name: r.name,
    participantId: r.pid,
    isHost: r.role === 'host',
    players: participantsOf(r.room_id)
      .filter((p) => p.id !== r.pid && p.left_at == null && !p.removed)
      .map((p) => p.display_name),
    roundTitle: r.title,
    live: r.status === 'live',
    yourTurn: r.status === 'live' && r.turn === r.pid,
  }))
}

// ── Turns and lives ─────────────────────────────────────────────────────────

let turnChanged: ((roomId: number, participantId: number) => void) | null = null
/** It is somebody's turn, and not because of anything they just did. */
export function onTurnChanged(fn: (roomId: number, participantId: number) => void): void {
  turnChanged = fn
}

/**
 * Lives remaining: one player's when given one, otherwise the room's.
 *
 * Counted from the guesses each time rather than kept as a number. A name
 * still being looked up has not been wrong yet, one we cannot confirm never
 * will be, and one the host counts after all stops being wrong, so each of
 * those gives the life back just by not being counted.
 *
 * A near miss costs a life. It is close, and it is not on the board.
 *
 * In a shared pool the same wrong name costs once however many people shout
 * it, since everybody guesses at the same moment. A player taking turns pays
 * every time, or repeating a name already known to be wrong would be a free go.
 */
function livesLeft(room: RoomRow, instanceId: number, participantId?: number): number {
  if (room.lives == null) return Number.POSITIVE_INFINITY
  const wrong = (sqlite
    .prepare(
      `SELECT g.raw_norm AS name FROM game_guesses g
       WHERE g.instance_id = ? AND g.verdict IN ('miss', 'near')
         AND (? IS NULL OR g.participant_id = ?)
         AND NOT EXISTS (
           SELECT 1 FROM game_guess_reviews r
           WHERE r.instance_id = g.instance_id AND r.raw_norm = g.raw_norm
             AND g.verdict = 'miss' AND r.reason = 'league_unknown')`,
    )
    .all(instanceId, participantId ?? null, participantId ?? null) as { name: string }[])
    .map((g) => g.name)
    .filter((name) => !inFlight.has(name))
  const spent = participantId == null ? new Set(wrong).size : wrong.length
  return Math.max(0, room.lives - spent)
}

function roomOf(inst: InstanceRow): RoomRow {
  return sqlite.prepare('SELECT * FROM game_rooms WHERE id = ?').get(inst.room_id) as RoomRow
}

function instanceById(instanceId: number): InstanceRow | undefined {
  return sqlite
    .prepare('SELECT * FROM game_round_instances WHERE id = ?')
    .get(instanceId) as InstanceRow | undefined
}

/** Everybody who can still take a turn, in seat order. Somebody whose phone is
 *  in their pocket is included: their turn is what the notification is for. */
function playersInTurn(room: RoomRow, instanceId: number): ParticipantRow[] {
  return participantsOf(room.id).filter(
    (p) => p.left_at == null && livesLeft(room, instanceId, p.id) > 0,
  )
}

function giveTurn(inst: InstanceRow, to: ParticipantRow | undefined, causedBy: number | null): void {
  sqlite
    .prepare('UPDATE game_round_instances SET turn_participant_id = ? WHERE id = ?')
    .run(to?.id ?? null, inst.id)
  bumpVersion(inst.room_id)
  // Not to the person who moved it there. They are holding the phone.
  if (to && to.id !== causedBy && to.id !== inst.turn_participant_id) turnChanged?.(inst.room_id, to.id)
}

/** The first turn of a round. It moves round the seats, so the host does not
 *  open every board. */
function openTurns(inst: InstanceRow): void {
  const room = roomOf(inst)
  if (room.mode !== 'turns') return
  const players = playersInTurn(room, inst.id)
  const { n } = sqlite
    .prepare(
      `SELECT COUNT(*) AS n FROM game_round_instances
       WHERE room_id = ? AND started_at_ms IS NOT NULL AND id != ?`,
    )
    .get(room.id, inst.id) as { n: number }
  const host = players.find((p) => p.role === 'host')
  giveTurn(inst, players[n % Math.max(1, players.length)], host?.id ?? null)
}

/** On to the next player after this one, by seat, round to the front again. */
function passTurn(instanceId: number, causedBy: number | null): void {
  const inst = instanceById(instanceId)
  if (!inst || inst.status !== 'live') return
  const room = roomOf(inst)
  if (room.mode !== 'turns') return
  const players = playersInTurn(room, instanceId)
  // Looked up whether or not they are still in it: a player who has just left
  // still has a seat, and the turn goes to whoever sits after it.
  const slot = participantsOf(room.id).find((p) => p.id === inst.turn_participant_id)?.slot ?? -1
  giveTurn(inst, players.find((p) => p.slot > slot) ?? players[0], causedBy)
}

/** Put the round right after anything that can spend a life or empty a seat:
 *  end it if nobody can guess, or move the turn off somebody who cannot. */
function settleRound(instanceId: number): void {
  const inst = instanceById(instanceId)
  if (!inst || inst.status !== 'live') return
  const room = roomOf(inst)
  if (room.mode === 'turns') {
    const players = playersInTurn(room, instanceId)
    // Nobody left to play is only out of lives if there is somebody here.
    if (players.length === 0) {
      if (participantsOf(room.id).some((p) => p.left_at == null)) endUnfinished(inst, null, 'out_of_lives')
      return
    }
    if (!players.some((p) => p.id === inst.turn_participant_id)) passTurn(instanceId, null)
  } else if (livesLeft(room, instanceId) === 0) {
    endUnfinished(inst, null, 'out_of_lives')
  }
}

function settleLiveRound(roomId: number): void {
  const live = sqlite
    .prepare("SELECT id FROM game_round_instances WHERE room_id = ? AND status = 'live'")
    .get(roomId) as { id: number } | undefined
  if (live) settleRound(live.id)
}

function refuseOutOfTurn(room: RoomRow, inst: InstanceRow, participant: ParticipantRow): void {
  if (room.mode !== 'turns' || inst.turn_participant_id === participant.id) return
  if (livesLeft(room, inst.id, participant.id) === 0) {
    throw new RoomError('You\u2019re out of lives for this round', 409)
  }
  const whose = participantsOf(room.id).find((p) => p.id === inst.turn_participant_id)
  // Nobody's, when everyone had left and somebody has come back. Theirs, then.
  if (whose) throw new RoomError(`It\u2019s ${whose.display_name}\u2019s turn`, 409)
}

/** The host moves the game past somebody who is not answering. Free: a flat
 *  battery is not a wrong answer. */
export function skipTurn(instanceId: number, participant: ParticipantRow): { stateVersion: number } {
  const inst = instanceById(instanceId)
  if (!inst) throw new RoomError('Unknown round instance', 404)
  if (inst.room_id !== participant.room_id) throw new RoomError('Wrong room', 403)
  if (participant.role !== 'host') throw new RoomError('Only the host can skip a turn', 403)
  if (inst.status !== 'live') throw new RoomError(`That round is ${inst.status}`, 409)
  if (roomOf(inst).mode !== 'turns') throw new RoomError('This game isn\u2019t taking turns', 409)
  passTurn(instanceId, participant.id)
  return { stateVersion: roomOf(inst).state_version }
}

// ── Giving up ───────────────────────────────────────────────────────────────

export interface GiveUpResult {
  revealed: { rank: number; name: string; value: number; unit: string | null }[]
  stateVersion: number
}

// Show everyone what they missed and end the round.
//
// This is ONE event carrying every remaining answer, not one reveal event
// each. That is deliberate: giving up is a single moment, and the recording
// should show the board filling in at a stroke rather than ten answers
// arriving in a row as though someone had guessed them very quickly.
//
// The answers are marked `missed` so every client can draw them differently.
// Scoring reads found_at_ms, which stays null here, so giving up cannot be
// mistaken for finding them.
export interface AllowResult {
  rank: number
  name: string
  stateVersion: number
  complete: boolean
}

/**
 * The host's final say: count an answer the list did not have.
 *
 * Some rounds are judgement, not fact. "Excuses for being late to work" has no
 * authority to appeal to — the list is a dozen good ones, not every one that
 * exists — and the first time somebody says "my phone updated overnight" the
 * game either has a way to agree with them or it spends the next minute
 * arguing with a database. On camera, that minute is the whole episode.
 *
 * So this adds the answer in the player's own words and gives it the next free
 * slot. Unordered rounds only: a ranked board's slots mean something, and there
 * is no honest rank to give "the tenth longest river" that isn't one.
 *
 * And authored rounds only. A football round has an authority — a miss on one
 * queues the name for a Wikipedia lookup and puts them on the board if they
 * belong, which is the right way to settle "you've missed one" and the way
 * the ranked rounds have always settled it. Offering a vote as well would let
 * the host wave through a wrong answer on a question that has a right one,
 * and it was only ever on these rounds because they happened to be unordered.
 *
 * It is a reveal like any other, so the fold and the recording need to know
 * nothing new — but it carries `allowed`, because a board that was judged and a
 * board that was answered are different things, and the difference should
 * survive to whoever watches it back.
 */
export function allowGuess(
  instanceId: number,
  participant: ParticipantRow,
  raw: string,
): AllowResult {
  const inst = sqlite
    .prepare('SELECT * FROM game_round_instances WHERE id = ?')
    .get(instanceId) as InstanceRow | undefined
  if (!inst) throw new RoomError('Unknown round instance', 404)
  if (inst.room_id !== participant.room_id) throw new RoomError('Wrong room', 403)
  if (participant.role !== 'host') throw new RoomError('Only the host can count an answer', 403)
  if (inst.status !== 'live') throw new RoomError(`That round is ${inst.status}`, 409)
  if (inst.ordered) {
    throw new RoomError('A ranked round has no spare slot to put it in', 409)
  }
  if (categoryOf(inst.type) === 'football') {
    throw new RoomError('A football round is settled by the database, not a vote', 409)
  }

  const name = raw.trim()
  if (!name) throw new RoomError('Nothing to count', 400)

  const onBoard = (sqlite
    .prepare('SELECT COUNT(*) AS n FROM game_round_answers WHERE instance_id = ? AND found_at_ms IS NOT NULL')
    .get(instanceId) as { n: number }).n
  if (onBoard >= inst.target) throw new RoomError('The board is already full', 409)

  const normalized = norm(name)
  const already = sqlite
    .prepare('SELECT found_at_ms FROM game_round_answers WHERE instance_id = ? AND name_norm = ?')
    .get(instanceId, normalized) as { found_at_ms: number | null } | undefined
  if (already?.found_at_ms != null) throw new RoomError('That one is already up there', 409)

  // Whoever said it gets the credit, the same as any other answer. They were
  // right; the list was short.
  const guesser = sqlite
    .prepare('SELECT participant_id FROM game_guesses WHERE instance_id = ? AND raw_norm = ? ORDER BY id DESC LIMIT 1')
    .get(instanceId, normalized) as { participant_id: number } | undefined

  // And everyone who said it stops being wrong. The host has just ruled that
  // the answer counts; a feed still showing it in red is the game arguing with
  // its own host.
  // No footballer behind this one — the host authored it — so the name they
  // typed is all there is to match against, which is enough to catch the
  // surname-only version of it.
  const vindicated = vindicatedRaws(instanceId, normalized, name, null)

  const tMs = Date.now() - (inst.started_at_ms ?? Date.now())
  const byParticipantId = guesser?.participant_id ?? participant.id

  const { rank, stateVersion, complete } = sqlite.transaction(() => {
    const { next } = sqlite
      .prepare('SELECT COALESCE(MAX(rank), 0) + 1 AS next FROM game_round_answers WHERE instance_id = ?')
      .get(instanceId) as { next: number }

    sqlite
      .prepare(
        `INSERT INTO game_round_answers
           (instance_id, rank, on_board, footballer_id, name, name_norm, surname_norm,
            nationality, photo_url, value, unit, display, aliases, clue_json,
            found_at_ms, found_by_participant_id)
         VALUES (?, ?, 1, NULL, ?, ?, ?, NULL, NULL, 0, NULL, NULL, NULL, NULL, ?, ?)`,
      )
      .run(instanceId, next, name, normalized, surnameOf(normalized), tMs, byParticipantId)

    sqlite
      .prepare(
        "UPDATE game_guesses SET verdict = 'hit', matched_rank = ? WHERE instance_id = ? AND raw_norm = ?",
      )
      .run(next, instanceId, normalized)

    appendEvent(instanceId, tMs, 'reveal', byParticipantId, {
      rank: next,
      name,
      value: 0,
      unit: null,
      display: null,
      nationality: null,
      photoUrl: null,
      footballerId: null,
      allowed: true,
      vindicated: vindicated.map((v) => v.raw),
      matchedRank: next,
    })

    const found = (sqlite
      .prepare('SELECT COUNT(*) AS n FROM game_round_answers WHERE instance_id = ? AND found_at_ms IS NOT NULL')
      .get(instanceId) as { n: number }).n
    const done = found >= inst.target
    if (done) {
      sqlite
        .prepare("UPDATE game_round_instances SET status = 'complete', ended_at_ms = ? WHERE id = ?")
        .run(tMs, instanceId)
      appendEvent(instanceId, tMs, 'round_end', null, { reason: 'complete', found, target: inst.target })
    }
    return { rank: next, stateVersion: bumpVersion(inst.room_id), complete: done }
  })()

  return { rank, name, stateVersion, complete }
}

export function giveUp(instanceId: number, participant: ParticipantRow): GiveUpResult {
  const inst = sqlite
    .prepare('SELECT * FROM game_round_instances WHERE id = ?')
    .get(instanceId) as InstanceRow | undefined
  if (!inst) throw new RoomError('Unknown round instance', 404)
  if (inst.room_id !== participant.room_id) throw new RoomError('Wrong room', 403)
  if (participant.role !== 'host') throw new RoomError('Only the host can give up', 403)
  if (inst.status !== 'live') throw new RoomError(`That round is ${inst.status}`, 409)
  return endUnfinished(inst, participant.id, 'gave_up')
}

/// End a round with blanks still on the board, showing what they were.
/// Whether the host chose to or the lives ran out, the room sees the same
/// thing, so it is the same event.
function endUnfinished(
  inst: InstanceRow,
  actorId: number | null,
  reason: 'gave_up' | 'out_of_lives',
): GiveUpResult {
  const instanceId = inst.id
  // On an unordered round only enough to fill the board: a squad has
  // twenty-three players and the board has ten slots, so revealing every
  // unfound answer would hand back more rows than there is board.
  const alreadyFound = (sqlite
    .prepare('SELECT COUNT(*) AS n FROM game_round_answers WHERE instance_id = ? AND found_at_ms IS NOT NULL')
    .get(instanceId) as { n: number }).n
  const stillToFill = inst.ordered ? inst.target : Math.max(0, inst.target - alreadyFound)

  const missed = sqlite
    .prepare(
      `SELECT rank, name, value, unit, display, nationality, photo_url, footballer_id FROM game_round_answers
       WHERE instance_id = ? AND on_board = 1 AND found_at_ms IS NULL ORDER BY rank LIMIT ?`,
    )
    .all(instanceId, stillToFill) as {
      rank: number
      name: string
      value: number
      unit: string | null
      display: string | null
      nationality: string | null
      photo_url: string | null
      footballer_id: number | null
    }[]

  const stateVersion = sqlite.transaction(() => {
    const tMs = Date.now() - (inst.started_at_ms ?? Date.now())
    appendEvent(instanceId, tMs, 'give_up', actorId, {
      answers: missed.map((a) => ({
        rank: a.rank,
        name: a.name,
        value: a.value,
        unit: a.unit,
        display: a.display,
        nationality: a.nationality,
        photoUrl: a.photo_url,
        footballerId: a.footballer_id,
      })),
    })
    sqlite
      .prepare("UPDATE game_round_instances SET status = 'complete', ended_at_ms = ? WHERE id = ?")
      .run(tMs, instanceId)
    appendEvent(instanceId, tMs, 'round_end', null, {
      reason,
      found: inst.target - missed.length,
      target: inst.target,
    })
    return bumpVersion(inst.room_id)
  })()

  return {
    revealed: missed.map((a) => ({ rank: a.rank, name: a.name, value: a.value, unit: a.unit })),
    stateVersion,
  }
}

// ── Chat ────────────────────────────────────────────────────────────────────

export interface ChatMessage {
  id: number
  participantId: number | null
  displayName: string
  body: string
  createdAt: string
}

// The last of the room's chat. Capped because the whole log ships inside every
// /state response, and /state is fetched on every version bump — an uncapped
// history would make a long game's resync grow without bound.
const CHAT_WINDOW = 100

export function messagesOf(roomId: number): ChatMessage[] {
  const rows = sqlite
    .prepare(
      `SELECT id, participant_id, display_name, body, created_at FROM game_messages
       WHERE room_id = ? ORDER BY id DESC LIMIT ?`,
    )
    .all(roomId, CHAT_WINDOW) as {
      id: number
      participant_id: number | null
      display_name: string
      body: string
      created_at: string
    }[]
  return rows.reverse().map((r) => ({
    id: r.id,
    participantId: r.participant_id,
    displayName: r.display_name,
    body: r.body,
    createdAt: r.created_at,
  }))
}

export interface PostMessageResult {
  message: ChatMessage
  stateVersion: number
  replayed: boolean
}

// Anyone in the room may chat — unlike guessing, which is the host's alone.
// The whole point is the player whose microphone or camera has failed, and a
// mute button that also gagged them would defeat it.
export function postMessage(
  room: RoomRow,
  participant: ParticipantRow,
  clientMessageId: string,
  body: string,
): PostMessageResult {
  const typed = body.trim()
  if (!typed) throw new RoomError('An empty message is not a message', 400)

  // Moderated before it is stored, so what is broadcast and what is kept are
  // the same text. The original is kept beside it — a filter whose decisions
  // cannot be inspected cannot be corrected.
  const { body: text, moderated } = moderateMessage(typed)

  const existing = sqlite
    .prepare('SELECT id, participant_id, display_name, body, created_at FROM game_messages WHERE room_id = ? AND client_message_id = ?')
    .get(room.id, clientMessageId) as {
      id: number
      participant_id: number | null
      display_name: string
      body: string
      created_at: string
    } | undefined
  if (existing) {
    return {
      message: {
        id: existing.id,
        participantId: existing.participant_id,
        displayName: existing.display_name,
        body: existing.body,
        createdAt: existing.created_at,
      },
      stateVersion: room.state_version,
      replayed: true,
    }
  }

  const { id, stateVersion } = sqlite.transaction(() => {
    const info = sqlite
      .prepare(
        `INSERT INTO game_messages (room_id, participant_id, display_name, client_message_id, body, moderated, original_body)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        room.id,
        participant.id,
        participant.display_name,
        clientMessageId,
        text,
        moderated ? 1 : 0,
        moderated ? typed : null,
      )
    return { id: Number(info.lastInsertRowid), stateVersion: bumpVersion(room.id) }
  })()

  const row = sqlite
    .prepare('SELECT created_at FROM game_messages WHERE id = ?')
    .get(id) as { created_at: string }

  return {
    message: {
      id,
      participantId: participant.id,
      displayName: participant.display_name,
      body: text,
      createdAt: row.created_at,
    },
    stateVersion,
    replayed: false,
  }
}

// ── State ───────────────────────────────────────────────────────────────────

export interface RoomState {
  code: string
  status: string
  stateVersion: number
  livekitRoom: string
  /// Whether this game is a video call. False means no LiveKit connection is
  /// ever made, so the clients have no broadcast channel and poll instead.
  video: boolean
  mode: GameMode
  /// Lives per round, or null for unlimited.
  lives: number | null
  /// Only players born in or after this year, or null for everybody.
  bornFrom: number | null
  hostUserId: number
  /// The round picked and waiting to be started, if any. Separate from
  /// `round`, which is what the board is showing.
  pendingInstanceId: number | null
  participants: {
    id: number
    displayName: string
    role: string
    slot: number
    /// They have not walked out. Says nothing about whether they are looking
    /// at the screen — see `active`.
    present: boolean
    /// Their app has asked for the state inside the last minute, so they are
    /// in the room in the sense that matters: able to hear you.
    active: boolean
    /// What this player has left, in a turns game with limited lives. Null
    /// everywhere else, where the number belongs to the room or to nobody.
    livesLeft: number | null
  }[]
  messages: ChatMessage[]
  round: {
    instanceId: number
    seq: number
    status: string
    startedAtMs: number | null
    board: BoardState
    blanks: number[]
    /// Whose turn it is, while the round is live.
    turnParticipantId: number | null
    /// What the room has left, in a collaborate game with limited lives.
    livesLeft: number | null
    /// The round ended because the lives ran out.
    outOfLives: boolean
  } | null
}

// The whole authoritative snapshot, rebuilt from SQLite on every call. This is
// the only recovery mechanism clients need: the server keeps no game state in
// memory, so a process that has just restarted answers this correctly.
export function roomState(room: RoomRow): RoomState {
  const inst = sqlite
    .prepare(
      // What the board shows, in order of claim:
      //
      //   live     — a round being played always wins. Picking the next one
      //              must never yank the board out from under it.
      //   complete — a round that has been PLAYED outranks one merely picked.
      //              This is the whole fix: a pending round used to take the
      //              board the instant a round ended, so Give up replaced the
      //              answers you had just asked to see with another round's
      //              blank pyramid. The answers now stay up until the host
      //              actually starts the next round.
      //   pending   — only when nothing has been played yet, which is the
      //              first round of a game, where a preview is what you want.
      `SELECT * FROM game_round_instances WHERE room_id = ?
       ORDER BY CASE status WHEN 'live' THEN 0 WHEN 'complete' THEN 1 ELSE 2 END, seq DESC LIMIT 1`,
    )
    .get(room.id) as InstanceRow | undefined

  let round: RoomState['round'] = null
  if (inst) {
    const events = sqlite
      .prepare('SELECT seq, t_ms, type, actor_participant_id, payload FROM game_events WHERE instance_id = ? ORDER BY t_ms, seq')
      .all(inst.id) as ReplayEvent[]
    const board = reduceEvents(events, Number.POSITIVE_INFINITY, {
      title: inst.title,
      target: inst.target,
      ordered: !!inst.ordered,
      category: categoryOf(inst.type),
      metric: inst.metric,
      impliedClues: JSON.parse(inst.implied_clues),
    })
    const found = new Set(board.revealed.map((r) => r.rank))
    round = {
      instanceId: inst.id,
      seq: inst.seq,
      status: inst.status,
      startedAtMs: inst.started_at_ms,
      board,
      // Which rows are still blank, so a client never has to infer it (and so
      // the unfound answers are never sent to anyone).
      //
      // On an unordered round a rank is not a slot — the found players fill
      // the board from the top in whatever order they are shown — so the
      // blanks are simply however much of the ten is left.
      blanks: inst.ordered
        ? Array.from({ length: inst.target }, (_, i) => i + 1).filter((r) => !found.has(r))
        : Array.from(
            { length: Math.max(0, inst.target - board.revealed.length) },
            (_, i) => board.revealed.length + i + 1,
          ),
      turnParticipantId: inst.status === 'live' ? inst.turn_participant_id : null,
      livesLeft:
        room.mode === 'collaborate' && room.lives != null && inst.started_at_ms != null
          ? livesLeft(room, inst.id)
          : null,
      outOfLives: events.some(
        (e) => e.type === 'round_end' && JSON.parse(String(e.payload)).reason === 'out_of_lives',
      ),
    }
  }

  // The round waiting to be started, which is NOT always the one on the board
  // any more: after a round finishes the board keeps showing its answers while
  // the host lines the next one up. Start needs to know which that is.
  const pending = sqlite
    .prepare("SELECT id FROM game_round_instances WHERE room_id = ? AND status = 'pending' ORDER BY seq DESC LIMIT 1")
    .get(room.id) as { id: number } | undefined

  return {
    code: room.code,
    status: room.status,
    pendingInstanceId: pending?.id ?? null,
    stateVersion: room.state_version,
    livekitRoom: room.livekit_room,
    video: room.video_enabled === 1,
    mode: room.mode,
    lives: room.lives,
    bornFrom: room.born_from,
    hostUserId: room.host_user_id,
    // Removed is not the same as left. Somebody who walked out is still part
    // of this game and is still listed, greyed — that is the whole point of
    // keeping the row. Somebody the host threw out is not in the room at all,
    // and a card that stays behind means removing a player does nothing you
    // can see, which is no use when what you are trying to clear is a stale
    // seat. The row itself stays either way: `removed` is what stops the seat
    // being handed straight back at the door. See 0093_participant_removed.
    participants: ((here) => participantsOf(room.id)
      .filter((p) => !p.removed)
      .map((p) => ({
        id: p.id,
        displayName: p.display_name,
        role: p.role,
        slot: p.slot,
        present: p.left_at == null,
        // Somebody who left on purpose is not here however recently they
        // polled, and the poll that set their timestamp was the one that
        // carried the leave.
        active: p.left_at == null && here.has(p.id),
        livesLeft:
          room.mode !== 'turns' || room.lives == null
            ? null
            : inst?.started_at_ms != null ? livesLeft(room, inst.id, p.id) : room.lives,
      })))(activeIds(room.id)),
    messages: messagesOf(room.id),
    round,
  }
}

// ── History ─────────────────────────────────────────────────────────────────

/// How much of an unordered pool a review will show.
///
/// An ordered round has ten answers and shows all ten. An unordered one —
/// "name any ten West Bromwich Albion centre-backs" — froze the WHOLE pool,
/// which is two hundred names on a nationality round. Nobody reviews two
/// hundred names. The ones that were found always survive this cap; it only
/// bounds the "who else counted" tail.
const HISTORY_POOL = 40

/// How far down a RANKED round's frozen list a review will show.
///
/// A ranked board draws ten and freezes two hundred, because the tail is what
/// lets the game answer "sixteenth, 54 goals" to a near miss without going
/// back to the database mid-round. Only the ten were ever shown, and the
/// other hundred and ninety sat in the table unread.
///
/// Fifty is where the tail stops being interesting. The next forty names are
/// the argument the room is having anyway — who was close, who they forgot,
/// who they were amazed to be told did not make it — and rank 180 of a club's
/// appearance list is a stranger. Showing them is free: the rows are already
/// frozen, so this is a WHERE clause rather than a question for the database.
const HISTORY_DEPTH = 50

export interface HistoryAnswer {
  rank: number
  name: string
  value: number
  unit: string | null
  display: string | null
  nationality: string | null
  photoUrl: string | null
  footballerId: number | null
  /// Whether this name was one of the ten the board was actually asking for.
  ///
  /// False is the ranked tail: frozen with the round, ranked below the board,
  /// and never answerable. Saying one of these in the game was a near miss,
  /// and a review that listed it beside the ten without saying so would be
  /// telling players they missed an answer that was never there.
  onBoard: boolean
  /// Who said it, by the name they were playing under. Null means nobody did
  /// — either it was never found, or it came up when the host gave in.
  foundBy: string | null
  /// Who said it and got a near miss for it. Only ever set on a tail row,
  /// because `near` is the verdict for naming somebody frozen below the
  /// board, and those ranks are the only ones a near guess can match.
  ///
  /// Kept apart from `foundBy` rather than folded into it, because the two
  /// are opposite results: one scored and one did not, and the review draws
  /// them in the two colours the room already saw live — green for the hit,
  /// orange for the near miss. Saying "Ibrahim Ba" in green beside a name
  /// that scored nothing would be telling him he got it.
  nearedBy: string | null
  /// Nobody had ever recorded this man until somebody in this round said his
  /// name, and the game went and looked him up.
  ///
  /// A fact about the ROUND rather than about the player: the next time he
  /// comes up he is in the database like everybody else. It is kept because
  /// it is the best thing that happens in a round and the live feed, which
  /// was the only place it was ever shown, is gone by the time anybody reads
  /// the round back. See migration 0136.
  discovered: boolean
}

export interface HistoryRound {
  instanceId: number
  seq: number
  title: string
  metric: string
  category: string
  ordered: boolean
  target: number
  /// How many of the ten were actually named, which is the score.
  found: number
  /// Whether the pool this round drew from is longer than what is listed.
  more: number
  /// A board whose ten slots are ten COUNTRIES, named by naming a player.
  ///
  /// Told to the apps because it changes what the list of answers is: a
  /// review of this round is a review of countries, so the two apps group it
  /// by whether the country was named and order it by the country's name,
  /// rather than by a rank the round never had.
  perNation: boolean
  answers: HistoryAnswer[]
}

/**
 * Every round this room has played, with its answers.
 *
 * Only rounds that actually STARTED. A round the host lined up and never ran
 * is marked abandoned alongside one that was cut off mid-play, and the two
 * are told apart by `started_at_ms` rather than by status — showing the
 * answers to a round nobody has seen would be giving away a board that is
 * still in the pool for next week.
 *
 * The live round is excluded for the obvious reason: this is a review, and a
 * review of a round you are still playing is a cheat sheet.
 */
export function roomHistory(roomId: number): HistoryRound[] {
  const instances = sqlite
    .prepare(
      `SELECT * FROM game_round_instances
        WHERE room_id = ? AND started_at_ms IS NOT NULL AND status != 'live'
        ORDER BY seq`,
    )
    .all(roomId) as InstanceRow[]

  const names = new Map(
    (sqlite
      .prepare('SELECT id, display_name FROM game_participants WHERE room_id = ?')
      .all(roomId) as { id: number; display_name: string }[]).map((p) => [p.id, p.display_name]),
  )

  return instances.map((inst) => {
    const total = (sqlite
      .prepare('SELECT COUNT(*) AS n FROM game_round_answers WHERE instance_id = ? AND on_board = 1')
      .get(inst.id) as { n: number }).n

    // Found first, then the rest in rank order, so a cap on a long pool can
    // never cut off a name somebody actually said. Re-sorted into rank order
    // afterwards by the slice itself being ordered on the second key.
    // How deep to read, which is a different question for each kind of round.
    // A ranked round shows its board and the next forty; an unordered one has
    // no tail to show — every name it froze is on the board — so it keeps the
    // cap that stops a two-hundred-name nationality pool from being the whole
    // screen.
    const depth = inst.ordered ? HISTORY_DEPTH : HISTORY_POOL

    // `on_board = 1 OR rank <= depth` rather than just the rank, so a found
    // answer can never be cut off by the cap. On an unordered round the first
    // half of that is every row and the second adds nothing, which is exactly
    // the behaviour this query had before the tail was let in.
    // Who said each of the names below the board. The answer rows know
    // nothing about this: a near miss leaves `found_at_ms` alone, as it must
    // — that column is what makes a second shout a duplicate and what the
    // score counts — so the credit has to come from the guesses themselves.
    //
    // Earliest wins, the same rule the board uses for a hit. Two people can
    // shout the same wrong name and the first one said it.
    const nears = new Map<number, number>()
    for (const g of sqlite
      .prepare(
        `SELECT matched_rank AS rank, participant_id
           FROM game_guesses
          WHERE instance_id = ? AND verdict = 'near' AND matched_rank IS NOT NULL
          ORDER BY t_ms, id`,
      )
      .all(inst.id) as { rank: number; participant_id: number | null }[]) {
      if (g.participant_id != null && !nears.has(g.rank)) nears.set(g.rank, g.participant_id)
    }

    // A board of ten countries is read back as ten countries. Its pool holds
    // every Parma player with a nationality on file, which is eleven Italians
    // — and a reveal that lists all eleven is answering a question the round
    // never asked. Collapsed below, so the cap has to come off here or the
    // forty rows it reads could be forty Italians and lose a country that
    // nobody named. See the filter.
    const perNation = uniqueNationality(inst.type)

    const pool = sqlite
      .prepare(
        `SELECT rank, on_board, name, value, unit, display, nationality, photo_url, footballer_id,
                found_at_ms, found_by_participant_id, discovered
           FROM game_round_answers
          WHERE instance_id = ? AND (on_board = 1 OR rank <= ?)
          ORDER BY CASE WHEN found_at_ms IS NULL THEN 1 ELSE 0 END, rank
          LIMIT ?`,
      )
      .all(inst.id, depth, perNation ? -1 : depth) as {
        rank: number
        on_board: number
        name: string
        value: number
        unit: string | null
        display: string | null
        nationality: string | null
        photo_url: string | null
        footballer_id: number | null
        found_at_ms: number | null
        found_by_participant_id: number | null
        discovered: number
      }[]

    // One name per country, and only for the countries still going begging.
    //
    // Every name found stays — somebody said it, and the screen says who. The
    // rest are the answer to "what could I have said?", which on this board
    // means a country rather than a man: Hernán Crespo is not a missed answer
    // when Argentina is already up there, and ten Italians are not ten missed
    // answers, they are one. The first by rank stands for the country, which
    // is the pool's own order — the most capped, the most goals, whichever
    // number the round was built on.
    //
    // The query above already puts the found rows first, so a country is
    // claimed before any row that would have to stand for it is reached.
    let thinned = pool
    if (perNation) {
      const taken = new Set<string>()
      thinned = []
      for (const r of pool) {
        if (r.found_at_ms == null && (!r.nationality || taken.has(r.nationality))) continue
        if (r.nationality) taken.add(r.nationality)
        thinned.push(r)
      }
    }
    const rows = perNation ? thinned.slice(0, depth) : pool

    return {
      instanceId: inst.id,
      seq: inst.seq,
      title: inst.title,
      metric: inst.metric,
      category: categoryOf(inst.type),
      ordered: !!inst.ordered,
      target: inst.target,
      // Capped, because a round can genuinely end with more answers found
      // than it has slots. One guess fills every open slot it names — shout
      // "Cole" at a board of Coles and you take all three — so a sweep that
      // lands on the last slot finishes the round at eleven found out of
      // ten. The game scored ten, the board drew ten, and everybody in the
      // room saw ten; "11 of 10" is this screen inventing a result nobody
      // else was shown. The eleventh name is still in `answers` below,
      // marked found, which is where it belongs.
      found: Math.min(rows.filter((r) => r.found_at_ms != null).length, inst.target),
      // On a board of countries `total` counts players, so the pool thinned
      // to one per country is the whole of what is left to show, not a page
      // of it. Anything it still hides is a country the cap cut off.
      more: Math.max(0, (perNation ? thinned.length : total) - rows.length),
      perNation,
      answers: rows
        .slice()
        .sort((a, b) => a.rank - b.rank)
        .map((r) => ({
          rank: r.rank,
          name: r.name,
          value: r.value,
          unit: r.unit,
          display: r.display,
          nationality: r.nationality,
          photoUrl: r.photo_url,
          footballerId: r.footballer_id,
          onBoard: r.on_board === 1,
          foundBy: r.found_by_participant_id == null
            ? null
            : names.get(r.found_by_participant_id) ?? null,
          // Guarded on the tail rather than trusted to be there already. A
          // near miss that was later vindicated onto the board has its guess
          // rewritten to 'hit', so it cannot reach this map — but a board row
          // wearing an orange "near miss" chip would be the one mistake this
          // field could make, and one && is cheaper than finding out.
          nearedBy: r.on_board === 1 ? null : names.get(nears.get(r.rank) ?? -1) ?? null,
          discovered: r.discovered === 1,
        })),
    }
  })
}

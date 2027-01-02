import { waitForRoomChange } from '../services/roomWaiters.ts'
import { Hono, type Context } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { sqlite } from '../db/client.ts'
import {
  getCurrentUser,
  requireUser,
  requestBearer,
  signParticipantToken,
  verifyParticipantToken,
} from '../services/auth.ts'
import {
  RoomError,
  createRoom,
  endRoom,
  freezeRound,
  giveUp,
  allowGuess,
  joinRoom,
  roomHistory,
  leaveRoom,
  markSeen,
  onRoomChanged,
  onPlayerBumped,
  onPlayerDiscovered,
  onRoundCompleted,
  onTurnChanged,
  participantsOf,
  postMessage,
  removeParticipant,
  reportParticipant,
  resolvePendingReviews,
  roomByCode,
  roomState,
  roomsFor,
  roomWentQuiet,
  seatOnDevice,
  skipTurn,
  slotsRemaining,
  startRound,
  submitGuess,
  takeHint,
  takeInitials,
  revealClueField,
  type ParticipantRow,
  type RoomRow,
} from '../services/gameRooms.ts'
import { noteTyping, clearTyping, typingIn } from '../services/typingPresence.ts'
import { broadcastState, ejectParticipant, livekitConfig, mintJoinToken } from '../services/livekit.ts'
import {
  deviceBySecret,
  recordRegistrationAttempt,
  registerDevice,
  sendClueFact,
  sendClueTaken,
  sendInitialsTaken,
  sendInvite,
  sendLastSlot,
  sendSweep,
  sendBumped,
  sendDiscovery,
  hostActor,
  sendPlayerReturned,
  sendRoomResumed,
  sendRoundComplete,
  sendRoundStarted,
  sendYourTurn,
  type Actor,
} from '../services/push.ts'

export const roomsRouter = new Hono()

// How long a room has to sit untouched before somebody guessing in it is
// worth a notification. Half an hour is long enough that nobody is watching
// the board any more — it is past a round, a chat and a cup of tea — and
// short enough that a game resumed the same evening still tells people.
const QUIET_MINUTES = 30

// How long a phone has to have been dark before opening the app again is news.
//
// The same thirty minutes as QUIET_MINUTES, and the same number on purpose
// rather than by coincidence: both answer "has this game been left alone for
// a while", one asked of the board and one asked of a person, and two
// different thresholds would mean a room that is quiet but whose players are
// all somehow present.
const AWAY_MINUTES = 30

/**
 * Who to leave out of a ping that this person caused.
 *
 * A guest is their phone and the host is their account — see Actor. Passing
 * the participant row means neither case needs thinking about at a call site.
 */
function actorOf(p: ParticipantRow): Actor {
  return { userId: p.user_id, deviceId: p.device_id }
}

// Private multiplayer rooms.
//
// Unlike the older game routers, EVERY endpoint here is authenticated — either
// as a signed-in user or as a guest holding a room-scoped participant token.
// The public-by-default pattern the rest of the site uses would mean anyone
// who learned a six-character code could drive someone else's game.

function fail(err: unknown): never {
  if (err instanceof RoomError) throw err
  throw err
}

// Resolve the caller to a seat in this room: a guest's participant token, or a
// signed-in user who has already joined.
async function participantFor(c: Context, room: RoomRow): Promise<ParticipantRow | null> {
  const bearer = requestBearer(c)
  if (bearer) {
    const payload = await verifyParticipantToken(bearer)
    if (payload) {
      if (payload.rid !== room.id) return null
      // `left_at IS NULL` is what makes a removal real. The token stays
      // valid — it is signed and cannot be recalled — so the seat it points
      // at is the thing that gets revoked. Without this clause a removed
      // player keeps guessing, polling and minting fresh LiveKit tokens, and
      // "removed" means nothing more than a tile disappearing for a moment.
      return (sqlite
        .prepare('SELECT * FROM game_participants WHERE id = ? AND room_id = ? AND left_at IS NULL')
        .get(payload.pid, room.id) as ParticipantRow | undefined) ?? null
    }
  }
  const user = await getCurrentUser(c)
  if (!user) return null
  // Same revocation rule as the token path above: a seat that has been given
  // up or taken away is not a seat.
  return participantsOf(room.id).find((p) => p.user_id === user.id && p.left_at == null) ?? null
}

// Everything below needs a room that exists; this keeps the lookup in one place.
function mustFindRoom(code: string): RoomRow {
  const room = roomByCode(code)
  if (!room) throw new RoomError('No such room', 404)
  return room
}

// Persist, then announce — never the other way round. A broadcast that fails
// is harmless, because it says nothing except "the version moved, go and
// refetch"; a broadcast describing a write that did not land is a desync no
// client can recover from.
//
// Note what is NOT in the message: the change itself. Clients re-read
// GET /state rather than applying a diff, so there is exactly one code path
// that turns the event log into a board, and it is the same fold the recorded
// video will be rendered from. A client that applied broadcasts directly would
// be a second implementation of that fold, free to drift from it — and nobody
// would notice until a recording showed something the players never saw.
// The background name lookup can change a live board on its own, with no
// request to answer. This lets the service say so without importing the
// transport into it.
onRoomChanged((roomId, kind) => {
  const room = sqlite.prepare('SELECT * FROM game_rooms WHERE id = ?').get(roomId) as RoomRow | undefined
  if (!room) return
  tell(room, kind)
})

// A late arrival pushed a found name off the board. The room is told on the
// lock screen as well as on the board, because this is the one correction
// that TAKES something away — everything else the game does only ever adds.
//
// Hooked rather than called from a handler because the background lookup can
// cause it with no request in flight, which is in fact the usual way: the
// name is scraped a minute after it was shouted.
onPlayerBumped((roomId, bumped, arrival, byParticipantId) => {
  const room = sqlite.prepare('SELECT * FROM game_rooms WHERE id = ?').get(roomId) as RoomRow | undefined
  if (!room) return
  // The guesser's own phone is the one watching the board redraw, so it is
  // the one phone that does not need telling. An unknown guesser excludes
  // nobody, which is right — better everyone hears it twice than nobody.
  const by = byParticipantId == null
    ? null
    : sqlite
        .prepare('SELECT user_id, device_id FROM game_participants WHERE id = ?')
        .get(byParticipantId) as { user_id: number | null; device_id: number | null } | undefined
  const actor: Actor = { userId: by?.user_id ?? null, deviceId: by?.device_id ?? null }

  // Not awaited, like every other ping in this file.
  void sendBumped(room, actor, bumped, arrival)
    .catch((err: unknown) => console.warn('push: bumped ping failed:', err))
})

// Somebody named a footballer the game had never heard of, and he went on the
// board. The rarest thing that happens in a round, and the only one the app
// draws in gold — so it is also the one worth a lock screen.
//
// Only board discoveries arrive here. A discovery that lands below the board
// lights the same banner for everyone watching and sends nothing: the decision
// about which ones are worth interrupting people for belongs next to the board
// that knows, and it is made in onPlayerDiscovered.
// The rank and whether the board is ranked still arrive on the hook and are
// not used: the ping names the player and whoever said it, and nothing else.
// Left on the hook because the board is the only place that knows them, and
// the day the wording wants a placing back it must not have to be rediscovered.
onPlayerDiscovered((roomId, name, _rank, _ordered, byParticipantId) => {
  const room = sqlite.prepare('SELECT * FROM game_rooms WHERE id = ?').get(roomId) as RoomRow | undefined
  if (!room) return
  // Whoever said it, by name where the room knows it — the same credit the
  // gold banner gives, and the same exclusion: their phone is the one already
  // showing it.
  const by = byParticipantId == null
    ? null
    : sqlite
        .prepare('SELECT user_id, device_id, display_name FROM game_participants WHERE id = ?')
        .get(byParticipantId) as
        { user_id: number | null; device_id: number | null; display_name: string | null } | undefined
  const actor: Actor = { userId: by?.user_id ?? null, deviceId: by?.device_id ?? null }

  void sendDiscovery(room, actor, by?.display_name ?? null, name)
    .catch((err: unknown) => console.warn('push: discovery ping failed:', err))
})

// The last slot was filled by a late arrival, so the round is over and no
// request was in flight to say so.
//
// The guess route announces its own completions a few lines below; this is the
// one path it could never cover. A name the database had never heard of is
// queued for Wikipedia and comes back seconds after the reply has gone, and
// when that arrival is the tenth answer the board filled itself in silence —
// which is exactly the phone-face-down case the ping exists for.
//
// Hooked for the same reason the bumped and discovery pings are: the service
// must be able to say this without importing the push stack.
onRoundCompleted((roomId, byParticipantId) => {
  const room = sqlite.prepare('SELECT * FROM game_rooms WHERE id = ?').get(roomId) as RoomRow | undefined
  if (!room) return
  // Whoever filled the last slot, excluded and credited — the same two uses
  // notifyIfComplete makes of them, and the same fallback when the room
  // cannot say who: the host's name, which is whose game it is.
  const by = byParticipantId == null
    ? null
    : sqlite
        .prepare('SELECT user_id, device_id, display_name FROM game_participants WHERE id = ?')
        .get(byParticipantId) as
        { user_id: number | null; device_id: number | null; display_name: string | null } | undefined
  const actor: Actor = by
    ? { userId: by.user_id, deviceId: by.device_id }
    : hostActor(room.host_user_id)

  void sendRoundComplete(
    { code: room.code, hostName: by?.display_name ?? '', roomName: room.name },
    actor,
  ).catch((err: unknown) => console.warn('push: complete ping failed:', err))
})

// Hooked, like the others, because a turn can move with no request in flight:
// a background lookup that comes back wrong spends somebody's last life.
onTurnChanged((roomId, participantId) => {
  const room = sqlite.prepare('SELECT * FROM game_rooms WHERE id = ?').get(roomId) as RoomRow | undefined
  const seat = sqlite
    .prepare('SELECT user_id, device_id FROM game_participants WHERE id = ?')
    .get(participantId) as { user_id: number | null; device_id: number | null } | undefined
  const round = sqlite
    .prepare("SELECT title FROM game_round_instances WHERE room_id = ? AND status = 'live'")
    .get(roomId) as { title: string } | undefined
  if (!room || !seat || !round) return
  void sendYourTurn(room, { userId: seat.user_id, deviceId: seat.device_id }, round.title)
    .catch((err: unknown) => console.warn('push: turn ping failed:', err))
})

function announce(code: string, kind: string): void {
  const room = roomByCode(code)
  if (!room) return
  tell(room, kind)
}

// A game created without video has nobody connected to broadcast TO, so the
// REST call would be a round trip to LiveKit on every guess to reach an empty
// room. Those clients poll instead, and poll harder for exactly this reason.
function tell(room: RoomRow, kind: string): void {
  if (room.video_enabled !== 1) return
  broadcastState(room.livekit_room, { kind, stateVersion: room.state_version, code: room.code })
}

// POST /api/rooms — the host opens a game.
roomsRouter.post(
  '/',
  requireUser,
  // nullish, not optional: a native client encoding an absent name sends an
  // explicit null, and only a browser omits the key. Rejecting null here cost
  // an afternoon finding out that "create a room" worked on the web and 400'd
  // on the phone.
  zValidator('json', z.object({
    name: z.string().trim().max(60).nullish(),
    // The host's own phone, so it can be kept OFF the invite list it is about
    // to trigger. Registered here rather than left to /api/push/devices
    // because a host creating a game holds a user session, not the
    // participant token that endpoint's first registration asks for.
    pushToken: z.string().trim().min(1).max(512).nullish(),
    pushPlatform: z.enum(['ios', 'android']).nullish(),
    // Whether this game is a video call, decided here and never again. Absent
    // means yes, so a client on an older build creates exactly the room it
    // always did.
    video: z.boolean().nullish(),
    // How it is played. Absent means the way every game was before there was
    // a choice: everybody at once, and no limit on wrong answers.
    mode: z.enum(['collaborate', 'turns']).nullish(),
    lives: z.number().int().min(1).max(5).nullish(),
    // Only players born in or after this year.
    bornFrom: z.number().int().min(1900).max(2020).nullish(),
    // What this phone was called last time. See registerDevice: a push token
    // changes and this does not, so it is the thing that says the host is on
    // the same handset as yesterday.
    deviceSecret: z.string().trim().min(1).max(128).nullish(),
  })),
  async (c) => {
    const user = await getCurrentUser(c)
    if (!user) return c.json({ error: 'Unauthorized' }, 401)
    const { name, pushToken, pushPlatform, video, mode, lives, bornFrom, deviceSecret: knownSecret } = c.req.valid('json')
    const hostName = user.display_name ?? user.email.split('@')[0]
    const room = createRoom({ id: user.id, displayName: hostName }, name ?? undefined, video ?? true, {
      mode: mode ?? 'collaborate',
      lives: lives ?? null,
      bornFrom: bornFrom ?? null,
    })
    const host = participantsOf(room.id)[0]

    // Before the token, for the same reason as on join: an app that has just
    // been opened may not have one yet.
    const known = knownSecret ? deviceBySecret(knownSecret) : null
    if (known) seatOnDevice(host.id, known.id)

    let deviceSecret: string | null = null
    if (pushToken && pushPlatform) {
      const device = registerDevice({
        platform: pushPlatform,
        token: pushToken,
        displayName: hostName,
        userId: user.id,
        knownSecret,
      })
      deviceSecret = device.secret
      // Logged like the ones through /api/push/devices, because this is a
      // second door into the same registry and a phone that came through it
      // must not be invisible to the diagnostic.
      recordRegistrationAttempt({
        platform: pushPlatform,
        token: pushToken,
        outcome: 'registered',
        reason: 'on room create',
        deviceId: device.id,
      })
    }

    // The whole point of the feature: creating a game tells your mates, rather
    // than the host pasting a link into a group chat and hoping.
    //
    // Not awaited. The room is already committed, and putting Apple's and
    // Google's latency inside this response — or letting their failure turn a
    // created room into a 500 — would be a bad trade for a message whose
    // worst case is that the host sends the link by hand, exactly as before.
    void sendInvite({ code: room.code, hostName, roomName: room.name }, user.id).catch(
      (err: unknown) => console.warn('push: invite failed:', err),
    )

    return c.json({
      ...roomState(room),
      participantId: host.id,
      participantToken: await signParticipantToken(room.id, host.id),
      deviceSecret,
    }, 201)
  },
)

// POST /api/rooms/mine — every game this person is in, each with a fresh token.
//
// Fresh because a seat's token lasts a day and is renewed by being looked at,
// so a game left alone while playing another would otherwise lock its own
// player out. Each proof here already opens the same seats: an account and a
// phone's secret are both how a seat is recognised on joining.
roomsRouter.post(
  '/mine',
  zValidator('json', z.object({
    deviceSecret: z.string().trim().min(1).max(128).nullish(),
    tokens: z.array(z.string().max(2000)).max(50).nullish(),
  })),
  async (c) => {
    const { deviceSecret, tokens } = c.req.valid('json')
    const user = await getCurrentUser(c)
    const seats = await Promise.all((tokens ?? []).map(verifyParticipantToken))
    const device = deviceSecret ? deviceBySecret(deviceSecret) : null
    // Both proofs in one hand: this phone is sitting in these seats. A seat
    // that was never told which phone it was gets no notifications.
    if (device) for (const s of seats) if (s) seatOnDevice(s.pid, device.id)
    const rooms = roomsFor({
      userId: user?.id ?? null,
      deviceId: device?.id ?? null,
      participantIds: seats.flatMap((s) => (s ? [s.pid] : [])),
    })
    return c.json(await Promise.all(rooms.map(async ({ roomId, ...room }) => ({
      ...room,
      participantToken: await signParticipantToken(roomId, room.participantId),
    }))))
  },
)

// POST /api/rooms/:code/join — a friend joins with a name. No account needed.
roomsRouter.post(
  '/:code/join',
  zValidator('json', z.object({
    displayName: z.string().trim().min(1).max(30),
    platform: z.enum(['ios', 'android', 'web']).optional(),
    // A guest's phone, when the app already has a push token in hand. The
    // same registration is available on its own at POST /api/push/devices,
    // which is what an app that only receives its token later in the session
    // uses; this is the shortcut for the common case where it has one
    // already, and it saves a round trip on first run.
    pushToken: z.string().trim().min(1).max(512).nullish(),
    // What this phone was called last time. The push token is not a handset
    // — Apple issues a different one for sandbox and production, so the same
    // phone moving to a TestFlight build looks brand new — and a brand new
    // phone is given a brand new seat. See registerDevice.
    deviceSecret: z.string().trim().min(1).max(128).nullish(),
  })),
  async (c) => {
    const { displayName, platform, pushToken, deviceSecret: knownSecret } = c.req.valid('json')
    const user = await getCurrentUser(c)
    try {
      // Before the join, not after it as this used to be. The device row is
      // how a guest is recognised coming back to a seat they already have —
      // see 0116_participant_device.sql — so it has to exist by the time the
      // room is asked who this is. Nothing about registering a phone depends
      // on the room, so there is no cost to doing it first.
      let device: { id: number; secret: string } | null = null
      if (pushToken && (platform === 'ios' || platform === 'android')) {
        device = registerDevice({
          platform,
          token: pushToken,
          displayName,
          // Left null even for a signed-in guest: user_id's job here is to
          // keep a HOST off their own invite, and a signed-in player joining
          // somebody else's game should still be told about new ones.
          userId: null,
          knownSecret,
        })
        recordRegistrationAttempt({
          platform,
          token: pushToken,
          outcome: 'registered',
          reason: 'on room join',
          deviceId: device.id,
        })
      }
      // An iPhone that has just been opened has not been given its token yet,
      // but it knows what it was called last time, and that is enough to say
      // whose seat this is.
      const known = device ?? (knownSecret ? deviceBySecret(knownSecret) : null)

      const { room, participant } = joinRoom(c.req.param('code'), displayName, {
        userId: user?.id ?? null,
        platform,
        deviceId: known?.id ?? null,
      })
      announce(room.code, 'participant_joined')
      const deviceSecret: string | null = device?.secret ?? null
      return c.json({
        ...roomState(room),
        participantId: participant.id,
        participantToken: await signParticipantToken(room.id, participant.id),
        deviceSecret,
      })
    } catch (err) {
      return fail(err)
    }
  },
)

// GET /api/rooms/:code/state — the authoritative snapshot.
//
// Rebuilt from SQLite every time, which is what makes a mid-game deploy
// survivable: clients that see a state_version gap, or reconnect, call this.
roomsRouter.get('/:code/state', async (c) => {
  const room = mustFindRoom(c.req.param('code'))
  const me = await participantFor(c, room)
  if (!me) return c.json({ error: 'Not in this room' }, 403)

  // A game with no video call has no data channel to carry a typing dot, so
  // the poll carries it instead — the request is already being made at the
  // right cadence, and this costs nothing on top of it. See typingPresence:
  // it is in memory, it is not in roomState, and it never reaches a
  // broadcast or the event log.
  const typingNow = c.req.query('typing')
  if (typingNow === '1') noteTyping(room.id, me.id)
  else if (typingNow === '0') clearTyping(room.id, me.id)

  // Held open until the room changes, where the client asks for it.
  //
  // `since` is the version the caller already has. Equal means it is up to
  // date and there is nothing to send yet, so rather than answer "no change"
  // and be asked again in a second and a half, the request waits -- and comes
  // back the instant somebody guesses. Every write wakes it; see bumpVersion.
  //
  // Opt-in through `wait`, so a client on an older build, a browser, or
  // anything that cannot hold a request open keeps the poll it has always
  // had. And `since` is checked BEFORE waiting, so a client that has fallen
  // behind is answered at once rather than held for a change that has
  // already happened.
  //
  // The room row is re-read afterwards: it is what carries the new version,
  // and the one fetched above is by then a description of the past.
  let current = room
  if (c.req.query('wait') === '1') {
    const since = Number.parseInt(c.req.query('since') ?? '', 10)
    if (Number.isFinite(since) && current.state_version <= since) {
      await waitForRoomChange(room.id)
      current = (sqlite.prepare('SELECT * FROM game_rooms WHERE id = ?').get(room.id)
        ?? current) as RoomRow
    }
  }

  // Somebody has opened the app again after being away, and the poll is where
  // that shows up: restoring a saved seat fetches state and makes no other
  // call, so there is nothing else to hang this on and no app update needed
  // to turn it on. markSeen answers and then forgets, so only the first poll
  // of a return can see it.
  //
  // Not awaited, like every other ping in this file: the snapshot below is
  // the response, and Apple's latency is not the returning player's problem.
  if (markSeen(me.id, AWAY_MINUTES)) {
    void sendPlayerReturned(
      { code: room.code, hostName: me.display_name, roomName: room.name },
      actorOf(me),
    ).catch((err: unknown) => console.warn('push: returned ping failed:', err))
  }

  return c.json({
    ...roomState(current),
    participantId: me.id,
    role: me.role,
    typing: typingIn(room.id, me.id),
    // A fresh token on every poll, so a seat you are sitting in never ages
    // out from under you. Clients re-read this every ten seconds; before
    // this, a room left open for a day hit the participant token's expiry
    // mid-game and every device was told the room was no longer available,
    // which was a lie — the room was fine, the credential had simply run out.
    //
    // It does not weaken revocation. The TTL was never what revoked a seat:
    // participantFor() re-checks `left_at IS NULL` on every single request,
    // so a player the host removes is out on their next call whatever their
    // token says. What the TTL is for is the ABANDONED seat — the token on a
    // phone nobody opens again — and that still goes stale on schedule,
    // because nothing is polling to renew it.
    participantToken: await signParticipantToken(room.id, me.id),
  })
})

// GET /api/rooms/:code/history — every round this room has played, with its
// answers. Any participant, not just the host: reviewing what you missed is
// the half of the game that happens after the buzzer.
roomsRouter.get('/:code/history', async (c) => {
  const room = mustFindRoom(c.req.param('code'))
  const me = await participantFor(c, room)
  if (!me) return c.json({ error: 'Not in this room' }, 403)
  return c.json({ rounds: roomHistory(room.id) })
})

// POST /api/rooms/:code/rounds — freeze a round's board for this room.
roomsRouter.post(
  '/:code/rounds',
  zValidator('json', z.object({ roundId: z.number().int().positive() })),
  async (c) => {
    const room = mustFindRoom(c.req.param('code'))
    const me = await participantFor(c, room)
    if (!me) return c.json({ error: 'Not in this room' }, 403)
    if (me.role !== 'host') return c.json({ error: 'Only the host can choose rounds' }, 403)
    try {
      const inst = freezeRound(room.id, c.req.valid('json').roundId)
      announce(room.code, 'round_frozen')
      return c.json({ instanceId: inst.id, seq: inst.seq, title: inst.title, status: inst.status }, 201)
    } catch (err) {
      return fail(err)
    }
  },
)

// POST /api/rooms/:code/rounds/:instanceId/start — stamp T0 and go.
roomsRouter.post('/:code/rounds/:instanceId/start', async (c) => {
  const room = mustFindRoom(c.req.param('code'))
  const me = await participantFor(c, room)
  if (!me) return c.json({ error: 'Not in this room' }, 403)
  if (me.role !== 'host') return c.json({ error: 'Only the host can start a round' }, 403)
  const instanceId = parseInt(c.req.param('instanceId'), 10)
  if (isNaN(instanceId)) return c.json({ error: 'Invalid round instance' }, 400)
  try {
    const inst = startRound(room.id, instanceId)
    announce(room.code, 'round_started')

    // Everybody but the host hears that a round has begun — including the
    // people already in the room, who are the ones most likely to have put
    // the phone down between rounds.
    //
    // Not awaited, for the same reason the invite on create is not: the round
    // is live the moment startRound returns, and making the host wait on
    // Apple and Google — or turning their outage into a 500 on a round that
    // has already started — would be a bad trade.
    void sendRoundStarted(
      { code: room.code, hostName: me.display_name, roomName: room.name },
      room.host_user_id,
    ).catch((err: unknown) => console.warn('push: round ping failed:', err))
    return c.json({ ...roomState(roomByCode(room.code)!), instanceId: inst.id })
  } catch (err) {
    return fail(err)
  }
})

/**
 * Wake everybody when a round comes down to its last answer.
 *
 * Not awaited, like every other ping in this file: the answer has already
 * scored, and Apple's latency is nobody's problem but Apple's.
 */
function notifyIfOneLeft(room: RoomRow, instanceId: number, by: ParticipantRow): void {
  if (slotsRemaining(instanceId) !== 1) return
  // Everybody but the person whose guess left it there — including the host,
  // who until now was the one player never told. See audienceExcluding.
  void sendLastSlot(room, actorOf(by))
    .catch((err: unknown) => console.warn('push: last-slot ping failed:', err))
}

/**
 * Tell everybody the round is over, except whoever ended it.
 *
 * Deliberately not conditional on anything but `complete`, which the guess
 * itself reported: the board was filled inside the same transaction that said
 * so, and re-counting the slots here would be asking a question whose answer
 * has already been given.
 *
 * `by` is whoever filled the last slot, and excluding them is the whole
 * request — they are looking at the completed board. Everybody else, host
 * included, hears it. See audienceExcluding.
 *
 * Not awaited, like every other ping in this file.
 *
 * One path is deliberately not covered: a name the database had never heard
 * of, queued for a Wikipedia lookup, can come back a few seconds later and
 * fill the last slot from the background resolver. That completion happens
 * after the request has answered and is not announced either — the clients
 * pick it up from the version bump — and giving it a ping of its own means
 * pushing from the service layer, which nothing here does.
 */
function notifyIfComplete(room: RoomRow, by: ParticipantRow): void {
  void sendRoundComplete(
    { code: room.code, hostName: by.display_name, roomName: room.name },
    actorOf(by),
  ).catch((err: unknown) => console.warn('push: complete ping failed:', err))
}

// POST /api/rooms/:code/guess — host only; the server decides.
roomsRouter.post(
  '/:code/guess',
  zValidator('json', z.object({
    instanceId: z.number().int().positive(),
    clientGuessId: z.string().min(1).max(64),
    raw: z.string().trim().min(1).max(100),
  })),
  async (c) => {
    const room = mustFindRoom(c.req.param('code'))
    const me = await participantFor(c, room)
    if (!me) return c.json({ error: 'Not in this room' }, 403)
    const { instanceId, clientGuessId, raw } = c.req.valid('json')
    try {
      // Asked before the guess is recorded, and with nothing awaited between
      // the two, so the guess that breaks the silence is the only one that
      // can see it. See roomWentQuiet.
      const quiet = roomWentQuiet(room.id, QUIET_MINUTES)
      // The guess has landed, so the dots go now rather than waiting for
      // their own expiry — the pill says everything they said.
      clearTyping(room.id, me.id)
      const result = submitGuess(instanceId, me, clientGuessId, raw)
      // A replayed guess changed nothing, so there is nothing to announce.
      if (!result.replayed) announce(room.code, 'guess')

      // Somebody picked the game back up. Everybody else's phone says so,
      // because the whole reason a room goes quiet for half an hour is that
      // the other players put their phones down — and they are the people
      // who would want to know.
      //
      // Not awaited, like the two pings above it: the guess has already
      // scored, and Apple's latency is not the guesser's problem.
      if (quiet && !result.replayed) {
        void sendRoomResumed(
          { code: room.code, hostName: me.display_name, roomName: room.name },
          actorOf(me),
        ).catch((err: unknown) => console.warn('push: resumed ping failed:', err))
      }

      // One slot left. Fires exactly once per round without anything
      // remembering that it has: only a hit moves the count, and only one hit
      // in a round can leave it on 1.
      //
      // A guess that fills two slots at once — one surname, several players —
      // steps over it, and that is the right answer rather than a gap. The
      // round is over by then, and "go help them out" is addressed at a board
      // that still needs help.
      if (result.verdict === 'hit' && !result.replayed) notifyIfOneLeft(room, instanceId, me)

      // One name, several answers. Everybody else's phone says so, because
      // it is the best thing anybody does in a round and until now it
      // happened in silence — two rows turning green in the same instant,
      // which from across the room looks like two people guessing at once.
      //
      // Not awaited, like every other ping in this file. Not conditional on
      // the round still being live either: filling the last two slots with
      // one surname is the most worth telling of all, and it arrives next to
      // the completion ping rather than instead of it.
      if (result.swept.length > 1 && !result.replayed) {
        void sendSweep(room, actorOf(me), me.display_name, raw, result.swept)
          .catch((err: unknown) => console.warn('push: sweep ping failed:', err))
      }

      // And the round being over. Mutually exclusive with the ping above in
      // the ordinary case — one slot left and no slots left cannot both be
      // true of the same board — but not in the case where one guess fills
      // two slots at once, which steps over the last-slot ping and lands
      // here instead.
      if (result.complete && !result.replayed) notifyIfComplete(room, me)

      // The board, on the reply that changed it.
      //
      // The chip the guesser is watching for is drawn from the board rather
      // than from this result — deliberately, because there is exactly one
      // fold from the event log to a board and a client that built its own
      // would be a second one. But that meant the chip cost TWO round trips:
      // this one, and the GET /state it triggers afterwards. On a phone that
      // is most of a second of nothing after you hit send, for a board the
      // server had already finished building before it answered.
      //
      // So the poll's own snapshot rides back here. Same fold, same shape,
      // same per-participant extras — the client applies it exactly as it
      // applies a poll, and the extra request disappears. The room row is
      // re-read because the guess moved the version, and a snapshot stamped
      // with the version from before it would have every later broadcast
      // look like old news.
      const after = roomByCode(room.code) ?? room
      return c.json({
        ...result,
        state: {
          ...roomState(after),
          participantId: me.id,
          role: me.role,
          typing: typingIn(room.id, me.id),
          participantToken: await signParticipantToken(room.id, me.id),
        },
      })
    } catch (err) {
      return fail(err)
    }
  },
)

// POST /api/rooms/:code/hint — a clue on a slot that is still blank.
roomsRouter.post(
  '/:code/hint',
  zValidator('json', z.object({
    instanceId: z.number().int().positive(),
    rank: z.number().int().positive(),
  })),
  async (c) => {
    const room = mustFindRoom(c.req.param('code'))
    const me = await participantFor(c, room)
    if (!me) return c.json({ error: 'Not in this room' }, 403)
    const { instanceId, rank } = c.req.valid('json')
    try {
      const result = takeHint(instanceId, me, rank)
      if (!result.replayed) announce(room.code, 'hint')

      // Everybody but the host hears that the board gave something away.
      //
      // Every clue, not only the first of the round. The first-only rule read
      // well — "a notification per clue is how a useful one gets ignored" —
      // and was wrong about what a clue is: the second one is not more of the
      // first, it is a different slot being opened up, and a room that heard
      // about slot 3 and then nothing has been told the host went quiet. The
      // lock screen is protected by the shared collapse key instead, which
      // keeps the latest in place of a pile.
      //
      // A second tap on a slot whose clue is already up is `replayed` and
      // sends nothing, so the ping follows the decision rather than the tap.
      //
      // Not awaited, like every other ping in this file.
      if (!result.replayed) {
        void sendClueTaken(
          { code: room.code, hostName: me.display_name, roomName: room.name },
          room.host_user_id,
        ).catch((err: unknown) => console.warn('push: clue ping failed:', err))
      }
      return c.json(result)
    } catch (err) {
      return fail(err)
    }
  },
)

// POST /api/rooms/:code/clue-field — one more fact on a clue already up.
//
// A clue arrives with its first fact and the host gives the rest away one at
// a time, so this is the same kind of act as /initials and is a route of its
// own for the same reason: a separate decision, taken at a separate moment,
// on a sheet that is already open.
//
// Pings, one per fact. The room was once told only that the board had given
// something away, on the reasoning that a notification per fact is how a
// useful one gets ignored — but a fact is the whole of what is given here,
// and the ping names it, so "revealed the club" is worth picking the phone up
// for in a way that a sixth "revealed a clue" would not be. They share the
// invite's collapse key, so a whole sheet handed over leaves one line on a
// lock screen nobody touched, saying the latest thing.
roomsRouter.post(
  '/:code/clue-field',
  zValidator('json', z.object({
    instanceId: z.number().int().positive(),
    rank: z.number().int().positive(),
    // Which fact. Validated against what the clue actually has to offer in
    // revealClueField, not here: this only has to be a string.
    key: z.string().min(1).max(40),
  })),
  async (c) => {
    const room = mustFindRoom(c.req.param('code'))
    const me = await participantFor(c, room)
    if (!me) return c.json({ error: 'Not in this room' }, 403)
    const { instanceId, rank, key } = c.req.valid('json')
    try {
      const result = revealClueField(instanceId, me, rank, key)
      if (!result.replayed) announce(room.code, 'clue-field')

      // Not awaited, like every other ping in this file.
      if (!result.replayed) {
        void sendClueFact(
          { code: room.code, hostName: me.display_name, roomName: room.name },
          room.host_user_id,
          key,
        ).catch((err: unknown) => console.warn('push: clue fact ping failed:', err))
      }
      return c.json(result)
    } catch (err) {
      return fail(err)
    }
  },
)

// POST /api/rooms/:code/initials — a second clue on a slot whose first is up.
//
// Separate from /hint rather than a flag on it, because it is a separate
// decision taken at a separate moment: the clue describes the player, and this
// hands over the shape of their name. The sheet showing it is already open.
roomsRouter.post(
  '/:code/initials',
  zValidator('json', z.object({
    instanceId: z.number().int().positive(),
    rank: z.number().int().positive(),
  })),
  async (c) => {
    const room = mustFindRoom(c.req.param('code'))
    const me = await participantFor(c, room)
    if (!me) return c.json({ error: 'Not in this room' }, 403)
    const { instanceId, rank } = c.req.valid('json')
    try {
      const result = takeInitials(instanceId, me, rank)
      if (!result.replayed) announce(room.code, 'initials')

      // Every one of these, not just the first — see sendInitialsTaken. A
      // second tap on a slot that already gave its initials up is `replayed`
      // and sends nothing, so the ping follows the decision rather than the
      // tap.
      //
      // Not awaited, like every other ping in this file.
      if (!result.replayed) {
        void sendInitialsTaken(
          { code: room.code, hostName: me.display_name, roomName: room.name },
          room.host_user_id,
        ).catch((err: unknown) => console.warn('push: initials ping failed:', err))
      }
      return c.json(result)
    } catch (err) {
      return fail(err)
    }
  },
)

// POST /api/rooms/:code/allow — the host's final say on a borderline answer.
//
// Host only, and deliberately a separate route from guessing: this does not
// re-examine the guess, it overrules the list. Some rounds are judgement rather
// than fact, and the alternative to a button is arguing with a database on
// camera.
roomsRouter.post(
  '/:code/allow',
  zValidator('json', z.object({
    instanceId: z.number().int().positive(),
    raw: z.string().trim().min(1).max(100),
  })),
  async (c) => {
    const room = mustFindRoom(c.req.param('code'))
    const me = await participantFor(c, room)
    if (!me) return c.json({ error: 'Not in this room' }, 403)
    const { instanceId, raw } = c.req.valid('json')
    try {
      const result = allowGuess(instanceId, me, raw)
      announce(room.code, 'allowed')
      // The host overruling the list fills a slot like any other answer, so
      // it can be the thing that leaves one — and the host is the one person
      // it is then not news to, which is exactly what passing them says.
      notifyIfOneLeft(room, instanceId, me)
      // A judged answer can be the one that fills the board, and the host is
      // then the person it is not news to.
      if (result.complete) notifyIfComplete(room, me)
      return c.json(result)
    } catch (err) {
      return fail(err)
    }
  },
)

// POST /api/rooms/:code/rounds/:instanceId/give-up — show what was missed.
roomsRouter.post('/:code/rounds/:instanceId/give-up', async (c) => {
  const room = mustFindRoom(c.req.param('code'))
  const me = await participantFor(c, room)
  if (!me) return c.json({ error: 'Not in this room' }, 403)
  try {
    const result = giveUp(Number(c.req.param('instanceId')), me)
    announce(room.code, 'gave_up')
    return c.json(result)
  } catch (err) {
    return fail(err)
  }
})

// POST /api/rooms/:code/rounds/:instanceId/skip-turn — the host moves on from
// somebody who is not answering.
roomsRouter.post('/:code/rounds/:instanceId/skip-turn', async (c) => {
  const room = mustFindRoom(c.req.param('code'))
  const me = await participantFor(c, room)
  if (!me) return c.json({ error: 'Not in this room' }, 403)
  try {
    const result = skipTurn(Number(c.req.param('instanceId')), me)
    announce(room.code, 'turn')
    return c.json(result)
  } catch (err) {
    return fail(err)
  }
})

// POST /api/rooms/:code/reviews/resolve — look up the names the game did not
// recognise and add them, so the next game knows them.
//
// Host only, and explicitly asked for rather than run on its own: it fetches
// Wikipedia and writes new players into the database, which is not something
// to do behind somebody's back.
roomsRouter.post('/:code/reviews/resolve', async (c) => {
  const room = mustFindRoom(c.req.param('code'))
  const me = await participantFor(c, room)
  if (!me) return c.json({ error: 'Not in this room' }, 403)
  if (me.role !== 'host') return c.json({ error: 'Only the host can do that' }, 403)
  try {
    return c.json(await resolvePendingReviews(room.id))
  } catch (err) {
    return fail(err)
  }
})

// POST /api/rooms/:code/chat — a typed message, for the player whose
// microphone or camera is not working. Unlike guessing, anyone in the room
// may post: that is the entire point of it.
roomsRouter.post(
  '/:code/chat',
  zValidator('json', z.object({
    clientMessageId: z.string().min(1).max(64),
    body: z.string().trim().min(1).max(500),
  })),
  async (c) => {
    const room = mustFindRoom(c.req.param('code'))
    const me = await participantFor(c, room)
    if (!me) return c.json({ error: 'Not in this room' }, 403)
    const { clientMessageId, body } = c.req.valid('json')
    try {
      const result = postMessage(room, me, clientMessageId, body)
      if (!result.replayed) announce(room.code, 'chat')
      return c.json(result)
    } catch (err) {
      return fail(err)
    }
  },
)

// POST /api/rooms/:code/leave
roomsRouter.post('/:code/leave', async (c) => {
  const room = mustFindRoom(c.req.param('code'))
  const me = await participantFor(c, room)
  if (!me) return c.json({ error: 'Not in this room' }, 403)
  leaveRoom(me.id)
  announce(room.code, 'participant_left')
  return c.json({ ok: true })
})

// POST /api/rooms/:code/participants/:id/remove — the host removes a player.
//
// Two writes, in this order: the seat is revoked in SQLite, and only then is
// the call cut. The database is what enforces the removal — the LiveKit eject
// is what makes it visible, and it is allowed to fail.
roomsRouter.post('/:code/participants/:id/remove', async (c) => {
  const room = mustFindRoom(c.req.param('code'))
  const me = await participantFor(c, room)
  if (!me) return c.json({ error: 'Not in this room' }, 403)
  try {
    const target = removeParticipant(room.id, me, Number(c.req.param('id')))
    ejectParticipant(room.livekit_room, `p${target.id}`)
    announce(room.code, 'participant_removed')
    return c.json({ ok: true })
  } catch (err) {
    return fail(err)
  }
})

// POST /api/rooms/:code/participants/:id/report — anyone reports anyone.
//
// Not host-only on purpose. The person who needs to report something is
// whoever it was aimed at, and routing that through the host is no use at all
// when the host is the problem.
roomsRouter.post(
  '/:code/participants/:id/report',
  zValidator('json', z.object({
    reason: z.enum(['abuse', 'harassment', 'nudity', 'hate', 'other']),
    note: z.string().trim().max(500).nullish(),
  })),
  async (c) => {
    const room = mustFindRoom(c.req.param('code'))
    const me = await participantFor(c, room)
    if (!me) return c.json({ error: 'Not in this room' }, 403)
    const { reason, note } = c.req.valid('json')
    try {
      reportParticipant(room.id, me, Number(c.req.param('id')), reason, note ?? null)
      return c.json({ ok: true })
    } catch (err) {
      return fail(err)
    }
  },
)

// POST /api/rooms/:code/end — host closes the game.
roomsRouter.post('/:code/end', async (c) => {
  const room = mustFindRoom(c.req.param('code'))
  const me = await participantFor(c, room)
  if (!me) return c.json({ error: 'Not in this room' }, 403)
  if (me.role !== 'host') return c.json({ error: 'Only the host can end the game' }, 403)
  endRoom(room.id)
  announce(room.code, 'room_ended')
  return c.json({ ok: true })
})

// GET /api/rooms/:code/livekit-token — the credential to dial into the call.
//
// Minted per participant and scoped to this room's LiveKit room name, so a
// token that escapes with a game code cannot be used to walk into a different
// game.
roomsRouter.get('/:code/livekit-token', async (c) => {
  const room = mustFindRoom(c.req.param('code'))
  const me = await participantFor(c, room)
  if (!me) return c.json({ error: 'Not in this room' }, 403)
  // A room created without video has no call to join. Said plainly rather
  // than by minting a token nobody should be using: a client asking for one
  // is a client that has not noticed, and a silent credential would let it
  // dial in and sit in a room the others are not in.
  if (room.video_enabled !== 1) {
    return c.json({ error: 'This game was created without video' }, 409)
  }
  const config = livekitConfig()
  if (!config) return c.json({ error: 'Video is not configured on this server' }, 503)

  // Identity is the participant row, not the user: guests have no user id, and
  // the slot-to-tile mapping the recording depends on is keyed on this row.
  const identity = `p${me.id}`
  return c.json({
    url: config.url,
    roomName: room.livekit_room,
    identity,
    slot: me.slot,
    token: await mintJoinToken(room.livekit_room, identity, me.display_name),
  })
})

// Turn a RoomError into its intended status rather than a 500.
roomsRouter.onError((err, c) => {
  if (err instanceof RoomError) return c.json({ error: err.message }, err.status)
  console.error('rooms:', err)
  return c.json({ error: 'Something went wrong' }, 500)
})

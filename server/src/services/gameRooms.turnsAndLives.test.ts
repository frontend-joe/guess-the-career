import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AUTH_SECRET = 'test-only'
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'turns-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const rooms = await import('./gameRooms.ts')
const { devicesOf, registerDevice, turnText } = await import('./push.ts')

const hostId = (sqlite
  .prepare(`INSERT INTO users (email, password_hash, is_admin, display_name) VALUES ('h@x.test', '', 0, 'Host') RETURNING id`)
  .get() as { id: number }).id
const films = (sqlite
  .prepare(`SELECT id FROM tenable_rounds WHERE title = 'Name 10 James Bond films'`)
  .get() as { id: number }).id

let told: number[] = []
rooms.onTurnChanged((_room, participantId) => told.push(participantId))
beforeEach(() => { told = [] })

let n = 0
type Rules = Parameters<typeof rooms.createRoom>[3]
function game(rules: Rules, guests: string[] = [], roundId = films) {
  const room = rooms.createRoom({ id: hostId, displayName: 'Host' }, undefined, false, rules)
  for (const g of guests) rooms.joinRoom(room.code, g)
  const seats = rooms.participantsOf(room.id)
  const begin = () => {
    const inst = rooms.freezeRound(room.id, roundId)
    rooms.startRound(room.id, inst.id)
    return inst.id
  }
  const id = begin()
  const state = () => rooms.roomState(rooms.roomByCode(room.code)!)
  const say = (who: number, raw: string, instance = id) =>
    rooms.submitGuess(instance, seats[who], `g${n++}`, raw)
  return { room, seats, id, state, say, begin }
}
const turnOf = (g: ReturnType<typeof game>) =>
  g.seats.findIndex((s) => s.id === g.state().round!.turnParticipantId)

test('a room made the old way has no turns and no limit', () => {
  const g = game(undefined, ['Ann'])
  for (let i = 0; i < 12; i++) g.say(i % 2, `wrong ${i}`)
  const s = g.state()
  assert.equal(s.mode, 'collaborate')
  assert.equal(s.lives, null)
  assert.equal(s.round!.status, 'live')
  assert.equal(s.round!.turnParticipantId, null)
  assert.equal(s.round!.livesLeft, null)
  assert.equal(told.length, 0)
})

test('a shared pool runs out and shows the answers', () => {
  const g = game({ lives: 2 }, ['Ann'])
  g.say(0, 'Goldfinger')
  assert.equal(g.state().round!.livesLeft, 2)
  g.say(0, 'Paddington')
  // The same wrong name from two people at once is one mistake.
  g.say(1, 'paddington')
  assert.equal(g.state().round!.livesLeft, 1)
  // And saying one that is already up there is not a mistake at all.
  g.say(1, 'Goldfinger')
  assert.equal(g.state().round!.livesLeft, 1)
  const last = g.say(1, 'Shrek')
  assert.equal(last.complete, false, 'nobody finished the board')
  const s = g.state()
  assert.equal(last.stateVersion, s.stateVersion)
  assert.equal(s.round!.status, 'complete')
  assert.equal(s.round!.outOfLives, true)
  assert.equal(s.round!.board.revealed.filter((r) => r.missed).length, 9)
  // The next round starts with a full set.
  g.begin()
  assert.equal(g.state().round!.livesLeft, 2)
  assert.equal(g.state().round!.outOfLives, false)
})

test('an answer the host counts gives the life back', () => {
  const g = game({ lives: 2 })
  g.say(0, 'Austin Powers')
  assert.equal(g.state().round!.livesLeft, 1)
  rooms.allowGuess(g.id, g.seats[0], 'Austin Powers')
  assert.equal(g.state().round!.livesLeft, 2)
})

test('turns go round the seats and only the holder may guess', () => {
  const g = game({ mode: 'turns' }, ['Ann', 'Bob'])
  assert.equal(turnOf(g), 0)
  assert.throws(() => g.say(1, 'Goldfinger'), /Host’s turn/)
  g.say(0, 'Goldfinger')
  assert.equal(turnOf(g), 1)
  // A duplicate is not a go.
  g.say(1, 'Goldfinger')
  assert.equal(turnOf(g), 1)
  g.say(1, 'Shrek')
  g.say(2, 'Skyfall')
  assert.equal(turnOf(g), 0)
  assert.deepEqual(told, [g.seats[1].id, g.seats[2].id, g.seats[0].id])
  assert.equal(g.state().participants[0].livesLeft, null)
})

test('a retried guess is replayed, not refused for being out of turn', () => {
  const g = game({ mode: 'turns' }, ['Ann'])
  rooms.submitGuess(g.id, g.seats[0], 'same', 'Goldfinger')
  const again = rooms.submitGuess(g.id, g.seats[0], 'same', 'Goldfinger')
  assert.equal(again.replayed, true)
  assert.equal(turnOf(g), 1)
})

test('the next round opens with the next player, and the host is not pinged by their own Start', () => {
  const g = game({ mode: 'turns' }, ['Ann'])
  assert.deepEqual(told, [])
  rooms.giveUp(g.id, g.seats[0])
  g.begin()
  assert.equal(turnOf(g), 1)
  assert.deepEqual(told, [g.seats[1].id])
})

test('a player out of lives is passed over, and the last one out ends the round', () => {
  const g = game({ mode: 'turns', lives: 1 }, ['Ann'])
  g.say(0, 'Shrek')
  assert.deepEqual(g.state().participants.map((p) => p.livesLeft), [0, 1])
  assert.throws(() => g.say(0, 'Skyfall'), /out of lives/)
  g.say(1, 'Goldfinger')
  assert.equal(turnOf(g), 1, 'nobody else is left to pass to')
  g.say(1, 'Shrek')
  assert.equal(g.state().round!.outOfLives, true)
})

test('leaving, being removed and being skipped all move the turn on', () => {
  const g = game({ mode: 'turns', lives: 3 }, ['Ann', 'Bob', 'Cat'])
  g.say(0, 'Goldfinger')
  rooms.leaveRoom(g.seats[1].id)
  assert.equal(turnOf(g), 2)
  rooms.removeParticipant(g.room.id, g.seats[0], g.seats[2].id)
  assert.equal(turnOf(g), 3)
  assert.throws(() => rooms.skipTurn(g.id, g.seats[3]), /Only the host/)
  rooms.skipTurn(g.id, g.seats[0])
  assert.equal(turnOf(g), 0)
  assert.equal(g.state().participants.find((p) => p.displayName === 'Cat')!.livesLeft, 3)
})

test('a name still being looked up has not cost a life yet', async () => {
  for (let i = 0; i < 12; i++) {
    const { id } = sqlite
      .prepare(`INSERT INTO footballers (name, surname, wikipedia_url, nationality) VALUES (?, ?, ?, 'England') RETURNING id`)
      .get(`Gunner ${i}x`, `${i}x`, `https://en.wikipedia.org/wiki/G${i}`) as { id: number }
    sqlite
      .prepare(`INSERT INTO career_statistics (footballer_id, club, division, league, season, league_apps, league_goals, total_apps, total_goals)
                VALUES (?, 'Arsenal', 'Premier League', 'Premier League', '2010-11', ?, 0, ?, 0)`)
      .run(id, 100 + i, 100 + i)
  }
  const { id: roundId } = sqlite
    .prepare(`INSERT INTO tenable_rounds (type, params, metric, title, answer_count) VALUES ('club', '{"club":"Arsenal"}', 'apps', 'Arsenal', 12) RETURNING id`)
    .get() as { id: number }
  const real = globalThis.fetch
  // Wikipedia, answering late and knowing nobody.
  let release = () => {}
  const held = new Promise<void>((r) => { release = r })
  globalThis.fetch = (async () => {
    await held
    return new Response('{"query":{"search":[]}}', { headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  try {
    const g = game({ lives: 1 }, [], roundId)
    assert.equal(g.say(0, 'Zebedee Quux').checking, true)
    assert.equal(g.state().round!.status, 'live')
    assert.equal(g.state().round!.livesLeft, 1)
    release()
    for (let i = 0; i < 200 && g.state().round!.status === 'live'; i++) await new Promise((r) => setTimeout(r, 50))
    assert.equal(g.state().round!.outOfLives, true)
  } finally {
    globalThis.fetch = real
  }
})

test('the turn ping goes to one seat: a guest’s handset or a host’s account', () => {
  const host = registerDevice({ platform: 'ios', token: 'h', displayName: 'Host', userId: hostId })
  const guest = registerDevice({ platform: 'android', token: 'a', displayName: 'Ann' })
  registerDevice({ platform: 'ios', token: 'b', displayName: 'Bob' })
  assert.deepEqual(devicesOf({ userId: hostId, deviceId: null }).map((d) => d.id), [host.id])
  assert.deepEqual(devicesOf({ userId: null, deviceId: guest.id }).map((d) => d.id), [guest.id])
  assert.deepEqual(devicesOf({ userId: null, deviceId: null }), [])
  assert.deepEqual(turnText('Name 10 James Bond films', null), { title: 'It’s your turn', body: 'Name 10 James Bond films' })
})

test('a phone that registers after joining is tied to the seat it is in', async () => {
  const { Hono } = await import('hono')
  const { pushRouter } = await import('../routes/push.ts')
  const { signParticipantToken } = await import('./auth.ts')
  const app = new Hono().route('/push', pushRouter)
  const g = game({ mode: 'turns' }, ['New'])
  const register = async (seat: number, token: string) => {
    const res = await app.request('/push/devices', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await signParticipantToken(g.room.id, g.seats[seat].id)}`,
      },
      body: JSON.stringify({ platform: 'ios', token }),
    })
    assert.equal(res.status, 201)
  }
  await register(0, 'late-host')
  await register(1, 'late-guest')
  const [host, guest] = rooms.participantsOf(g.room.id)
  const reach = (p: typeof host) => devicesOf({ userId: p.user_id, deviceId: p.device_id }).map((d) => d.token)
  assert.ok(reach(host).includes('late-host'))
  assert.deepEqual(reach(guest), ['late-guest'])
})

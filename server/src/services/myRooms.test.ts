import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'

process.env.AUTH_SECRET = 'test-only'
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'my-rooms-test-')), 'db.sqlite')
const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const rooms = await import('./gameRooms.ts')
const push = await import('./push.ts')
const { signParticipantToken, signAccessToken } = await import('./auth.ts')
const { roomsRouter } = await import('../routes/rooms.ts')
const { pushRouter } = await import('../routes/push.ts')
const app = new Hono().route('/rooms', roomsRouter).route('/push', pushRouter)

const user = (email: string) => (sqlite
  .prepare(`INSERT INTO users (email, password_hash, is_admin, display_name) VALUES (?, '', 0, 'Host') RETURNING id`)
  .get(email) as { id: number }).id
const me = user('a@x.test')
const other = user('b@x.test')
const phone = push.registerDevice({ platform: 'ios', token: 'ann', displayName: 'Ann' })
const make = (host: number, rules = {}) => rooms.createRoom({ id: host, displayName: 'Host' }, undefined, false, rules)
const mine = async (body: object, bearer?: string) => {
  const res = await app.request('/rooms/mine', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  })
  assert.equal(res.status, 200)
  return await res.json() as (Awaited<ReturnType<typeof rooms.roomsFor>>[number] & { participantToken: string })[]
}
const post = (path: string, body: object) => app.request(path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

test('a host sees every room they are running, and nobody else’s', async () => {
  const one = make(me)
  const two = make(me, { mode: 'turns' })
  const theirs = make(other)
  const ended = make(me)
  rooms.endRoom(ended.id)
  rooms.joinRoom(two.code, 'Ann', { deviceId: phone.id })
  const films = (sqlite.prepare(`SELECT id FROM tenable_rounds WHERE title = 'Name 10 James Bond films'`).get() as { id: number }).id
  rooms.startRound(two.id, rooms.freezeRound(two.id, films).id)

  const bearer = await signAccessToken({ id: me, is_admin: false })
  const list = await mine({}, bearer)
  assert.deepEqual(list.map((r) => r.code).sort(), [one.code, two.code].sort())
  const turns = list.find((r) => r.code === two.code)!
  assert.deepEqual(turns.players, ['Ann'])
  assert.equal(turns.roundTitle, 'Name 10 James Bond films')
  assert.equal(turns.live && turns.yourTurn && turns.isHost, true)
  // The token handed out opens the room it came with.
  const state = await app.request(`/rooms/${two.code}/state`, { headers: { authorization: `Bearer ${turns.participantToken}` } })
  assert.equal(state.status, 200)

  // The guest by their phone, and by a seat they hold.
  assert.deepEqual((await mine({ deviceSecret: phone.secret })).map((r) => [r.code, r.isHost, r.yourTurn]), [[two.code, false, false]])
  const seat = rooms.joinRoom(theirs.code, 'Nobody').participant
  assert.deepEqual((await mine({ tokens: [await signParticipantToken(theirs.id, seat.id), 'junk'] })).map((r) => r.code), [theirs.code])
  // No proof, no rooms.
  assert.deepEqual(await mine({}), [])
  assert.deepEqual(await mine({ deviceSecret: 'guess' }), [])
})

test('leaving takes a room off the list, and so does being removed', async () => {
  const room = make(other)
  const seat = rooms.joinRoom(room.code, 'Ann', { deviceId: phone.id }).participant
  const has = async () => (await mine({ deviceSecret: phone.secret })).some((r) => r.code === room.code)
  assert.equal(await has(), true)
  rooms.leaveRoom(seat.id)
  assert.equal(await has(), false)
  rooms.joinRoom(room.code, 'Ann', { deviceId: phone.id })
  rooms.removeParticipant(room.id, rooms.participantsOf(room.id)[0], seat.id)
  assert.equal(await has(), false)
})

test('a phone can turn one kind of notification off and keep the rest', async () => {
  const row = () => [push.deviceBySecret(phone.secret)!]
  assert.equal(push.wanting(row(), 'clue').length, 1)
  const res = await post('/push/devices/settings', { secret: phone.secret, group: 'clues', on: false })
  const settings = await res.json() as import('./push.ts').PushSettings
  assert.equal(settings.groups.find((g) => g.key === 'clues')!.on, false)
  assert.equal(settings.groups.filter((g) => !g.on).length, 1)
  for (const kind of ['clue', 'clue-fact', 'initials'] as const) assert.equal(push.wanting(row(), kind).length, 0)
  assert.equal(push.wanting(row(), 'turn').length, 1)
  await post('/push/devices/settings', { secret: phone.secret, group: 'clues', on: true })
  assert.equal(push.wanting(row(), 'clue').length, 1)

  await post('/push/devices/settings', { secret: phone.secret, muted: true })
  assert.deepEqual(push.devicesOf({ userId: null, deviceId: phone.id }), [])
  assert.equal((await post('/push/devices/settings', { secret: 'guess' })).status, 404)
  assert.equal((await post('/push/devices/settings', { secret: phone.secret, group: 'nope', on: true })).status, 400)
})

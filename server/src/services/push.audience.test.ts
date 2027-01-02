import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'audience-test-')), 'db.sqlite')
const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const rooms = await import('./gameRooms.ts')
const { registerDevice, roomAudience, inviteAudience, hostActor } = await import('./push.ts')

function account(name: string) {
  const { id } = sqlite
    .prepare(`INSERT INTO users (email, password_hash, is_admin, display_name) VALUES (?, '', 0, ?) RETURNING id`)
    .get(`${name}@x.test`, name) as { id: number }
  registerDevice({ platform: 'ios', token: name, displayName: name, userId: id })
  return id
}
const joe = account('joe')
const zed = account('zed')
const phone = (name: string) => registerDevice({ platform: 'android', token: name, displayName: name }).id
const [ann, bob, cat, stranger] = ['ann', 'bob', 'cat', 'stranger'].map(phone)
const open = (host: number, name: string) => rooms.createRoom({ id: host, displayName: name }, undefined, false)
const join_ = (code: string, name: string, deviceId: number | null) => rooms.joinRoom(code, name, { deviceId }).participant
const names = (devices: { token: string }[]) => devices.map((d) => d.token).sort()

const first = open(joe, 'joe')
join_(first.code, 'ann', ann)
const bobSeat = join_(first.code, 'bob', bob)
const catSeat = join_(first.code, 'cat', cat)
const theirs = open(zed, 'zed')
join_(theirs.code, 'stranger', stranger)

test('a game’s pings go to the people in it, and not to the one who caused them', () => {
  assert.deepEqual(names(roomAudience(first.code, hostActor(joe))), ['ann', 'bob', 'cat'])
  assert.deepEqual(names(roomAudience(first.code, { userId: null, deviceId: ann })), ['bob', 'cat', 'joe'])
  assert.deepEqual(names(roomAudience(theirs.code, hostActor(zed))), ['stranger'])
})

test('a new game is announced to people the host has played with, and to no stranger', () => {
  open(joe, 'joe')
  assert.deepEqual(names(inviteAudience(joe)), ['ann', 'bob', 'cat'])
  // Somebody's first ever game has nobody to tell.
  assert.deepEqual(inviteAudience(account('newcomer')), [])
})

test('leaving ends a game’s pings but not the friendship; being removed ends both', () => {
  rooms.leaveRoom(bobSeat.id)
  rooms.removeParticipant(first.id, rooms.participantsOf(first.id)[0], catSeat.id)
  assert.deepEqual(names(roomAudience(first.code, hostActor(joe))), ['ann'])
  assert.deepEqual(names(inviteAudience(joe)), ['ann', 'bob'])
})

test('having played in somebody else’s game counts, both ways', () => {
  rooms.joinRoom(theirs.code, 'joe', { userId: joe })
  assert.deepEqual(names(inviteAudience(joe)), ['ann', 'bob', 'stranger', 'zed'])
  assert.deepEqual(names(inviteAudience(zed)), ['joe', 'stranger'])
})

test('old seats are matched to a phone by name only when the name is one phone’s', () => {
  const dan = phone('Dan')
  phone('Sam')
  registerDevice({ platform: 'ios', token: 'sam-2', displayName: 'sam' })
  const a = join_(first.code, 'dan ', null)
  const b = join_(first.code, 'Sam', null)
  sqlite.exec(readFileSync(new URL('../db/migrations/0152_seats_find_their_phones.sql', import.meta.url), 'utf8'))
  const device = (id: number) => rooms.participantsOf(first.id).find((p) => p.id === id)!.device_id
  assert.equal(device(a.id), dan)
  assert.equal(device(b.id), null)
})

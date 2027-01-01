import { test } from 'node:test'
import assert from 'node:assert/strict'
import { waitForRoomChange, wakeRoom, waitersFor, MAX_HOLD_MS } from './roomWaiters.ts'

// Held requests, which without LiveKit are the whole transport. The failure
// these guard against is silence: a waiter nobody wakes looks exactly like a
// quiet room, and the client sits there for the full hold with a board that
// has already moved on.

test('a waiter is released when its room changes', async () => {
  const held = waitForRoomChange(1)
  assert.equal(waitersFor(1), 1)
  wakeRoom(1)
  await held
  assert.equal(waitersFor(1), 0, 'the waiter must not be left in the map')
})

test('everybody holding on one room goes at once', async () => {
  // Four players, one guess. All four have to be told, and a notifier that
  // releases the first and forgets the rest is the worst kind of wrong --
  // three phones frozen and one live.
  const all = [waitForRoomChange(2), waitForRoomChange(2), waitForRoomChange(2), waitForRoomChange(2)]
  assert.equal(waitersFor(2), 4)
  wakeRoom(2)
  await Promise.all(all)
  assert.equal(waitersFor(2), 0)
})

test('another room changing releases nobody', async () => {
  const held = waitForRoomChange(3)
  wakeRoom(4)
  assert.equal(waitersFor(3), 1, 'room 4 is not room 3')
  wakeRoom(3)
  await held
})

/**
 * Keeps the event loop alive for the duration of a test.
 *
 * The hold's own timer is deliberately unref'd -- a held request must never
 * delay a shutdown, and every deploy is a shutdown -- so in production the
 * open socket is what keeps the process up. A test has no socket, so it
 * provides its own or node exits out from under the wait.
 */
function awake(ms: number): () => void {
  const t = setTimeout(() => {}, ms)
  return () => clearTimeout(t)
}

test('a hold that nothing wakes still ends', async () => {
  // The backstop. If a wake-up is ever missed -- a write that forgets to
  // bump, a restart on the other side -- the client finds out in seconds
  // rather than hanging on a socket for ever.
  const stop = awake(5_000)
  const t = Date.now()
  await waitForRoomChange(5, 30)
  assert.ok(Date.now() - t >= 25, 'it waited')
  assert.equal(waitersFor(5), 0)
  stop()
})

test('the hold is capped however long it is asked for', async () => {
  // A client asking to be held for an hour would outlive the proxy in front
  // of the server and learn nothing; the cap is what keeps the request
  // inside every timeout between here and the phone.
  const stop = awake(5_000)
  const t = Date.now()
  const held = waitForRoomChange(6, 60 * 60 * 1000)
  assert.equal(waitersFor(6), 1)
  wakeRoom(6)
  await held
  assert.ok(Date.now() - t < MAX_HOLD_MS, 'woken, not waited out')
  stop()
})

test('waking a room nobody is holding is not an error', () => {
  // The common case by far: most writes happen with no request in flight.
  assert.doesNotThrow(() => wakeRoom(999))
})

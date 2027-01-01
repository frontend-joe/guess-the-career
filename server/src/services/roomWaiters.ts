// Requests held open until their room changes.
//
// Without LiveKit there is no data channel, so polling is the whole
// transport — and a poll is a bad one. At 1.5 seconds it ships a 7.9KB
// snapshot twenty times a minute per player to say "nothing happened", and
// still leaves every chip up to a second and a half late. One room of four
// for an hour is 75MB of identical JSON.
//
// A held request fixes both ends of that at once: the answer arrives the
// instant the room changes, and no answer is sent at all while it does not.
//
// THIS IS IN MEMORY, AND THAT IS A CONSTRAINT ON DEPLOYMENT, not a shortcut.
// A waiter lives in the process that is holding its socket, so a second
// server instance would hold waiters this one can never wake: half a room
// would update and the other half would sit on the fallback poll. One
// instance is what Railway runs today. The day that changes this needs a
// shared channel -- Redis pub/sub or Postgres LISTEN -- and the failure it
// would otherwise have is quiet, which is the reason this paragraph is here.
//
// Losing waiters on restart is correct and costs nothing: a dropped request
// is a poll the client reissues, and it reissues it against a version the
// new process reads from SQLite.

interface Waiter {
  resolve: () => void
  timer: ReturnType<typeof setTimeout>
}

const waiting = new Map<number, Set<Waiter>>()

/**
 * The longest a request may be held.
 *
 * Under every idle timeout between here and the phone -- Railway's proxy and
 * URLSession's own -- and short enough that a client whose wake-up was lost
 * finds out in under half a minute rather than hanging for ever.
 */
export const MAX_HOLD_MS = 25_000

/**
 * Resolves when the room changes, or when the hold runs out. It does not say
 * which: the caller re-reads the room either way, and a version that has not
 * moved is a perfectly good answer to send.
 */
export function waitForRoomChange(roomId: number, timeoutMs = MAX_HOLD_MS): Promise<void> {
  return new Promise((resolve) => {
    let set = waiting.get(roomId)
    if (!set) {
      set = new Set()
      waiting.set(roomId, set)
    }
    const waiter: Waiter = {
      resolve: () => {
        clearTimeout(waiter.timer)
        set.delete(waiter)
        if (set.size === 0) waiting.delete(roomId)
        resolve()
      },
      // Unref'd so a room full of held requests never keeps the process alive
      // through a shutdown.
      timer: setTimeout(() => {
        set.delete(waiter)
        if (set.size === 0) waiting.delete(roomId)
        resolve()
      }, Math.min(timeoutMs, MAX_HOLD_MS)).unref(),
    }
    set.add(waiter)
  })
}

/**
 * Let everyone holding on this room go.
 *
 * Called from bumpVersion rather than from the handful of places that used
 * to broadcast, because every one of the twenty-one writes that moves
 * state_version is a change somebody is waiting for, and a notifier that
 * covers some of them is worse than none: the gaps look like a dead room.
 */
export function wakeRoom(roomId: number): void {
  const set = waiting.get(roomId)
  if (!set) return
  // Copied before resolving: resolve() mutates the set it is iterating.
  for (const waiter of [...set]) waiter.resolve()
}

/** For tests, and for anything that wants to know whether anyone is held. */
export function waitersFor(roomId: number): number {
  return waiting.get(roomId)?.size ?? 0
}

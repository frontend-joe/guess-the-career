import { setPriority } from 'node:os'
import { setImmediate as breathe } from 'node:timers/promises'
import { countRound, nextDue } from '../services/roundBirthYears.ts'
import { saveTotalsForThisProcess } from '../services/tenable.ts'

// The process roundBirthYears.ts starts. Works through every round that is
// due, then stops.

// Somebody's game comes first.
try { setPriority(15) } catch { /* not allowed here, and not worth failing over */ }
// The server has gone, and the next one will start its own.
process.on('disconnect', () => process.exit(0))

saveTotalsForThisProcess()

let n = 0
for (let round = nextDue(); round; round = nextDue()) {
  countRound(round)
  n++
  // A gap for 'disconnect' to be heard in.
  await breathe()
}
console.log(`[birth-years] counted ${n} rounds`)
process.exit(0)

import { watchRoundBirthYears } from './services/roundBirthYears.ts'
import { watchRosterFreshness } from './services/rosterRefresh.ts'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { runMigrations, reportDatabase, databaseInfo } from './db/client.ts'
import { footballersRouter } from './routes/footballers.ts'
import { daysRouter } from './routes/days.ts'
import { adminRouter } from './routes/admin.ts'
import { managersRouter } from './routes/managers.ts'
import { managerDaysRouter } from './routes/manager-days.ts'
import { clubsRouter } from './routes/clubs.ts'
import { appMetaRouter } from './routes/app-meta.ts'
import { guessHisClubsRouter } from './routes/guess-his-clubs.ts'
import { clubsInCommonRouter } from './routes/clubs-in-common.ts'
import { whoScoredMoreRouter } from './routes/who-scored-more.ts'
import { wsmLeaderboardRouter } from './routes/wsm-leaderboard.ts'
import { whoPlayedMoreRouter } from './routes/who-played-more.ts'
import { wpmLeaderboardRouter } from './routes/wpm-leaderboard.ts'
import { xiMatchesRouter } from './routes/xi-matches.ts'
import { guessTheXiRouter } from './routes/guess-the-xi.ts'
import { xiLeaderboardRouter } from './routes/xi-leaderboard.ts'
import { knowYourClubRouter } from './routes/know-your-club.ts'
import { xiScheduleRouter } from './routes/xi-schedule.ts'
import { twoClubsRouter } from './routes/two-clubs.ts'
import { threeClubsRouter } from './routes/three-clubs.ts'
import { competitionsRouter } from './routes/competitions.ts'
import { topScorersScheduleRouter } from './routes/top-scorers-schedule.ts'
import { topScorersLeaderboardRouter } from './routes/top-scorers-leaderboard.ts'
import { positionKnowledgeRouter } from './routes/position-knowledge.ts'
import { sopScheduleRouter } from './routes/sop-schedule.ts'
import { sopLeaderboardRouter } from './routes/sop-leaderboard.ts'
import { goalRatiosRouter } from './routes/goal-ratios.ts'
import { centurionsRouter } from './routes/centurions.ts'
import { kitGameRouter } from './routes/kit-game.ts'
import { honorGameRouter } from './routes/honor-game.ts'
import { ballonDorsRouter } from './routes/ballon-dors.ts'
import { ballonDorScheduleRouter } from './routes/ballon-dor-schedule.ts'
import { worldCupSquadsRouter } from './routes/world-cup-squads.ts'
import { worldCupScheduleRouter } from './routes/world-cup-schedule.ts'
import { nationalsRouter } from './routes/nationals.ts'
import { onlyPlayerRouter } from './routes/only-player.ts'
import { tenableRouter } from './routes/tenable.ts'
import { foreignersRouter } from './routes/foreigners.ts'
import { serieARouter } from './routes/serie-a.ts'
import { laLigaRouter } from './routes/la-liga.ts'
import { bundesligaRouter } from './routes/bundesliga.ts'
import { ligue1Router } from './routes/ligue-1.ts'
import { dualNationalityRouter } from './routes/dual-nationality.ts'
import { footballFamiliesRouter } from './routes/football-families.ts'
import { bookendsRouter } from './routes/bookends.ts'
import { uncappedRouter } from './routes/uncapped-players.ts'
import { clubLegendsRouter } from './routes/club-legends.ts'
import { randomListsRouter } from './routes/random-lists.ts'
import { clubMarksmanRouter } from './routes/club-marksman.ts'
import { internationalLegendsRouter } from './routes/international-legends.ts'
import { internationalMarksmanRouter } from './routes/international-marksman.ts'
import { clubForeignersRouter } from './routes/club-foreigners.ts'
import { transfersRouter } from './routes/transfers.ts'
import { transferHistoryRouter } from './routes/transfer-history.ts'
import { recordSigningsRouter } from './routes/record-signings.ts'
import { recordSalesRouter } from './routes/record-sales.ts'
import { authRouter } from './routes/auth.ts'
import { progressRouter } from './routes/progress.ts'
import { settingsRouter } from './routes/settings.ts'
import { usersRouter } from './routes/users.ts'
import { roomsRouter } from './routes/rooms.ts'
import { pushRouter } from './routes/push.ts'
import { demoVideoRouter } from './routes/demoVideo.ts'
import { pushConfigured, pushKeyError, pushMissing } from './services/push.ts'
import { livekitMissing } from './services/livekit.ts'
import { bootstrapAdmin } from './services/auth.ts'
import { clearLookupCooldowns, repairNearMissRanks } from './services/gameRooms.ts'

runMigrations()
reportDatabase()
clearLookupCooldowns()
repairNearMissRanks()
await bootstrapAdmin()

import { markResponses, MARKER_HEADER } from './services/serverMarker.ts'

const app = new Hono()

app.use('*', logger())
// Mark every response as ours, so a client can tell our 404 from the edge's
// while we are mid-deploy. See services/serverMarker.ts — it is the reason a
// deploy no longer throws everybody out of a live game.
app.use('*', markResponses)

// credentials:true so the httpOnly session cookie is sent/accepted. Falls back
// to reflecting the request origin when CLIENT_URL isn't set (dev/proxy).
//
// The demo-video token route is the one exception: it is deliberately
// origin-agnostic, because the whole point of it is to be called from apps that
// are not this one. It carries no cookie and no session — the request is
// unauthenticated, rate limited per IP, and the token it mints only ever opens
// a `demo-` room — so reflecting whatever origin asked gives away nothing that
// a curl from a terminal would not already have.
app.use('*', cors({
  origin: (origin, c) =>
    c.req.path.startsWith('/api/demo-video/') ? (origin || '*') : (process.env.CLIENT_URL ?? origin),
  credentials: true,
  // A browser cannot read a response header it has not been handed, and the
  // marker above is no use to the web client unless it can.
  exposeHeaders: [MARKER_HEADER],
}))

app.route('/api/settings', settingsRouter)
app.route('/api/footballers', footballersRouter)
app.route('/api/days', daysRouter)
app.route('/api/admin', adminRouter)
app.route('/api/managers', managersRouter)
app.route('/api/manager-days', managerDaysRouter)
app.route('/api/clubs', clubsRouter)
app.route('/api/app-meta', appMetaRouter)
app.route('/api/guess-his-clubs', guessHisClubsRouter)
app.route('/api/clubs-in-common', clubsInCommonRouter)
app.route('/api/who-scored-more', whoScoredMoreRouter)
app.route('/api/wsm-leaderboard', wsmLeaderboardRouter)
app.route('/api/who-played-more', whoPlayedMoreRouter)
app.route('/api/wpm-leaderboard', wpmLeaderboardRouter)
app.route('/api/xi-matches', xiMatchesRouter)
app.route('/api/guess-the-xi', guessTheXiRouter)
app.route('/api/xi-leaderboard', xiLeaderboardRouter)
app.route('/api/know-your-club', knowYourClubRouter)
app.route('/api/xi-schedule', xiScheduleRouter)
app.route('/api/two-clubs', twoClubsRouter)
app.route('/api/three-clubs', threeClubsRouter)
app.route('/api/competitions', competitionsRouter)
app.route('/api/top-scorers-schedule', topScorersScheduleRouter)
app.route('/api/top-scorers-leaderboard', topScorersLeaderboardRouter)
app.route('/api/position-knowledge', positionKnowledgeRouter)
app.route('/api/sop-schedule', sopScheduleRouter)
app.route('/api/sop-leaderboard', sopLeaderboardRouter)
app.route('/api/goal-ratios', goalRatiosRouter)
app.route('/api/centurions', centurionsRouter)
app.route('/api/kit-game', kitGameRouter)
app.route('/api/honor-game', honorGameRouter)
app.route('/api/ballon-dors', ballonDorsRouter)
app.route('/api/ballon-dor-schedule', ballonDorScheduleRouter)
app.route('/api/world-cup-squads', worldCupSquadsRouter)
app.route('/api/world-cup-schedule', worldCupScheduleRouter)
app.route('/api/nationals', nationalsRouter)
app.route('/api/only-player', onlyPlayerRouter)
app.route('/api/tenable', tenableRouter)
app.route('/api/foreigners', foreignersRouter)
app.route('/api/serie-a', serieARouter)
app.route('/api/la-liga', laLigaRouter)
app.route('/api/bundesliga', bundesligaRouter)
app.route('/api/ligue-1', ligue1Router)
app.route('/api/dual-nationality', dualNationalityRouter)
app.route('/api/football-families', footballFamiliesRouter)
app.route('/api/bookends', bookendsRouter)
app.route('/api/uncapped-players', uncappedRouter)
app.route('/api/club-legends', clubLegendsRouter)
app.route('/api/random-lists', randomListsRouter)
app.route('/api/club-marksman', clubMarksmanRouter)
app.route('/api/international-legends', internationalLegendsRouter)
app.route('/api/international-marksman', internationalMarksmanRouter)
app.route('/api/club-foreigners', clubForeignersRouter)
app.route('/api/transfers', transfersRouter)
app.route('/api/transfer-history', transferHistoryRouter)
app.route('/api/record-signings', recordSigningsRouter)
app.route('/api/record-sales', recordSalesRouter)
app.route('/api/auth', authRouter)
app.route('/api/progress', progressRouter)
app.route('/api/users', usersRouter)
app.route('/api/rooms', roomsRouter)
app.route('/api/push', pushRouter)
app.route('/api/demo-video', demoVideoRouter)

// redeploy trigger: 2026-07-06c
// `db` is here so a detached volume is visible from outside the container:
// a sudden drop in footballers, or existedAtBoot false, means the wrong file.
app.get('/api/health', (c) => {
  const { path: _path, ...db } = databaseInfo()
  // Whether video is wired up, as a plain boolean. Three environment
  // variables set in a dashboard are otherwise invisible until someone starts
  // a game and finds there is no call — and the only other way to ask is from
  // inside a room you have already joined.
  const missing = livekitMissing()
  // Which commit is actually serving. Railway sets this on every deploy, and
  // without it "is my fix live yet?" is unanswerable from outside — which is
  // exactly the question that matters after pushing a server-side fix.
  const commit = process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null
  // Same question for notifications, and the same reason: a missing Apple key
  // or Firebase service account is invisible until a game starts and nobody's
  // phone buzzes.
  const pushGaps = pushMissing()
  // And the third state, which is neither of those: a key that is set and is
  // not a key. `push: true` reported a healthy push layer for three weeks
  // while every iOS send failed on a PEM a dashboard field had flattened.
  // The message describes the shape of a private key, never its contents.
  const keyError = pushKeyError()
  return c.json({
    ok: true,
    commit,
    db,
    video: missing.length === 0,
    videoMissing: missing,
    push: pushConfigured() && keyError == null,
    pushMissing: pushGaps,
    pushKeyError: keyError,
  })
})

// A rejection nobody caught kills the process by default, and this server
// deliberately runs things detached from any request — the LiveKit broadcast,
// the background name lookup. One slip in either used to end as a 502 on a
// guess somebody was in the middle of making.
//
// Logged loudly rather than swallowed quietly: staying up is the point, not
// pretending nothing happened.
process.on('unhandledRejection', (reason) => {
  console.error('[fatal-guard] unhandled rejection:', reason)
})
process.on('uncaughtException', (err) => {
  console.error('[fatal-guard] uncaught exception:', err)
})

// The roster goes stale every time a transfer window shuts. See rosterRefresh.
watchRosterFreshness()
// And so does how young each round's answers are. See roundBirthYears.
watchRoundBirthYears()

const port = parseInt(process.env.PORT ?? '3001')
console.log(`Server running on http://localhost:${port}`)

serve({ fetch: app.fetch, port })

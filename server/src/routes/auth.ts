import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { users } from '../db/schema.ts'
import {
  hashPassword,
  verifyPassword,
  setSessionCookie,
  clearSessionCookie,
  getCurrentUser,
  issueTokenPair,
  rotateRefreshToken,
  revokeRefreshToken,
  linkOrCreateUser,
} from '../services/auth.ts'
import { verifyIdToken, OAuthError } from '../services/oauth.ts'

export const authRouter = new Hono()

const credsSchema = z.object({
  email: z.string().email().transform((e) => e.trim().toLowerCase()),
  password: z.string().min(8).max(200),
})

// A name to show on a video tile, defaulted from the email so nobody is ever
// nameless. Matches the backfill in migration 0085.
function defaultDisplayName(email: string): string {
  return email.split('@')[0].slice(0, 30)
}

// POST /api/auth/signup
authRouter.post('/signup', zValidator('json', credsSchema), async (c) => {
  const { email, password } = c.req.valid('json')

  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
  if (existing) return c.json({ error: 'An account with that email already exists.' }, 409)

  const [created] = await db
    .insert(users)
    .values({
      email,
      password_hash: hashPassword(password),
      is_admin: false,
      display_name: defaultDisplayName(email),
    })
    .returning({
      id: users.id,
      email: users.email,
      is_admin: users.is_admin,
      display_name: users.display_name,
    })

  await setSessionCookie(c, created)
  return c.json(created, 201)
})

// POST /api/auth/login
authRouter.post('/login', zValidator('json', credsSchema), async (c) => {
  const { email, password } = c.req.valid('json')
  const [user] = await db
    .select({ id: users.id, email: users.email, is_admin: users.is_admin, password_hash: users.password_hash })
    .from(users)
    .where(eq(users.email, email))
    .limit(1)

  if (!user || !verifyPassword(password, user.password_hash)) {
    return c.json({ error: 'Invalid email or password.' }, 401)
  }

  await setSessionCookie(c, user)
  return c.json({ id: user.id, email: user.email, is_admin: user.is_admin })
})

// POST /api/auth/logout
authRouter.post('/logout', (c) => {
  clearSessionCookie(c)
  return c.json({ ok: true })
})

// GET /api/auth/me
authRouter.get('/me', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  return c.json(user)
})

// PATCH /api/auth/me — the name shown on a video tile.
authRouter.patch(
  '/me',
  zValidator('json', z.object({ displayName: z.string().trim().min(1).max(30) })),
  async (c) => {
    const user = await getCurrentUser(c)
    if (!user) return c.json({ error: 'Not authenticated' }, 401)
    const { displayName } = c.req.valid('json')
    await db.update(users).set({ display_name: displayName }).where(eq(users.id, user.id))
    return c.json({ ...user, display_name: displayName })
  },
)

// ── Bearer tokens for the native apps ───────────────────────────────────────
// The web client keeps using the cookie; these exist because a Swift/Kotlin
// client talks to Railway directly and has no cookie jar worth relying on.

const deviceSchema = z.object({
  deviceLabel: z.string().max(100).optional(),
  platform: z.enum(['ios', 'android', 'web']).optional(),
})

// POST /api/auth/token — log in and get an access + refresh pair.
authRouter.post('/token', zValidator('json', credsSchema.merge(deviceSchema)), async (c) => {
  const { email, password, deviceLabel, platform } = c.req.valid('json')
  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      is_admin: users.is_admin,
      display_name: users.display_name,
      avatar_url: users.avatar_url,
      password_hash: users.password_hash,
    })
    .from(users)
    .where(eq(users.email, email))
    .limit(1)

  if (!user || !verifyPassword(password, user.password_hash)) {
    return c.json({ error: 'Invalid email or password.' }, 401)
  }

  const tokens = await issueTokenPair(user, { deviceLabel, platform })
  const { password_hash: _ignored, ...safe } = user
  return c.json({ ...tokens, user: safe })
})

// POST /api/auth/token/refresh — spend a refresh token for a new pair.
authRouter.post(
  '/token/refresh',
  zValidator('json', z.object({ refreshToken: z.string().min(1) })),
  async (c) => {
    const tokens = await rotateRefreshToken(c.req.valid('json').refreshToken)
    if (!tokens) return c.json({ error: 'Invalid or expired refresh token.' }, 401)
    return c.json(tokens)
  },
)

// POST /api/auth/oauth — sign in with Google or Apple and get the same pair.
//
// Deliberately the same answer as POST /token: an access token and a refresh
// token, identical in shape and handled by identical client code. OAuth
// replaces only the FIRST step of signing in — proving who you are — and
// everything after it, the hour-long access token and the rotating refresh
// token, is the session layer that already exists. A provider-specific session
// would be a second implementation of the thing hardest to get right.
//
// The client sends the ID token it got from the provider and nothing else that
// is believed. No email, no subject, no name: see services/oauth.ts.
authRouter.post(
  '/oauth',
  zValidator(
    'json',
    z.object({
      provider: z.enum(['google', 'apple']),
      idToken: z.string().min(1),
      // Echoed back by the provider inside the signed token, so a token lifted
      // from one sign-in cannot be replayed at another. Optional because not
      // every native flow carries one.
      nonce: z.string().min(1).max(200).optional(),
      // Apple sends the person's name ONCE, on the very first authorization,
      // outside the token — so the client is the only thing that ever sees it
      // and this is the only chance to record it. Used only to fill a display
      // name that is otherwise a mangled email, never to decide who anybody is.
      displayName: z.string().trim().min(1).max(30).optional(),
    }).merge(deviceSchema),
  ),
  async (c) => {
    const { provider, idToken, nonce, displayName, deviceLabel, platform } = c.req.valid('json')
    try {
      const identity = await verifyIdToken(provider, idToken, { expectedNonce: nonce ?? null })
      const user = await linkOrCreateUser(identity)

      // Only to fill a blank, and only from the first sign-in that carries
      // one. Overwriting a name somebody chose with the one on their Apple
      // account would rename them in the middle of a game.
      if (displayName && !user.display_name) {
        await db.update(users).set({ display_name: displayName }).where(eq(users.id, user.id))
        user.display_name = displayName
      }

      const tokens = await issueTokenPair(user, { deviceLabel, platform })
      return c.json({
        ...tokens,
        user: {
          id: user.id,
          email: user.email,
          is_admin: user.is_admin,
          display_name: user.display_name,
        },
      })
    } catch (err) {
      if (err instanceof OAuthError) return c.json({ error: err.message }, err.status as 401 | 503)
      console.error('oauth: sign-in failed', err)
      return c.json({ error: 'Could not complete that sign-in.' }, 500)
    }
  },
)

// POST /api/auth/token/revoke — sign this device out.
authRouter.post(
  '/token/revoke',
  zValidator('json', z.object({ refreshToken: z.string().min(1) })),
  async (c) => {
    await revokeRefreshToken(c.req.valid('json').refreshToken)
    return c.json({ ok: true })
  },
)

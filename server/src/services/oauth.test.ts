import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, createSign, randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// What this file is actually protecting.
//
// An ID token is the entire proof of who somebody is. Everything downstream —
// the account, the games, the admin flag — is handed out on the strength of
// these checks, and a client is free to send any bytes it likes. So the tests
// that matter are the ones that send a token that is ALMOST right.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'oauth-test-')), 'db.sqlite')
process.env.GOOGLE_CLIENT_IDS = 'ios.apps.googleusercontent.com,android.apps.googleusercontent.com'
process.env.APPLE_CLIENT_IDS = 'com.guessthelist.GuessTheList'

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { verifyIdToken, OAuthError, audiences } = await import('./oauth.ts')
const { linkOrCreateUser } = await import('./auth.ts')

// A key that is Google's, as far as these tests are concerned, and a second
// one that is nobody's — the forger's.
const real = generateKeyPairSync('rsa', { modulusLength: 2048 })
const forged = generateKeyPairSync('rsa', { modulusLength: 2048 })
const KID = 'test-key-1'

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')

function mint(
  claims: Record<string, unknown>,
  opts: { key?: typeof real; alg?: string; kid?: string | null } = {},
): string {
  const header: Record<string, unknown> = { alg: opts.alg ?? 'RS256', typ: 'JWT' }
  if (opts.kid !== null) header.kid = opts.kid ?? KID
  const input = `${b64(header)}.${b64(claims)}`
  const signer = createSign('sha256')
  signer.update(input)
  return `${input}.${signer.sign((opts.key ?? real).privateKey).toString('base64url')}`
}

function googleClaims(over: Record<string, unknown> = {}) {
  const nowSec = Math.floor(Date.now() / 1000)
  return {
    iss: 'https://accounts.google.com',
    aud: 'ios.apps.googleusercontent.com',
    sub: '1234567890',
    email: 'joe@example.com',
    email_verified: true,
    iat: nowSec,
    exp: nowSec + 3600,
    ...over,
  }
}

// Stand in for the providers' key endpoints. Nothing in these tests reaches
// the network; a test that silently did would pass or fail on Google's uptime.
const realFetch = globalThis.fetch
before(() => {
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === 'string' ? url : url.toString()
    if (href.includes('googleapis.com') || href.includes('appleid.apple.com')) {
      return new Response(
        JSON.stringify({ keys: [{ ...real.publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    throw new Error(`unexpected fetch: ${href}`)
  }) as typeof fetch
})
after(() => { globalThis.fetch = realFetch })

// OAuthError arrives through a dynamic import, so the binding is a value and
// the type has to be spelled off it.
type Refusal = InstanceType<typeof OAuthError>

async function refusal(fn: () => Promise<unknown>): Promise<Refusal> {
  try {
    await fn()
  } catch (err) {
    assert.ok(err instanceof OAuthError, `expected an OAuthError, got ${err}`)
    return err
  }
  assert.fail('expected the token to be refused, and it was accepted')
}

// ── The happy path ──────────────────────────────────────────────────────────

test('a well-formed Google token yields the subject and the email', async () => {
  const identity = await verifyIdToken('google', mint(googleClaims()))
  assert.equal(identity.provider, 'google')
  assert.equal(identity.subject, '1234567890')
  assert.equal(identity.email, 'joe@example.com')
  assert.equal(identity.emailVerified, true)
})

test('the second issuer spelling Google uses is accepted', async () => {
  const identity = await verifyIdToken('google', mint(googleClaims({ iss: 'accounts.google.com' })))
  assert.equal(identity.subject, '1234567890')
})

test('an email is lower-cased and trimmed, so one person is one account', async () => {
  // Otherwise "Joe@Example.com" and "joe@example.com" are two users, and the
  // linking rule in linkOrCreateUser never fires for the second.
  const identity = await verifyIdToken('google', mint(googleClaims({ email: '  Joe@Example.COM ' })))
  assert.equal(identity.email, 'joe@example.com')
})

test("Apple's string email_verified counts, and so does Google's boolean", async () => {
  // Apple has historically sent the STRING "true". Read as a boolean it is
  // truthy by accident; compared with === it is false, and every Apple user
  // would silently take a brand new account instead of their own.
  const apple = (v: unknown) => mint({
    iss: 'https://appleid.apple.com',
    aud: 'com.guessthelist.GuessTheList',
    sub: 'apple-sub-1',
    email: 'joe@privaterelay.appleid.com',
    email_verified: v,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })
  assert.equal((await verifyIdToken('apple', apple('true'))).emailVerified, true)
  assert.equal((await verifyIdToken('apple', apple(true))).emailVerified, true)
  // Anything else is false, including absent. Defaulting this to true would
  // make the account-matching rule bypassable by omission.
  assert.equal((await verifyIdToken('apple', apple('false'))).emailVerified, false)
  assert.equal((await verifyIdToken('apple', apple(undefined))).emailVerified, false)
})

// ── The forgeries ───────────────────────────────────────────────────────────

test('a token signed by the wrong key is refused', async () => {
  await refusal(() => verifyIdToken('google', mint(googleClaims(), { key: forged })))
})

test('alg: none is refused, and so is a swap to HS256', async () => {
  // The two classic JWT forgeries, and both begin with trusting the header's
  // own account of how it was signed.
  await refusal(() => verifyIdToken('google', mint(googleClaims(), { alg: 'none' })))
  await refusal(() => verifyIdToken('google', mint(googleClaims(), { alg: 'HS256' })))
})

test('a token minted for another app is refused', async () => {
  // Real, signed by Google, and not for us. Without the audience check,
  // anybody with any Google app could mint a sign-in to this one.
  await refusal(() => verifyIdToken('google', mint(googleClaims({ aud: 'someone-else.apps.googleusercontent.com' }))))
})

test('a token from another issuer is refused even when the signature checks out', async () => {
  await refusal(() => verifyIdToken('google', mint(googleClaims({ iss: 'https://evil.example.com' }))))
})

test('an expired token is refused', async () => {
  const past = Math.floor(Date.now() / 1000) - 10
  await refusal(() => verifyIdToken('google', mint(googleClaims({ exp: past }))))
})

test('a token dated in the future beyond the clock slack is refused', async () => {
  const far = Math.floor(Date.now() / 1000) + 600
  await refusal(() => verifyIdToken('google', mint(googleClaims({ iat: far }))))
})

test('a malformed token is refused rather than throwing something else', async () => {
  await refusal(() => verifyIdToken('google', 'not-a-jwt'))
  await refusal(() => verifyIdToken('google', 'a.b.c'))
})

test('a token with no kid is refused', async () => {
  await refusal(() => verifyIdToken('google', mint(googleClaims(), { kid: null })))
})

test('a nonce that does not match is refused', async () => {
  const nonce = randomUUID()
  const token = mint(googleClaims({ nonce }))
  // The matching one is fine...
  assert.equal((await verifyIdToken('google', token, { expectedNonce: nonce })).subject, '1234567890')
  // ...and a token replayed into a different sign-in is not.
  await refusal(() => verifyIdToken('google', token, { expectedNonce: randomUUID() }))
  // A token carrying NO nonce cannot satisfy one that was asked for.
  await refusal(() => verifyIdToken('google', mint(googleClaims()), { expectedNonce: nonce }))
})

test('an unconfigured provider refuses rather than accepting any audience', async () => {
  const saved = process.env.GOOGLE_CLIENT_IDS
  process.env.GOOGLE_CLIENT_IDS = ''
  try {
    assert.deepEqual(audiences('google'), [])
    const err = await refusal(() => verifyIdToken('google', mint(googleClaims())))
    assert.equal(err.status, 503)
  } finally {
    process.env.GOOGLE_CLIENT_IDS = saved
  }
})

// ── Turning an identity into a user ─────────────────────────────────────────

test('the same subject twice is the same user', async () => {
  const identity = { provider: 'google', subject: 'sub-repeat', email: 'repeat@example.com', emailVerified: true }
  const first = await linkOrCreateUser(identity)
  const second = await linkOrCreateUser(identity)
  assert.equal(first.id, second.id)
})

test('a verified email links to the account that already has it', async () => {
  // Someone who signed up with a password and later taps Sign in with Google
  // keeps their games, their name and their admin flag.
  const { id } = sqlite
    .prepare(
      `INSERT INTO users (email, password_hash, is_admin, display_name)
       VALUES ('linker@example.com', 'x:y', 1, 'Linker') RETURNING id`,
    )
    .get() as { id: number }

  const user = await linkOrCreateUser({
    provider: 'google', subject: 'sub-link', email: 'linker@example.com', emailVerified: true,
  })
  assert.equal(user.id, id)
  assert.equal(user.is_admin, true)
  assert.equal(user.display_name, 'Linker')
})

test('an UNVERIFIED email takes a new account rather than somebody else’s', async () => {
  // The one that matters. An unverified address is a claim by whoever is
  // holding the phone, not a fact — matching on it would hand them the
  // account, the games and the admin flag that go with it.
  const { id } = sqlite
    .prepare(
      `INSERT INTO users (email, password_hash, is_admin, display_name)
       VALUES ('victim@example.com', 'x:y', 1, 'Victim') RETURNING id`,
    )
    .get() as { id: number }

  const user = await linkOrCreateUser({
    provider: 'google', subject: 'sub-attacker', email: 'victim@example.com', emailVerified: false,
  })
  assert.notEqual(user.id, id)
  assert.equal(user.is_admin, false)
})

test('an identity with no email at all still gets an account', async () => {
  // Apple is allowed to send none — a person who declined the scope. The
  // placeholder keeps users.email NOT NULL honest and cannot collide.
  const user = await linkOrCreateUser({
    provider: 'apple', subject: 'sub-no-email', email: null, emailVerified: false,
  })
  assert.ok(user.id > 0)
  assert.match(user.email, /^apple-sub-no-email@/)
})

test('two providers for one person are two rows and one user', async () => {
  const google = await linkOrCreateUser({
    provider: 'google', subject: 'sub-both', email: 'both@example.com', emailVerified: true,
  })
  const apple = await linkOrCreateUser({
    provider: 'apple', subject: 'apple-both', email: 'both@example.com', emailVerified: true,
  })
  assert.equal(google.id, apple.id)
  const rows = sqlite
    .prepare('SELECT provider FROM user_identities WHERE user_id = ? ORDER BY provider')
    .all(google.id) as { provider: string }[]
  assert.deepEqual(rows.map((r) => r.provider), ['apple', 'google'])
})

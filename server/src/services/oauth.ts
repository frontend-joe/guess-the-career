import { createPublicKey, verify as verifySignature, timingSafeEqual } from 'node:crypto'

/**
 * Verifying what Google and Apple say about who somebody is.
 *
 * Both hand the client an ID token: an RS256 JWT, signed by a key the provider
 * publishes, saying "this subject, for this audience, until this time". The
 * client sends it here and this file decides whether to believe it.
 *
 * No SDK, for the same reason pushFcm.ts has none: an ID token is a signature
 * check and five claim comparisons, and the SDKs that wrap it bring a
 * transitive dependency tree to do it. Node can verify RS256 against a JWK
 * directly.
 *
 * The rule that matters more than any of the code below: NOTHING the client
 * says about who it is, is believed. Not the email it sends, not the subject,
 * not the display name. The only input trusted here is the signature, and
 * everything the caller learns is read back out of the verified token. A
 * client that could name its own subject could name somebody else's.
 */

export interface VerifiedIdentity {
  provider: 'google' | 'apple'
  /** The provider's stable id for this person. Unique within the provider. */
  subject: string
  /** Null when the provider did not include one, which Apple is allowed to do. */
  email: string | null
  /**
   * Whether the provider says it has verified that address.
   *
   * Load-bearing, not decoration: an UNVERIFIED email must never match an
   * existing account. Anybody can put joe@example.com on a provider that does
   * not check, and matching on it would hand them Joe's account, his games and
   * his admin flag. See linkOrCreateUser.
   */
  emailVerified: boolean
}

// Where each provider publishes its signing keys, and who it claims to be.
const PROVIDERS = {
  google: {
    jwks: 'https://www.googleapis.com/oauth2/v3/certs',
    // Google issues under both spellings and has done for years.
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
    env: 'GOOGLE_CLIENT_IDS',
  },
  apple: {
    jwks: 'https://appleid.apple.com/auth/keys',
    issuers: ['https://appleid.apple.com'],
    env: 'APPLE_CLIENT_IDS',
  },
} as const

export type Provider = keyof typeof PROVIDERS

/**
 * Which audiences we accept, as a comma-separated env var.
 *
 * Several per provider on purpose: Google issues a DIFFERENT client id per
 * platform, so one app has an iOS id, an Android id and a web id, and all
 * three are legitimately us. Apple has the bundle id for the native flow and
 * a Services ID for the web flow Android needs.
 *
 * An empty list means the provider is not configured, and verify() refuses
 * rather than defaulting to "any audience" — accepting a token minted for
 * somebody else's app is the whole of this attack.
 */
export function audiences(provider: Provider): string[] {
  return (process.env[PROVIDERS[provider].env] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

export function oauthConfigured(provider: Provider): boolean {
  return audiences(provider).length > 0
}

export class OAuthError extends Error {
  constructor(message: string, readonly status = 401) {
    super(message)
  }
}

// ── Key fetching ────────────────────────────────────────────────────────────
//
// Keys are cached because an ID token is verified on every sign-in and the
// providers rotate on the order of days, not seconds. The cache is keyed by
// provider and holds the whole key set.

interface Jwk { kid?: string; alg?: string; kty?: string; use?: string }

const keyCache = new Map<Provider, { keys: Jwk[]; fetchedAt: number }>()
const KEY_TTL_MS = 60 * 60 * 1000
// A token naming a kid we have never seen is either a rotation we have not
// picked up or a forgery. Both look identical, so we refetch — but at most
// this often, or an attacker with a made-up kid is a refetch loop against
// Google on demand.
const MIN_REFETCH_MS = 60 * 1000
const lastRefetch = new Map<Provider, number>()

async function keysFor(provider: Provider, now: number): Promise<Jwk[]> {
  const cached = keyCache.get(provider)
  if (cached && now - cached.fetchedAt < KEY_TTL_MS) return cached.keys

  const response = await fetch(PROVIDERS[provider].jwks)
  if (!response.ok) {
    // A stale key set still verifies tokens signed by a key we already hold,
    // which is nearly all of them. Throwing here would turn a blip at Google
    // into everybody being signed out.
    if (cached) return cached.keys
    throw new OAuthError(`Could not reach ${provider} to check the sign-in.`, 503)
  }
  const body = (await response.json()) as { keys?: Jwk[] }
  const keys = body.keys ?? []
  keyCache.set(provider, { keys, fetchedAt: now })
  return keys
}

async function keyFor(provider: Provider, kid: string, now: number): Promise<Jwk> {
  let keys = await keysFor(provider, now)
  let match = keys.find((k) => k.kid === kid)
  if (match) return match

  const last = lastRefetch.get(provider) ?? 0
  if (now - last >= MIN_REFETCH_MS) {
    lastRefetch.set(provider, now)
    keyCache.delete(provider)
    keys = await keysFor(provider, now)
    match = keys.find((k) => k.kid === kid)
    if (match) return match
  }
  throw new OAuthError('That sign-in was signed with a key we do not recognise.')
}

// ── Verification ────────────────────────────────────────────────────────────

interface Claims {
  iss?: string
  aud?: string | string[]
  sub?: string
  exp?: number
  iat?: number
  nonce?: string
  email?: string
  // Google sends a boolean. Apple has historically sent the STRING "true",
  // which is why this is not typed as a boolean and not compared with ===.
  email_verified?: boolean | string
}

function decodeSegment(segment: string): unknown {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'))
}

/**
 * Check an ID token and return what it actually says.
 *
 * `expectedNonce`, where the client sent one, closes the replay window: a
 * token lifted from one sign-in cannot be presented at another. Optional
 * because the native Google flow on Android does not always carry one.
 */
export async function verifyIdToken(
  provider: Provider,
  idToken: string,
  opts: { expectedNonce?: string | null; now?: number } = {},
): Promise<VerifiedIdentity> {
  const now = opts.now ?? Date.now()
  const accepted = audiences(provider)
  if (accepted.length === 0) {
    throw new OAuthError(`Signing in with ${provider} is not set up on this server.`, 503)
  }

  const parts = idToken.split('.')
  if (parts.length !== 3) throw new OAuthError('That sign-in token is malformed.')
  const [headerPart, claimsPart, signaturePart] = parts

  let header: { alg?: string; kid?: string }
  let claims: Claims
  try {
    header = decodeSegment(headerPart) as { alg?: string; kid?: string }
    claims = decodeSegment(claimsPart) as Claims
  } catch {
    throw new OAuthError('That sign-in token is malformed.')
  }

  // Pinned, not read from the token. "alg": "none" and a swap to HS256 keyed
  // on the public key are the two classic JWT forgeries, and both begin with
  // trusting this field.
  if (header.alg !== 'RS256') throw new OAuthError('That sign-in token is not signed the way we expect.')
  if (!header.kid) throw new OAuthError('That sign-in token names no signing key.')

  const jwk = await keyFor(provider, header.kid, now)
  const key = createPublicKey({ key: jwk as never, format: 'jwk' })
  const signed = Buffer.from(`${headerPart}.${claimsPart}`)
  const signature = Buffer.from(signaturePart, 'base64url')
  if (!verifySignature('sha256', signed, key, signature)) {
    throw new OAuthError('That sign-in could not be verified.')
  }

  // Signature first, claims second. Everything below is now known to have come
  // from the provider; the only question left is whether it was meant for us.
  if (!claims.iss || !(PROVIDERS[provider].issuers as readonly string[]).includes(claims.iss)) {
    throw new OAuthError('That sign-in came from somewhere unexpected.')
  }
  const auds = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : []
  if (!auds.some((a) => accepted.includes(a))) {
    // The token is real; it was simply minted for a different app. Worth
    // saying plainly in the log, because the fix is an env var and the
    // symptom otherwise reads as "sign-in is broken".
    throw new OAuthError('That sign-in was issued for a different app.')
  }
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) {
    throw new OAuthError('That sign-in has expired. Try again.')
  }
  // A token dated in the future is a clock problem or a forgery; a minute of
  // slack covers the first without materially helping the second.
  if (typeof claims.iat === 'number' && claims.iat * 1000 > now + 60_000) {
    throw new OAuthError('That sign-in is dated in the future.')
  }
  if (!claims.sub) throw new OAuthError('That sign-in names nobody.')

  if (opts.expectedNonce) {
    const got = Buffer.from(claims.nonce ?? '', 'utf8')
    const want = Buffer.from(opts.expectedNonce, 'utf8')
    if (got.length !== want.length || !timingSafeEqual(got, want)) {
      throw new OAuthError('That sign-in does not match the request that started it.')
    }
  }

  return {
    provider,
    subject: claims.sub,
    email: claims.email?.trim().toLowerCase() || null,
    // Apple's string "true" and Google's boolean true, both accepted; anything
    // else, including absent, is false. Defaulting this to true would make the
    // account-matching rule in linkOrCreateUser trivially bypassable.
    emailVerified: claims.email_verified === true || claims.email_verified === 'true',
  }
}

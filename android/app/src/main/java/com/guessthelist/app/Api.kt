package com.guessthelist.app

import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.UUID

/**
 * Talks to Railway directly, like the iOS app. The web client goes through
 * Netlify's proxy, which buffers and breaks streaming responses; none of that
 * is in the path here, because the app dials the origin.
 */
object Api {
    private const val BASE = "https://server-production-2e32.up.railway.app"
    private val JSON_TYPE = "application/json".toMediaType()
    // OkHttp's default read timeout is ten seconds, which is SHORTER than the
    // server will hold a state request open (25s, see roomWaiters). Left at
    // the default, every long poll in a quiet room would fail on the read and
    // be retried -- turning the one transport the game has into a ten-second
    // error loop, on a phone, silently.
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(40, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .build()

    /** Unknown fields are ignored so a server that adds one cannot break a
     *  phone nobody has updated — which, with no App Store, is every phone. */
    private val json = Json { ignoreUnknownKeys = true }

    class Failure(
        val status: Int,
        message: String,
        /** Whether this answer came from our own server, rather than from
         *  something sitting in front of it. See [isGone]. */
        val fromServer: Boolean = false,
        /** Whether [message] is the server's own sentence, written to be read
         *  by a person ("That room is full"), rather than this class making
         *  something up out of a status code. Only the former is fit to put
         *  on screen — see [humanMessage]. */
        val explained: Boolean = false,
    ) : Exception(message) {
        /** A seat that no longer exists, rather than a bad network moment.
         *
         *  The status code is not enough on its own, and trusting it threw four
         *  people out of a live game at once. A deploy restarts the container,
         *  and while it is down Railway's edge answers in its place — with a
         *  404, which is also exactly what this server returns for a room that
         *  does not exist. So every device read "your room is gone", deleted
         *  the seat it was sitting in and dropped to the lobby, over a room
         *  that was perfectly fine.
         *
         *  Our 404 and the edge's 404 are the same number. What tells them
         *  apart is the header, which can only be set by a process the request
         *  actually reached. */
        val isGone: Boolean get() = fromServer && (status == 403 || status == 404)
    }

    /**
     * What a failed call is allowed to say to the room.
     *
     * Never the exception's own words. A phone with no DNS printed "Unable to
     * resolve host \"server-production-2e32.up.railway.app\": No address
     * associated with hostname" across the bottom of a live game — which names
     * our server, blames the person's phone in a sentence written for a
     * logcat, and tells four people in a party game nothing they can act on.
     *
     * Three things can go wrong and only three are worth telling apart: the
     * server answered and had something to say, nothing answered at all, or
     * something else entirely. Anything the server did not write for a person
     * is replaced here.
     */
    fun humanMessage(e: Throwable): String {
        // Kept, but in logcat where it belongs rather than under the board.
        android.util.Log.w("Api", "call failed", e)
        return phrase(e)
    }

    private fun phrase(e: Throwable): String = when {
        e is Failure && e.explained -> e.message ?: SOMETHING_WRONG
        // Something in front of the server answered for it, which in practice
        // means a deploy is in progress. The game is fine and the next poll
        // will pick it up.
        e is Failure && !e.fromServer -> RECONNECTING
        // Every network fault Android has — no DNS, no route, a timeout, a
        // dropped socket — arrives as one of these, and from where the person
        // is sitting they are all the same fact.
        e is IOException -> UNREACHABLE
        else -> SOMETHING_WRONG
    }

    const val RECONNECTING = "Reconnecting…"
    const val UNREACHABLE = "Can't reach the game. Check your connection."
    const val SOMETHING_WRONG = "Something went wrong."

    private suspend fun call(
        method: String,
        path: String,
        body: JsonObject? = null,
        bearer: String? = null,
    ): String = withContext(Dispatchers.IO) {
        val builder = Request.Builder().url("$BASE/$path")
        val payload = body?.toString()?.toRequestBody(JSON_TYPE)
        when (method) {
            "POST" -> builder.post(payload ?: "".toRequestBody(JSON_TYPE))
            "PATCH" -> builder.patch(payload ?: "".toRequestBody(JSON_TYPE))
            else -> builder.get()
        }
        bearer?.let { builder.header("Authorization", "Bearer $it") }

        client.newCall(builder.build()).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val message = runCatching {
                    (json.parseToJsonElement(text) as JsonObject)["error"]
                        ?.let { (it as JsonPrimitive).content }
                }.getOrNull()
                throw Failure(
                    response.code,
                    message ?: "Request failed (${response.code})",
                    response.header("x-gtl-server") != null,
                    explained = message != null,
                )
            }
            text
        }
    }

    private suspend inline fun <reified T> get(path: String, bearer: String? = null): T =
        json.decodeFromString(call("GET", path, bearer = bearer))

    private suspend inline fun <reified T> post(
        path: String,
        body: JsonObject? = null,
        bearer: String? = null,
    ): T = json.decodeFromString(call("POST", path, body, bearer))

    // MARK: Auth

    suspend fun signIn(email: String, password: String): TokenPair = post(
        "api/auth/token",
        buildJsonObject {
            put("email", email); put("password", password)
            put("deviceLabel", "Android"); put("platform", "android")
        },
    )

    /**
     * Open an account and sign straight in to it.
     *
     * Two calls, because signup answers a browser with a cookie and only the
     * token route hands out the pair an app keeps. An address already taken is
     * tried as a sign-in before it is reported: if the first call lands and
     * the second is lost to a tunnel, the retry would otherwise tell somebody
     * their own new account belongs to someone else.
     */
    suspend fun signUp(email: String, password: String): TokenPair {
        try {
            call("POST", "api/auth/signup", buildJsonObject { put("email", email); put("password", password) })
        } catch (taken: Failure) {
            if (taken.status != 409) throw taken
            return runCatching { signIn(email, password) }.getOrNull() ?: throw taken
        }
        return signIn(email, password)
    }

    /**
     * Spend a stored refresh token for a new pair.
     *
     * The pair that comes back REPLACES the one that went in: the server
     * revokes the presented token as it answers, and reads a second
     * presentation of a spent one as evidence it leaked, tearing down every
     * session the account has. So the caller stores the new refresh token,
     * and does not retry this call with the old one.
     */
    suspend fun refreshSession(refreshToken: String): TokenPair = post(
        "api/auth/token/refresh",
        buildJsonObject { put("refreshToken", refreshToken) },
    )

    /** The signed-in host's own account — where the name on their tile comes
     *  from. One field of the user row, and nullable: a new account's display
     *  name is whatever its email started with, which is a thing to offer for
     *  editing rather than a thing to rely on. */
    suspend fun account(accessToken: String): Account = get("api/auth/me", accessToken)

    suspend fun setDisplayName(name: String, accessToken: String): Account =
        json.decodeFromString(
            call("PATCH", "api/auth/me", buildJsonObject { put("displayName", name) }, accessToken),
        )

    // MARK: Rooms

    suspend fun createRoom(
        accessToken: String,
        pushToken: String? = null,
        rules: GameRules,
        deviceSecret: String? = null,
    ): JoinedRoom =
        // An empty object, not {"name": null} — see the commit that taught the
        // server to accept both after iOS sent the null.
        post(
            "api/rooms",
            buildJsonObject {
                // The host's own phone, so the server can keep it off the
                // invite list it is about to send. Without this you buzz your
                // own pocket every time you start a game.
                if (pushToken != null) {
                    put("pushToken", pushToken); put("pushPlatform", "android")
                }
                // Always sent, never omitted: it is a decision the host made,
                // and a server that defaults it would turn "no video" into a
                // video call on a dropped field.
                put("video", rules.video)
                put("mode", rules.mode)
                rules.lives?.let { put("lives", it) }
                rules.bornFrom?.let { put("bornFrom", it) }
                // What this phone was called last time. A push token changes
                // on a reinstall and this does not, so it is the thing that
                // says the host is on the same handset as yesterday.
                if (deviceSecret != null) put("deviceSecret", deviceSecret)
            },
            accessToken,
        )

    /**
     * [accessToken] is how a signed-in person is recognised coming back to a
     * seat they already hold.
     *
     * Omitting it was a duplicate waiting to happen. The host's participant
     * row carries their user_id and no device_id — nothing stamps a handset
     * onto it, because the host arrives by creating the room rather than by
     * joining — so an anonymous join matches nothing and is handed a second,
     * guest seat in their own game. The server has always read the bearer
     * here; this end simply never sent it.
     */
    suspend fun joinRoom(
        code: String,
        displayName: String,
        pushToken: String? = null,
        deviceSecret: String? = null,
        accessToken: String? = null,
    ): JoinedRoom = post(
        "api/rooms/$code/join",
        buildJsonObject {
            put("displayName", displayName); put("platform", "android")
            if (pushToken != null) put("pushToken", pushToken)
            // What this phone was called last time, so a token that has
            // changed underneath us does not cost the player their seat.
            // See the server's registerDevice.
            if (deviceSecret != null) put("deviceSecret", deviceSecret)
        },
        bearer = accessToken,
    )

    // MARK: Notifications

    /**
     * Register this phone, or tell the server its token changed.
     *
     * Exactly one of [secret] and [participantToken] is used: the secret where
     * we have registered before, and otherwise the token of a game we are
     * sitting in, which is the only proof of invitation a player with no
     * account can offer. See routes/push.ts.
     */
    suspend fun registerPushDevice(
        token: String,
        secret: String?,
        participantToken: String?,
        displayName: String?,
    ): PushRegistration = post(
        "api/push/devices",
        buildJsonObject {
            put("platform", "android"); put("token", token)
            if (secret != null) put("secret", secret)
            if (displayName != null) put("displayName", displayName)
        },
        participantToken,
    )

    /** Read the settings, or change one thing and read them back. */
    suspend fun pushSettings(
        secret: String, muted: Boolean? = null, group: String? = null, on: Boolean? = null,
    ): PushSettings = post(
        "api/push/devices/settings",
        buildJsonObject {
            put("secret", secret)
            muted?.let { put("muted", it) }
            group?.let { put("group", it) }
            on?.let { put("on", it) }
        },
    )

    /** Every game this person is in, by whatever proves it: their account,
     *  this phone, or the seats it is holding. */
    suspend fun myRooms(tokens: List<String>, deviceSecret: String?, accessToken: String?): List<RoomSummary> =
        post(
            "api/rooms/mine",
            buildJsonObject {
                put("tokens", JsonArray(tokens.map { JsonPrimitive(it) }))
                deviceSecret?.let { put("deviceSecret", it) }
            },
            accessToken,
        )

    suspend fun setPushMuted(secret: String, muted: Boolean): Boolean {
        val result: MuteResult = post(
            "api/push/devices/mute",
            buildJsonObject { put("secret", secret); put("muted", muted) },
        )
        return result.muted
    }

    /**
     * [typing] rides the poll because a game with no video call has no data
     * channel to carry a typing dot, and this request is already being made
     * at the right cadence. null says nothing either way, for a room where
     * LiveKit is doing the job.
     */
    /**
     * @param since the version already held. Passing it asks the server to
     *   HOLD the request until the room changes rather than answer "nothing
     *   yet" -- so a chip arrives when it happens instead of on the next
     *   poll, and a quiet room costs no traffic at all. Null asks the old
     *   way, which is what every caller that is not the poll wants: an answer
     *   now, not when somebody else does something.
     */
    suspend fun roomState(seat: Seat, typing: Boolean? = null, since: Int? = null): RoomState {
        val parts = buildList {
            when (typing) {
                null -> {}
                true -> add("typing=1")
                false -> add("typing=0")
            }
            if (since != null) { add("since=$since"); add("wait=1") }
        }
        val query = if (parts.isEmpty()) "" else "?" + parts.joinToString("&")
        return get("api/rooms/${seat.code}/state$query", seat.token)
    }

    suspend fun livekitCredentials(seat: Seat): LivekitCredentials =
        get("api/rooms/${seat.code}/livekit-token", seat.token)

    /**
     * Every round this room has played, with its answers. Fetched when the
     * sheet opens rather than carried in the state: it is a few kilobytes
     * nobody needs on a ten-second poll.
     */
    suspend fun history(seat: Seat): List<HistoryRound> =
        get<HistoryPage>("api/rooms/${seat.code}/history", seat.token).rounds

    suspend fun freezeRound(seat: Seat, roundId: Int): FrozenRound = post(
        "api/rooms/${seat.code}/rounds",
        buildJsonObject { put("roundId", roundId) },
        seat.token,
    )

    suspend fun startRound(seat: Seat, instanceId: Int): RoomState =
        post("api/rooms/${seat.code}/rounds/$instanceId/start", null, seat.token)

    /** The host moves past somebody who is not answering. */
    suspend fun skipTurn(seat: Seat, instanceId: Int) {
        call("POST", "api/rooms/${seat.code}/rounds/$instanceId/skip-turn", bearer = seat.token)
    }

    suspend fun guess(seat: Seat, instanceId: Int, raw: String): GuessResult = post(
        "api/rooms/${seat.code}/guess",
        buildJsonObject {
            put("instanceId", instanceId)
            // Made here and carried with the attempt, so a retry on a bad
            // connection is scored once.
            put("clientGuessId", UUID.randomUUID().toString())
            put("raw", raw)
        },
        seat.token,
    )

    suspend fun hint(seat: Seat, instanceId: Int, rank: Int): TakenHint = post(
        "api/rooms/${seat.code}/hint",
        buildJsonObject { put("instanceId", instanceId); put("rank", rank) },
        seat.token,
    )

    /** Host only, and only on a slot whose clue is already up. */
    suspend fun initials(seat: Seat, instanceId: Int, rank: Int): InitialsResult = post(
        "api/rooms/${seat.code}/initials",
        buildJsonObject { put("instanceId", instanceId); put("rank", rank) },
        seat.token,
    )

    /** Host only. One more fact on a clue that is already up. */
    suspend fun clueField(seat: Seat, instanceId: Int, rank: Int, key: String): ClueFieldResult = post(
        "api/rooms/${seat.code}/clue-field",
        buildJsonObject { put("instanceId", instanceId); put("rank", rank); put("key", key) },
        seat.token,
    )

    /** The host's final say on a borderline answer: count it, in the player's
     *  own words, in the next free slot. */
    suspend fun allowGuess(seat: Seat, instanceId: Int, raw: String): AllowResult = post(
        "api/rooms/${seat.code}/allow",
        buildJsonObject { put("instanceId", instanceId); put("raw", raw) },
        seat.token,
    )

    suspend fun giveUp(seat: Seat, instanceId: Int): GiveUpResult =
        post("api/rooms/${seat.code}/rounds/$instanceId/give-up", null, seat.token)

    suspend fun resolveReviews(seat: Seat): ReviewResolution =
        post("api/rooms/${seat.code}/reviews/resolve", null, seat.token)

    suspend fun sendChat(seat: Seat, body: String): ChatResult = post(
        "api/rooms/${seat.code}/chat",
        buildJsonObject {
            // Same idempotency contract as a guess: made here, carried with
            // the attempt, so a retry posts once.
            put("clientMessageId", UUID.randomUUID().toString())
            put("body", body)
        },
        seat.token,
    )

    suspend fun leave(seat: Seat) {
        call("POST", "api/rooms/${seat.code}/leave", bearer = seat.token)
    }

    /** Host only. The server revokes the seat and cuts their call. */
    suspend fun removePlayer(seat: Seat, participantId: Int) {
        call("POST", "api/rooms/${seat.code}/participants/$participantId/remove", bearer = seat.token)
    }

    /**
     * Anyone can report anyone — including the host, which is the case that
     * matters and the reason this is not routed through them.
     */
    suspend fun report(seat: Seat, participantId: Int, reason: String) {
        call(
            "POST",
            "api/rooms/${seat.code}/participants/$participantId/report",
            buildJsonObject { put("reason", reason) },
            bearer = seat.token,
        )
    }

    suspend fun endRoom(seat: Seat) {
        call("POST", "api/rooms/${seat.code}/end", bearer = seat.token)
    }

    /** The games on offer, so the picker needs no app-side knowledge of which
     *  categories exist. */
    suspend fun tenableCategories(): List<TenableCategory> =
        get("api/tenable/categories")

    /**
     * The rounds of one category. Not the schedule: a room is not playing the
     * day's round, it is playing whichever round the host picks, and the
     * categories after Football have no schedule at all.
     */
    suspend fun roundPool(category: String, bornFrom: Int? = null): List<PoolRound> =
        get("api/tenable/rounds?category=$category" + born(bornFrom, "&"))

    /** Leaves out the rounds that year cannot fill. */
    private fun born(year: Int?, separator: String) = year?.let { "${separator}bornFrom=$it" }.orEmpty()

    suspend fun roundTypes(bornFrom: Int? = null): List<RoundType> =
        get("api/tenable/rounds/types" + born(bornFrom, "?"))

    /** A short list to choose a first game from, for somebody who has never
     *  played and cannot pick out of five thousand. */
    suspend fun starterRounds(bornFrom: Int? = null): List<PoolRound> =
        get("api/tenable/rounds/starters" + born(bornFrom, "?"))

    /**
     * A player's career, for the card opened by tapping a found row. No seat
     * token: this is the same public route the web game reads, and the answer
     * is already on screen by the time anyone can ask for it.
     *
     * It can be slow on a player nobody has ever opened — the route fills in
     * the full name and birthplace from Wikipedia on first view and caches
     * them. That is off the game's critical path, which is why this is a tap
     * on a finished row and never anything the round waits for.
     */
    suspend fun footballerCard(id: Int): FootballerCard = get("api/footballers/$id/card")

    /**
     * Search the players the game knows, by name. Called on a press, never on
     * a keystroke — see PlayerLookupSheet for why there is no autocomplete.
     */
    suspend fun lookupPlayers(query: String): List<PlayerLookupResult> =
        get("api/footballers/lookup?q=" + java.net.URLEncoder.encode(query, "UTF-8"))

    fun parseBroadcast(text: String): StateBroadcast? =
        runCatching { json.decodeFromString<StateBroadcast>(text) }.getOrNull()
}

package com.guessthelist.app

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

// Mirrors of what the server sends, kept close to the iOS models and to
// server/src/services/gameRooms.ts. Three copies of the same shape is the
// price of two native codebases; when the server changes, all three change.

@Serializable
data class Account(
    @SerialName("display_name") val displayName: String? = null,
)

@Serializable
data class RoomParticipant(
    val id: Int,
    val displayName: String,
    val role: String,
    val slot: Int,
    /** They have not walked out. Says nothing about whether anybody is
     *  holding the phone — see [active]. */
    val present: Boolean,
    /** Their app asked the server for the state inside the last minute, so
     *  they are in the room in the sense that matters: able to hear you.
     *
     *  Defaulted rather than required, so an app that reaches a server older
     *  than the field shows a room with no rings instead of no room. */
    val active: Boolean = false,
    /** What they have left this round, when each player has their own lives. */
    val livesLeft: Int? = null,
) {
    val isHost: Boolean get() = role == "host"
}

@Serializable
data class RevealedAnswer(
    val rank: Int,
    val name: String,
    val value: Double,
    val unit: String? = null,
    /// What the badge should read when the number cannot speak for itself:
    /// "6,650", "17.1m". An authored round says so outright, because one
    /// formatting rule cannot serve river kilometres and country populations
    /// at once. Null on a football round, where the number always could.
    val display: String? = null,
    /// The badge's flag, when the badge is a country. The server derives it
    /// from `display` so all three clients draw the same one; null for every
    /// badge that is not a country, and for a country Unicode has no flag
    /// for, where the board shows the word instead. Defaulted so a phone on
    /// an older build than the server still decodes the board.
    val flag: String? = null,
    val nationality: String? = null,
    val photoUrl: String? = null,
    /// Who this row is, so tapping it can open their career. Null on an answer
    /// with no footballer record, and on rows logged before the board carried
    /// ids — both simply do not open.
    val footballerId: Int? = null,
    val tMs: Int = 0,
    /// Revealed by giving up rather than guessed. Defaulted so a phone running
    /// an older build than the server still decodes the board.
    val missed: Boolean = false,
    /// Counted by the host rather than found on the list.
    val allowed: Boolean = false,
)

@Serializable
data class AllowResult(
    val rank: Int = 0,
    val name: String = "",
    val complete: Boolean = false,
)

@Serializable
data class ReplayGuess(
    val raw: String,
    val verdict: String,
    val matchedRank: Int? = null,
    /** The stat behind the rank, so a near miss can say what it was beaten by.
     *  Null for the same reason [byParticipantId] is: a round played before
     *  the server logged it has none, and the chip shows the placing alone. */
    val value: Double? = null,
    val unit: String? = null,
    /** How the board badge reads that number, for the rounds where the raw
     *  number is not a stat. A shirt round's value is a season year, so the
     *  chip paired it with the round's metric and read "13th (1997 goals)"
     *  under a badge that said 97-99. Null where the number speaks for
     *  itself, and on a phone older than the server. */
    val display: String? = null,
    /** The server has gone to Wikipedia about this name and has not come
     *  back. Null on a phone older than the server and on a round played
     *  before this existed — both of which mean "not waiting". */
    val checking: Boolean? = null,
    /** Turned down only because our records cannot say whether he played in
     *  the round's league. Null on an older server. */
    val unconfirmed: Boolean? = null,
    /** How tall a wrong answer really is, on a round about height. Null on
     *  every other round and on an older server. */
    val actual: String? = null,
    val tMs: Int = 0,
    /** Who said it. The log has recorded this since guessing stopped being the
     *  host's alone; the apps simply were not reading it. Null on a round
     *  played before it was logged. */
    val byParticipantId: Int? = null,
)

// A clue field is a string, a number or null, so it stays a JsonElement until
// something wants to show it.
@Serializable
data class TakenHint(
    val rank: Int,
    val clue: Map<String, JsonElement>? = null,
    /** The answer's initials, once the host has spent a second clue on them.
     *  Null means "not given away", not "this round cannot" — and defaulted
     *  so a phone on an older build than the server still decodes a board. */
    val initials: String? = null,
    /** Facts this answer has that the room has not been given yet, in the
     *  order to offer them.
     *
     *  Keys, never values: "there is a position clue here" gives nothing
     *  away, which is what makes it safe on every phone in the room rather
     *  than only the host's. Defaulted so a phone on an older build than the
     *  server still decodes a board, and empty on a clue that arrived whole. */
    val hidden: List<String> = emptyList(),
    /** Their player has since been named, so the board stops drawing it. */
    val spent: Boolean = false,
    val tMs: Int = 0,
) {
    fun display(key: String): String? {
        val value = clue?.get(key) ?: return null
        if (value is JsonNull) return null
        val primitive = value as? JsonPrimitive ?: return null
        val text = primitive.content
        return text.ifEmpty { null }
    }
}

@Serializable
data class ClueFieldResult(
    val rank: Int = 0,
    val stateVersion: Int = 0,
    val replayed: Boolean = false,
)

@Serializable
data class InitialsResult(
    val rank: Int = 0,
    val initials: String = "",
    val stateVersion: Int = 0,
    val replayed: Boolean = false,
)

@Serializable
data class GiveUpResult(
    val revealed: List<RevealedAnswer> = emptyList(),
    val stateVersion: Int = 0,
)

@Serializable
data class BoardState(
    val title: String = "",
    val target: Int = 10,
    val ordered: Boolean = true,
    /** Which game this round is. Defaulted so a phone on an older build than
     *  the server still decodes a board; absent means football, which is what
     *  every round was before there was a second category. */
    val category: String = "football",
    val metric: String = "",
    val impliedClues: List<String> = emptyList(),
    val revealed: List<RevealedAnswer> = emptyList(),
    val hints: List<TakenHint> = emptyList(),
    val guesses: List<ReplayGuess> = emptyList(),
    /** The most recent guess that filled more than one slot, or null if every
     *  answer this round was found one at a time. Defaulted so a phone on an
     *  older build than the server still decodes a board. */
    val sweep: Sweep? = null,
    /** The most recent name this round taught the database. Defaulted so a
     *  phone on an older build than the server still decodes a board. */
    val discovery: Discovery? = null,
)

/**
 * A player the database had never heard of until somebody in this room named
 * them.
 *
 * The rarest thing that happens in a round, and the game used to draw it
 * exactly like any other correct answer: a row turns green and nothing says
 * that the name was not merely missing from the board, it was missing from
 * the game. It arrives in the board fold rather than as a broadcast, so the
 * recording shows the moment too.
 */
@Serializable
data class Discovery(
    val name: String = "",
    /** Where they landed. Only a placing on a ranked board; on an unordered
     *  one it is the row the answer was stored in, and must not be read out
     *  as an ordinal. */
    val rank: Int = 0,
    val tMs: Int = 0,
    val byParticipantId: Int? = null,
)

/**
 * One guess that filled two or more slots at once.
 *
 * A surname several players on the board share — "Hughes" on Northern Irish
 * Premier League appearances is Aaron at 1st and Michael at 9th. The server
 * has always awarded every one of them; what it never did was say so, and two
 * rows turning green in the same instant looks from across the room like two
 * people answering at once.
 */
@Serializable
data class Sweep(
    /** What was typed — the surname itself, which is the point of the thing. */
    val raw: String = "",
    /** Everyone it took, in board order. Always two or more. */
    val names: List<String> = emptyList(),
    val ranks: List<Int> = emptyList(),
    val tMs: Int = 0,
    val byParticipantId: Int? = null,
)

@Serializable
data class RoomRound(
    val instanceId: Int,
    val seq: Int,
    val status: String,
    val startedAtMs: Long? = null,
    val board: BoardState,
    val blanks: List<Int> = emptyList(),
    /** Whose go it is, while a round of turns is live. */
    val turnParticipantId: Int? = null,
    /** What the room has left, when the lives are shared. */
    val livesLeft: Int? = null,
    /** The round ended because the lives ran out. */
    val outOfLives: Boolean = false,
) {
    val isLive: Boolean get() = status == "live"
    val isPending: Boolean get() = status == "pending"
}

// A typed message, for the player whose microphone or camera is not working.
// The display name is the one the server snapshotted when it was sent, not the
// sender's current one.
@Serializable
data class ChatMessage(
    val id: Int,
    val participantId: Int? = null,
    val displayName: String,
    val body: String,
    val createdAt: String = "",
)

/** What came of looking up the names the game did not recognise. */
@Serializable
data class ReviewResolution(
    val added: List<String> = emptyList(),
    val alreadyKnown: List<String> = emptyList(),
    val failed: List<String> = emptyList(),
)

@Serializable
data class ChatResult(
    val message: ChatMessage,
    val stateVersion: Int = 0,
    val replayed: Boolean = false,
)

@Serializable
data class RoomState(
    val code: String,
    val status: String,
    val stateVersion: Int,
    val livekitRoom: String,
    /** Whether this game is a video call. Set by the host at creation and
     *  never changed; false means nobody ever dials LiveKit. Null when the
     *  server is older than the flag, and absent means yes — which is what
     *  every room used to be. */
    val video: Boolean? = null,
    /** "collaborate" or "turns". A String so a mode this build has never
     *  heard of does not fail the whole room's decode. */
    val mode: String = MODE_COLLABORATE,
    /** Wrong answers allowed each round. Null is unlimited. */
    val lives: Int? = null,
    /** Only players born in or after this year. Null is everybody. */
    val bornFrom: Int? = null,
    val hostUserId: Int,
    /** The round picked and waiting to be started. Separate from [round],
     *  which is what the board is showing. */
    val pendingInstanceId: Int? = null,
    val participants: List<RoomParticipant> = emptyList(),
    val messages: List<ChatMessage> = emptyList(),
    val round: RoomRound? = null,
    /** A renewed token for the seat this snapshot was fetched with, so sitting
     *  in a room keeps the seat alive. Only /state sends it; create and join
     *  hand the seat over whole. */
    val participantToken: String? = null,
    /** Participant ids mid-guess, as the server last heard. Only populated
     *  for a game with no video call, where the poll is the only transport a
     *  typing dot has; empty otherwise, and empty from an older server. */
    val typing: List<Int> = emptyList(),
)

@Serializable
data class JoinedRoom(
    val code: String,
    val status: String,
    val stateVersion: Int,
    val livekitRoom: String,
    /** Whether this game is a video call. Set by the host at creation and
     *  never changed; false means nobody ever dials LiveKit. Null when the
     *  server is older than the flag, and absent means yes — which is what
     *  every room used to be. */
    val video: Boolean? = null,
    /** "collaborate" or "turns". A String so a mode this build has never
     *  heard of does not fail the whole room's decode. */
    val mode: String = MODE_COLLABORATE,
    /** Wrong answers allowed each round. Null is unlimited. */
    val lives: Int? = null,
    /** Only players born in or after this year. Null is everybody. */
    val bornFrom: Int? = null,
    val hostUserId: Int,
    val pendingInstanceId: Int? = null,
    val participants: List<RoomParticipant> = emptyList(),
    val messages: List<ChatMessage> = emptyList(),
    val round: RoomRound? = null,
    val participantId: Int,
    val participantToken: String,
    /** Handed back when the call carried a push token, and the device's
     *  credential from then on. Null when notifications are not set up. */
    val deviceSecret: String? = null,
) {
    val state: RoomState
        get() = RoomState(
            code, status, stateVersion, livekitRoom, video, mode, lives, bornFrom, hostUserId,
            pendingInstanceId, participants, messages, round,
        )
}

@Serializable
data class GuessResult(
    val verdict: String,
    /** On a miss: the player the database knows by that name, if any. */
    val known: String? = null,
    /** A miss whose name has just been queued for a Wikipedia lookup, and
     *  which can still land on THIS board and score. */
    val checking: Boolean = false,
    /** A miss the server cannot stand behind. See [ReplayGuess.unconfirmed]. */
    val unconfirmed: Boolean = false,
    val rank: Int? = null,
    val value: Double? = null,
    val unit: String? = null,
    val name: String? = null,
    val replayed: Boolean = false,
    val stateVersion: Int = 0,
    val complete: Boolean = false,
    /** The board this guess just changed, as the poll would have returned it
     *  a round trip later. Defaulted so a phone on an older build than the
     *  server — and one talking to a server older than this — still decodes. */
    val state: RoomState? = null,
)

@Serializable
data class LivekitCredentials(
    val url: String,
    val roomName: String,
    val identity: String,
    val slot: Int,
    val token: String,
)

@Serializable
data class TokenPair(
    val accessToken: String,
    val refreshToken: String,
)

/** A round in the pool the host picks from. Only Football has a schedule, so
 *  the date is optional — a geography round has never been on a calendar. */
@Serializable
data class PoolRound(
    val date: String? = null,
    val roundId: Int,
    val title: String,
    val metric: String,
    val category: String? = null,
    /** Which [RoundType] it belongs to. */
    val type: String? = null,
    /** How big a pool the round draws its ten from. */
    val answerCount: Int = 0,
    /** "easy" / "medium" / "hard", decided by the server from [answerCount].
     *  Served rather than worked out here so two apps cannot label the same
     *  round two different ways. A String rather than an enum because a value
     *  this build has never heard of must not fail the whole list's decode. */
    val difficulty: String? = null,
    /** How many times this round has been played, in any room. */
    val playedCount: Int = 0,
    /** When it was last played, as a UTC `yyyy-MM-dd HH:mm:ss` from SQLite. */
    val lastPlayedAt: String? = null,
) {
    val played: Boolean get() = playedCount > 0

    val grade: RoundGrade? get() = RoundGrade.of(difficulty)
}

/** How hard a round is, for the one line of UI that says so.
 *
 *  Hard is the SMALL pool, which reads backwards until you have played one: a
 *  category with barely ten members is thin because it is obscure, and having
 *  every qualifying name on the board is no help when you cannot think of the
 *  tenth. See difficultyOf in services/tenable.ts. */
enum class RoundGrade(val label: String) {
    EASY("Easy"), MEDIUM("Medium"), HARD("Hard");

    companion object {
        fun of(raw: String?): RoundGrade? = when (raw) {
            "easy" -> EASY
            "medium" -> MEDIUM
            "hard" -> HARD
            else -> null
        }
    }
}

/** One of the games Tenable is made of. Served rather than hardcoded, so a new
 *  category does not need an app release. */
@Serializable
data class TenableCategory(
    val slug: String,
    val label: String,
    val description: String = "",
    val rounds: Int = 0,
)

@Serializable
data class FrozenRound(
    val instanceId: Int,
    val title: String,
    val status: String,
)

/** A seat in a room: the code, plus the token that says which seat. */
@Serializable
data class Seat(
    val code: String,
    val participantId: Int,
    val token: String,
)

@Serializable
data class StateBroadcast(
    @SerialName("stateVersion") val stateVersion: Int = 0,
)

// ── Player card ─────────────────────────────────────────────────────────────

// The same payload the web game's player modal reads, from
// GET /api/footballers/:id/card. That route predates the apps and speaks
// snake_case; the web client decodes it as it stands, so the names are mapped
// here rather than changed on the server.
@Serializable
data class CardStint(
    val years: String = "",
    val club: String = "",
    val apps: Int? = null,
    val goals: Int? = null,
    @SerialName("stint_type") val stintType: String = "senior",
) {
    val isInternational: Boolean get() = stintType == "international"
    val isYouth: Boolean get() = stintType == "youth"

    /** "47 (18)", or just the appearances when the goals are unknown. */
    val appsGoals: String get() = (apps ?: 0).let { if (goals != null) "$it ($goals)" else "$it" }

    /**
     * Wikipedia marks a loan with a leading arrow and/or a "(loan)" suffix,
     * and a trial with "(trial)". The row shows the club and the tag apart,
     * so strip them off the name rather than printing it raw.
     */
    val clubName: String
        get() = club.removePrefix("→").replace(Regex("""\s*\((loan|trial)\)""", RegexOption.IGNORE_CASE), "").trim()

    val tag: String?
        get() = when {
            club.startsWith("→") || club.contains("(loan)", true) -> "loan"
            club.contains("(trial)", true) -> "trial"
            else -> null
        }
}

/** One trophy and how many times he won it. The name is the trophy alone —
 * "Champions League", not "3 Champions Leagues" — because the card prints the
 * count in its own column. */
@Serializable
data class CardHonour(
    val name: String = "",
    val count: Int = 0,
)

@Serializable
data class FootballerCard(
    val id: Int = 0,
    val name: String = "",
    @SerialName("full_name") val fullName: String? = null,
    val born: String? = null,
    val birthplace: String? = null,
    @SerialName("height_cm") val heightCm: Int? = null,
    val position: String? = null,
    val nationality: String? = null,
    val stints: List<CardStint> = emptyList(),
    /// Already in the order the card prints them and already stripped of the
    /// ones he never won — the server decides both, so the three cards cannot
    /// drift into three different orders. Defaulted empty, so a card from a
    /// server that predates the field still decodes.
    val honours: List<CardHonour> = emptyList(),
) {
    val youth: List<CardStint> get() = stints.filter { it.isYouth }
    // Everything that is neither, rather than everything that is not
    // international — a youth row arriving would otherwise have been filed
    // as a senior spell, which is the one thing it must never be.
    val senior: List<CardStint> get() = stints.filter { !it.isInternational && !it.isYouth }
    val international: List<CardStint> get() = stints.filter { it.isInternational }
}

@Serializable
data class PushRegistration(
    val secret: String,
    val muted: Boolean = false,
)

@Serializable
data class MuteResult(val muted: Boolean = false)

// ── Player lookup ───────────────────────────────────────────────────────────

/**
 * One hit from the in-room player search. A name and just enough beside it to
 * tell two men with the same one apart.
 */
@Serializable
data class PlayerLookupResult(
    val id: Int = 0,
    val name: String = "",
    val nationality: String? = null,
    val position: String? = null,
    val photoUrl: String? = null,
    val club: String? = null,
    val years: String? = null,
)

// ── History ─────────────────────────────────────────────────────────────────

/**
 * One answer as it stood when the round ended.
 *
 * [foundBy] is the name of whoever said it, or null for one nobody got —
 * which is the whole reason anybody opens this screen.
 */
@Serializable
data class HistoryAnswer(
    val rank: Int = 0,
    val name: String = "",
    val value: Double = 0.0,
    val unit: String? = null,
    val display: String? = null,
    val nationality: String? = null,
    val photoUrl: String? = null,
    val footballerId: Int? = null,
    /** Whether this was one of the ten the board was asking for. False is the
     *  ranked tail — frozen with the round, ranked below the board, never
     *  answerable. Listed because "who was eleventh" is the argument the room
     *  is having anyway, and kept apart because a name nobody could have
     *  scored is not a name anybody missed. */
    val onBoard: Boolean = true,
    val foundBy: String? = null,
    /** Who said it and got a near miss for it. Only ever set on a tail row.
     *  Separate from [foundBy] because the two are opposite results, and the
     *  row draws them in the two colours the room already saw live: green for
     *  the hit, amber for the near miss. */
    val nearedBy: String? = null,
    /** Nobody had ever recorded this man until somebody in this round said
     *  his name, and the game went and looked him up. A fact about the round
     *  rather than about the player: the next time he comes up he is in the
     *  database like everybody else. Defaulted so a round reviewed against an
     *  older server still decodes. */
    val discovered: Boolean = false,
) {
    val found: Boolean get() = foundBy != null

    /** The country this answer stands for, on a board of countries, and ""
     *  on every other board. The sort key of the review screen there. */
    val nation: String get() = nationality ?: display ?: ""

}

@Serializable
data class HistoryRound(
    val instanceId: Int = 0,
    val seq: Int = 0,
    val title: String = "",
    val metric: String = "",
    val category: String = "football",
    val ordered: Boolean = true,
    val target: Int = 10,
    /** How many of the ten were named. The score. */
    val found: Int = 0,
    /** How much of an unordered pool is not listed, because it was capped. */
    val more: Int = 0,
    /** A board whose ten slots are ten COUNTRIES, named by naming a player.
     *  The review of one is a review of countries: grouped by whether the
     *  country was named, and in alphabetical order of the country, rather
     *  than in a rank the round never had. */
    val perNation: Boolean = false,
    val answers: List<HistoryAnswer> = emptyList(),
) {
    val score: String get() = "$found of $target"
}

@Serializable
data class HistoryPage(val rounds: List<HistoryRound> = emptyList())

/** One of the games this person is in, for choosing between them. */
@Serializable
data class RoomSummary(
    val code: String,
    val name: String? = null,
    val participantId: Int,
    val participantToken: String,
    val isHost: Boolean = false,
    val players: List<String> = emptyList(),
    val roundTitle: String? = null,
    val live: Boolean = false,
    val yourTurn: Boolean = false,
) {
    val seat: Seat get() = Seat(code, participantId, participantToken)

    /** What to call it: the host's name for it, or who is in it. */
    val title: String
        get() = when {
            !name.isNullOrBlank() -> name
            players.isEmpty() -> "Just you"
            players.size == 1 -> "With ${players[0]}"
            else -> "With ${players.dropLast(1).joinToString(", ")} and ${players.last()}"
        }

    val detail: String
        get() = (if (isHost) "Hosting" else "Playing") + " \u00B7 " + (roundTitle ?: "No round yet")
}

/** Which notifications this phone gets. The wording is the server's. */
@Serializable
data class PushSettings(val muted: Boolean, val groups: List<PushGroup>)

@Serializable
data class PushGroup(val key: String, val label: String, val detail: String, val on: Boolean)

/** What a host picks from first, before any single round. */
@Serializable
data class RoundType(
    val slug: String,
    val label: String,
    val example: String,
    /** What the board asks for: "Top ten", "Any ten" and so on. */
    val kind: String,
    val rounds: Int,
)

const val MODE_COLLABORATE = "collaborate"
const val MODE_TURNS = "turns"

/** What a host chooses before a game exists. None of it can change after. */
data class GameRules(
    val video: Boolean = true,
    val mode: String = MODE_COLLABORATE,
    /** Wrong answers allowed each round. Null is unlimited. */
    val lives: Int? = null,
    /** Only players born in or after this year, for people too young to know
     *  the rest. Null is everybody. */
    val bornFrom: Int? = null,
) {
    val bornDetail: String
        get() = if (bornFrom == null) "Players from every era. Pick a year to leave out older ones."
        else "Answers are only players born in $bornFrom or later, so nobody\u2019s stuck on names from before their time."

    val modeDetail: String
        get() = if (mode == MODE_TURNS) TURNS_DETAIL else COLLABORATE_DETAIL

    val livesDetail: String
        get() = when {
            lives == null -> "Get as many wrong as you like."
            mode == MODE_TURNS -> "Each player gets their own, every round."
            else -> "Shared by the room. Lose them all and the round is over."
        }

    companion object {
        const val COLLABORATE_DETAIL = "Everyone guesses at once, as a team."
        const val TURNS_DETAIL =
            "One player at a time. You\u2019ll get a notification when it\u2019s your go."
        val LIVES = 1..5

        /** Newest first, which is the end anybody using this is looking for. */
        val BIRTH_YEARS = (1960..2005).reversed().toList()

        fun bornLabel(year: Int?) = year?.let { "$it onwards" } ?: "Any year"
    }
}

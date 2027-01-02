package com.guessthelist.app

import android.content.Context
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/**
 * Every seat this phone holds, and which one is on screen.
 *
 * Looking at another game puts one down without giving it up; only leaving
 * does that. A seat outlives the process, so a kill does not cost a guest
 * their slot — and with it their tile position in whatever gets recorded.
 */
object SeatStore {
    private const val CURRENT = "seat"
    private const val ALL = "seats"

    private fun prefs(context: Context) = context.getSharedPreferences("gtl", Context.MODE_PRIVATE)

    /** The seat on screen when the app was last open, if it was in a game. */
    fun current(context: Context): Seat? =
        prefs(context).getString(CURRENT, null)?.let { runCatching { Json.decodeFromString<Seat>(it) }.getOrNull() }

    /** The current one counts even where the list has never been written,
     *  which is every phone updating from a build that only knew one. */
    fun all(context: Context): List<Seat> {
        val held = prefs(context).getString(ALL, null)
            ?.let { runCatching { Json.decodeFromString<List<Seat>>(it) }.getOrNull() }.orEmpty()
        val now = current(context) ?: return held
        return if (held.any { it.code == now.code }) held else held + now
    }

    /** Hold this seat, and be the one on screen. */
    fun save(context: Context, seat: Seat) {
        val rest = all(context).filter { it.code != seat.code }
        prefs(context).edit()
            .putString(CURRENT, Json.encodeToString(seat))
            .putString(ALL, Json.encodeToString(rest + seat))
            .apply()
    }

    /** Back to the lobby, still in the game. */
    fun putDown(context: Context) = prefs(context).edit().remove(CURRENT).apply()

    /** Out of the game. */
    fun remove(context: Context, code: String) {
        val rest = all(context).filter { it.code != code }
        val edit = prefs(context).edit().putString(ALL, Json.encodeToString(rest))
        if (current(context)?.code == code) edit.remove(CURRENT)
        edit.apply()
    }
}

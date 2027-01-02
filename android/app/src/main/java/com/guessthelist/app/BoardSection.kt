package com.guessthelist.app

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

// A port of PyramidRow from client/src/pages/TenablePage.tsx, kept faithful to
// it: the same widths, the same two gradients, the same value badge. Three
// clients drawing the same board differently would be three chances for the
// recorded video to match none of them.

internal val GreenTop = Color(0xFF4ADE80)    // tailwind green-400
internal val GreenBottom = Color(0xFF16A34A) // green-600
internal val VioletTop = Color(0xFF8B5CF6)   // violet-500
internal val VioletBottom = Color(0xFF6D28D9) // violet-700

// Revealed by giving up. Deliberately colourless next to the green: the board
// should read at a glance as what you got and what you didn't, and a second
// bright colour would make a missed answer look like a prize.
private val MissedTop = Color(0xFF475569)    // slate-600
private val MissedBottom = Color(0xFF334155) // slate-700

/** 56% at rank 1, widening by 4.9 points a row — the web game's formula. */
private fun widthFraction(rank: Int): Float =
    minOf(1f, (56f + (rank - 1) * 4.9f) / 100f)

@Composable
fun BoardSection(model: RoomViewModel) {
    val round = model.round
    // Which row's clue is on screen. A clue is a dialog rather than text
    // crammed into a capsule, so it can be read, dismissed, and opened again
    // later — the inline version was gone the moment the row was reused, and
    // unreadable before that.
    var showingClue by remember { mutableStateOf<Int?>(null) }
    // Which found player's card is open, as (id, name) so the dialog can show
    // the name while the career loads.
    // The id is nullable: a row can carry a name the board cannot put a
    // footballer to, and that row still opens and says so.
    var showingPlayer by remember { mutableStateOf<Pair<Int?, String>?>(null) }
    // Drives the wave. Counts up forever; each row works out its own moment
    // from it, so there is one timer for the board rather than ten.
    var wave by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(10_000)
            wave += 1
        }
    }
    // Clue ranks this screen has already opened by itself. A clue taken
    // anywhere in the room opens here too, but only once, and never for the
    // ones already on the board when this screen appeared — joining a round
    // mid-way should not fire four dialogs at you.
    var announced by remember { mutableStateOf<Set<Int>?>(null) }
    if (round == null) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Text(
                when {
                    !model.isHost -> "No round yet"
                    model.pendingInstanceId != null -> "Your round is ready. Press Start when everyone\u2019s here."
                    else -> "Choose a round, then Start."
                },
                textAlign = TextAlign.Center,
                color = Color.Gray,
            )
        }
        return
    }

    Column(
        // 32, not 10: the pyramid is 44dp narrower than the screen it sits on,
        // matching iOS. Every row is a fraction of what is left, so the widest
        // loses the full 44 and the narrowest about 25.
        Modifier.fillMaxSize().padding(horizontal = 32.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(5.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // What sits in a given SLOT, which is not the same as a given rank. An
        // ordered board is a ranking: rank 3 belongs in slot 3 and nowhere
        // else. An unordered one — "name any ten of this squad" — has no
        // ranking at all, so the names fill from the top as they are found.
        // The server hands them over already in the order the board wants,
        // which is the only place it can be decided: sorting by rank here made
        // a later answer appear ABOVE an earlier one, because an unordered
        // round's ranks are positions in a pool longer than the board.
        val inOrder = round.board.revealed
        for (rank in 1..round.board.target) {
            val slotAnswer = if (round.board.ordered) {
                round.board.revealed.firstOrNull { it.rank == rank }
            } else {
                inOrder.getOrNull(rank - 1)
            }
            // A clue whose player has been named is not a clue this row has
            // any more -- it points at somebody already on the board.
            val hasClue = round.board.hints.any { it.rank == rank && !it.spent }
            val answered = slotAnswer != null
            PyramidRow(
                rank = rank,
                // A number on an unordered board claims a ranking that is not
                // there, and this one was asking people to name the squad in
                // order of shirt number.
                showsRank = round.board.ordered,
                answer = slotAnswer,
                hasClue = hasClue,
                // Only football rounds have anything behind a blank slot. An
                // authored round's answers are a list somebody typed, with no
                // career to hint at, so a clue there opens an empty card.
                canHint = model.isHost && round.isLive && round.board.category == "football",
                // Bottom to top: rank 10 goes first, rank 1 last. The board
                // reads downwards, so a wave running the other way is
                // movement rather than a second way of reading it.
                waveTick = wave,
                waveDelayMs = ((round.board.target - rank) * 110).toLong(),
                onClue = {
                    // The host takes a clue and their own screen opens it.
                    // Anyone may reopen one already taken, after the round has
                    // ended too.
                    when {
                        // Reopening one already taken — nobody else needs to
                        // see that.
                        hasClue -> showingClue = rank
                        // Not opened here. The clue lands in the event log,
                        // comes back in the next state, and opens from there —
                        // on this screen only, so a host who resyncs mid-tap
                        // still ends up looking at it.
                        model.isHost && round.isLive && !answered -> model.takeHint(rank)
                    }
                },
                // Tapping a row that has a name on it opens that player's
                // career. Anyone can, at any time, including after the round
                // has ended and including on an answer revealed by giving up
                // — the card settles the "who even is that" the board starts.
                // Opens for ANY row with a name on it, including one the board
                // cannot identify: a row that looks tappable and does nothing
                // is worse than one that opens and says it knows nothing.
                onClick = {
                    slotAnswer?.let { showingPlayer = it.footballerId to it.name }
                },
                modifier = Modifier.weight(1f).fillMaxWidth(widthFraction(rank)),
            )
        }
    }

    // The host spends the clue and their own screen opens it, because they
    // asked for it and the round is waiting on them to read it out.
    //
    // Nobody else's does. A sheet that throws itself over the board takes the
    // screen away from whatever its owner was doing — reading the board,
    // halfway through typing a guess — to show them something they did not
    // ask for and can see anyway: the slot's clue button lights up the moment
    // the clue lands, and a push says who gave it away. Those two are the
    // whole of what a guest needs, and they cost nothing to ignore.
    //
    // The bookkeeping still runs for everyone, so a guest who opens a clue
    // later is not told it is new.
    //
    // Counted by WHEN the clue was taken, not which row it is on. A row is not
    // a clue's identity on an unordered board: the answers fill from the top
    // and the clues are re-seated above them, so naming a player moves every
    // clue left on the board down a row. Watching ranks, that reads as a clue
    // nobody took, and the host's screen threw a dialog over the board on
    // somebody else's correct guess.
    val hintTimes = round.board.hints.map { it.tMs }
    LaunchedEffect(hintTimes) {
        val seen = announced
        if (seen == null) {
            announced = hintTimes.toSet()
        } else {
            val fresh = hintTimes.filterNot { seen.contains(it) }
            announced = seen + hintTimes
            if (model.isHost) {
                fresh.maxOrNull()
                    ?.let { t -> round.board.hints.firstOrNull { it.tMs == t } }
                    ?.let { showingClue = it.rank }
            }
        }
    }

    showingClue?.let { rank ->
        ClueDialog(
            rank = rank,
            hint = round.board.hints.firstOrNull { it.rank == rank },
            impliedClues = round.board.impliedClues,
            canReveal = model.isHost && round.isLive,
            onReveal = { model.takeInitials(rank) },
            onRevealField = { key -> model.revealClueField(rank, key) },
            onDismiss = { showingClue = null },
        )
    }

    showingPlayer?.let { (id, name) ->
        PlayerCardDialog(footballerId = id, name = name, onDismiss = { showingPlayer = null })
    }
}

// One row of a clue, whatever is on the right of it.
//
// The height is fixed rather than left to the content because the content
// changes size: a fact is a line of text and a Reveal is a button half again
// as tall, so rows sized to fit made the sheet a ladder of uneven rungs —
// everything already given sitting tight, everything still hidden spaced
// apart — and gave the whole dialog a jolt every time a fact was handed over.
//
// One composable rather than the same modifier written at each of the three
// call sites, which is how they came to disagree: the revealed rows were
// written first and plain, and the min height arrived later with the buttons
// that needed it.
@Composable
private fun ClueRow(label: String, value: @Composable () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 40.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = Color.Gray, fontSize = 14.sp)
        value()
    }
}

// A clue, laid out as the few facts it actually is. The capsule version ran
// them together on one line inside a shape that had no room for them, at a
// size that shrank with the board.
@Composable
private fun ClueDialog(
    rank: Int,
    hint: TakenHint?,
    impliedClues: List<String>,
    /** Whether the person reading this can spend the initials on it: the
     *  host, in a round that is still being played. */
    canReveal: Boolean,
    onReveal: () -> Unit,
    /** Hands over one more fact. The server decides what the key may be. */
    onRevealField: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    // Transfer fields first: on a transfer round they are the answer's whole
    // context, and the career fields below are mostly absent.
    val fields = listOf(
        "fee" to "Fee", "fromClub" to "From", "toClub" to "To",
        "nationality" to "Nationality", "position" to "Position", "years" to "Years",
        "club" to "Club", "squadNumber" to "Shirt", "age" to "Age",
        // Never both: the server sends one or the other, so a player who has
        // died gets a row that says so instead of an age he never reached.
        "ageAtDeath" to "Age at death",
    )
    // A clue that restates the question is not a clue: if the round is
    // "Italian forwards", nationality and position are already known.
    val rows = fields.mapNotNull { (key, label) ->
        if (impliedClues.contains(key)) null else hint?.display(key)?.let { label to it }
    }
    // The facts this answer still has, which the host can hand over one at a
    // time. The server decides what is on offer and in what order; this only
    // has to put the labels on them.
    val pending = (hint?.hidden ?: emptyList()).mapNotNull { key ->
        fields.firstOrNull { it.first == key }?.let { key to it.second }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Clue for $rank") },
        text = {
            // One column rather than two branches, because the initials row
            // belongs on a clue with nothing else in it most of all: a round
            // that has already told you the nationality and the position has
            // nothing left to give except the name.
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                rows.forEach { (label, value) ->
                    ClueRow(label) {
                        Text(value, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    }
                }
                // What is given sits above what is not, so the dialog reads
                // as a clue filling in rather than a form with gaps. Each of
                // these is spent the moment it is pressed: a button for the
                // host, and for everybody else the fact that there IS one —
                // a clue the room cannot tell is there is a clue nobody will
                // think to ask for.
                pending.forEach { (key, label) ->
                    ClueRow(label) {
                        if (canReveal) Button(onClick = { onRevealField(key) }) { Text("Reveal") }
                        else Text("Hidden", color = Color.DarkGray, fontSize = 15.sp)
                    }
                }
                // The one clue the host decides on at the time. Everything
                // above it was settled when the round was frozen; this is
                // spent, so it is a button until somebody presses it and a
                // fact afterwards.
                ClueRow("Initials") {
                    val initials = hint?.initials
                    when {
                        initials != null ->
                            Text(initials, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        canReveal -> Button(onClick = onReveal) { Text("Reveal") }
                        // Said rather than left out, so the room knows there
                        // is one more thing to ask the host for.
                        else -> Text("Hidden", color = Color.DarkGray, fontSize = 15.sp)
                    }
                }
                if (rows.isEmpty() && pending.isEmpty()) {
                    Text(
                        "Everything else known about this one is already in the question.",
                        color = Color.Gray,
                        fontSize = 13.sp,
                    )
                }
            }
        },
        // An X, not "Done": there is nothing to be done here. The dialog
        // shows a clue and the only thing you can do with it is close it.
        confirmButton = {
            IconButton(onClick = onDismiss) {
                Icon(Icons.Filled.Close, contentDescription = "Close")
            }
        },
    )
}

@Composable
private fun PyramidRow(
    rank: Int,
    showsRank: Boolean,
    answer: RevealedAnswer?,
    /** Whether a clue has been taken. The clue itself lives in the dialog. */
    hasClue: Boolean,
    canHint: Boolean,
    /** Bumped once every ten seconds for the whole board. */
    waveTick: Int,
    /** This row's place in the wave, behind the one below it. */
    waveDelayMs: Long,
    /** Takes the clue, or reopens one already taken. */
    onClue: () -> Unit,
    /** Opens the player's career. Only does anything on a row with a name. */
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    // 0 at rest, 1 at the top of this row's part of the wave.
    val lift = remember { Animatable(0f) }
    LaunchedEffect(waveTick) {
        if (waveTick == 0) return@LaunchedEffect
        delay(waveDelayMs)
        // Up a little faster than it comes down, so it reads as a rise and a
        // settle rather than a pulse. Slower than the first attempt, which
        // crossed the board quickly enough that you saw a flicker rather than
        // something travelling.
        lift.animateTo(1f, tween(280, easing = LinearEasing))
        lift.animateTo(0f, tween(420, easing = LinearEasing))
    }
    val brush = when {
        answer == null -> Brush.verticalGradient(listOf(VioletTop, VioletBottom))
        answer.missed -> Brush.verticalGradient(listOf(MissedTop, MissedBottom))
        else -> Brush.verticalGradient(listOf(GreenTop, GreenBottom))
    }

    val interaction = remember { MutableInteractionSource() }
    val holding by interaction.collectIsPressedAsState()
    // Whether this row offers a clue at all.
    //
    // The host sees one on every blank slot, because spending it is theirs to
    // decide. Everybody else sees one only where a clue has already been
    // taken — a button they cannot press is not information, it is a tease,
    // and the room finding out which rows the host CONSIDERED is not
    // something the game should leak.
    val showsClueButton = answer == null && (canHint || hasClue)
    // A row that does nothing must not shrink under the finger and promise
    // that it does. Only a found row is pressable now; a blank one carries a
    // button instead.
    val scale by animateFloatAsState(
        targetValue = if (holding && answer != null) 0.97f else 1f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMediumLow),
        label = "press",
    )
    val haptics = LocalHapticFeedback.current

    Box(
        modifier = modifier
            .graphicsLayer {
                val s = if (holding && answer != null) scale else scale * (1f + 0.055f * lift.value)
                scaleX = s; scaleY = s
            }
            .clip(CircleShape)
            .background(brush)
            // Tap a row you have found to read that player's career. A blank
            // row has no gesture: its clue is a button, not a hold.
            .clickable(
                interactionSource = interaction,
                indication = null,
                enabled = answer != null,
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) {
        // The row stands up and sits back down, like someone in the wave: a
        // little bigger and a little brighter, then back. A band of light
        // sliding across was tried first and read as a sheen ON the row
        // rather than the row itself moving.
        if (lift.value > 0f) {
            Box(Modifier.matchParentSize().background(Color.White.copy(alpha = 0.16f * lift.value)))
        }

        when {
            answer != null -> Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(7.dp),
                modifier = Modifier.padding(horizontal = 12.dp),
            ) {
                Text(
                    answer.name.uppercase(),
                    fontSize = 14.sp,
                    fontFamily = AppFonts.Display,
                    color = if (answer.missed) Color.White.copy(alpha = 0.75f) else Color.White,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                val flag = answer.flag
                val country = answer.display
                if (flag != null && country != null) {
                    FlagBadge(flag, country)
                } else valueText(answer)?.let { badge ->
                    Box(
                        Modifier
                            .sizeIn(minWidth = 24.dp, minHeight = 22.dp)
                            .clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.35f))
                            .padding(horizontal = 6.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(badge, fontSize = 11.sp, fontFamily = AppFonts.Display, color = Color.White)
                    }
                }
            }
            // The rank stays centred on the row rather than being pushed
            // along by the button, so the column of numbers reads straight
            // down whether or not a row has a clue on it.
            showsRank -> Text(
                "$rank",
                fontSize = 17.sp,
                fontFamily = AppFonts.Display,
                color = Color.White.copy(alpha = 0.95f),
            )
            else -> Unit
        }

        if (showsClueButton) {
            Box(Modifier.matchParentSize(), contentAlignment = Alignment.CenterEnd) {
                ClueButton(
                    taken = hasClue,
                    rank = rank,
                    onClue = onClue,
                    modifier = Modifier.padding(end = 8.dp),
                )
            }
        }
    }
}

/** Solid once the clue is up, faint while it is still the host's to spend —
 *  so a host glancing down the board can see what they have already given
 *  away without opening anything.
 *
 *  Spending one is a hold; opening one already spent is a tap. The two are
 *  not the same act and must not cost the same: a clue is given to the whole
 *  room and cannot be taken back, and the host's thumb passes over ten of
 *  these looking for the row they want. Reopening is free, so it stays a tap.
 *
 *  The word stays "Clue" either way. It names the thing, which does not
 *  change; the gesture is taught by the pill shrinking under the hold and by
 *  the screen-reader label, not by relabelling the button mid-round. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ClueButton(taken: Boolean, rank: Int, onClue: () -> Unit, modifier: Modifier = Modifier) {
    val haptics = LocalHapticFeedback.current
    val interaction = remember { MutableInteractionSource() }
    val holding by interaction.collectIsPressedAsState()
    // Shrinks while the host holds it, so the half-second before a clue
    // appears is not spent wondering whether the hold registered.
    val scale by animateFloatAsState(
        targetValue = if (holding && !taken) 0.94f else 1f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMediumLow),
        label = "cluePress",
    )
    Box(
        modifier
            .graphicsLayer { scaleX = scale; scaleY = scale }
            // Nearly the height of the row it sits in. A short pill on a tall
            // row reads as a label printed on the capsule rather than
            // something to press.
            .height(30.dp)
            .clip(CircleShape)
            .background(if (taken) Color.White.copy(alpha = 0.92f) else Color.Black.copy(alpha = 0.28f))
            .combinedClickable(
                interactionSource = interaction,
                indication = null,
                onLongClick = {
                    if (!taken) {
                        // Causality: fired on the event that opens the clue,
                        // not on the touch that requested it.
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        onClue()
                    }
                },
                onClick = {
                    // Nothing to open yet. Said with a bump rather than
                    // silence, because a button that ignores a tap and a
                    // button that is broken look identical.
                    haptics.performHapticFeedback(
                        if (taken) HapticFeedbackType.TextHandleMove else HapticFeedbackType.LongPress,
                    )
                    if (taken) onClue()
                },
            )
            .padding(horizontal = 11.dp)
            .semantics {
                contentDescription =
                    if (taken) "Open the clue for $rank" else "Hold to take a clue for $rank"
            },
        contentAlignment = Alignment.Center,
    ) {
        Text(
            "Clue",
            fontSize = 11.sp,
            fontFamily = AppFonts.Display,
            color = if (taken) VioletBottom else Color.White,
        )
    }
}

/** What goes in the badge, or nothing at all. */
/**
 * A country, as its flag, with its name a tap away.
 *
 * The badge is a few millimetres wide at the end of a row, and the countries
 * football is made of are "Bosnia and Herzegovina" and "Trinidad and Tobago"
 * — names that wrapped onto two lines and pushed the player off his own row.
 * A flag is the one way to say Czech Republic in the space available.
 *
 * It costs a tap to read the word, which is why the word is still reachable:
 * a flag you do not recognise is worse than a name you cannot fit, and
 * plenty of these are flags most people could not name. The tooltip is the
 * same one a near miss gets in the guess feed, for the same reason — a
 * second kind of tooltip would be a second thing to learn.
 *
 * The badge takes its own tap, so the row underneath still opens the career.
 */
/**
 * The flag itself: a character, or one of the two the app carries as a
 * picture because Unicode has none — Northern Ireland, which is not one of
 * the three subdivisions Unicode encodes, and Yugoslavia, which has ended.
 * The server marks those with an `asset:` name; the app knows no other
 * geography, and a client that printed the mark as text would put
 * "asset:yugoslavia" on the board.
 *
 * Both are drawn to the same HEIGHT as an emoji flag rather than the same
 * width, because that is what makes them read as flags in a row of flags:
 * real ones are not all one shape, and the Ulster banner is twice as wide as
 * it is tall.
 */
@Composable
private fun FlagMark(flag: String) {
    if (flag.startsWith("asset:")) {
        Image(
            painter = painterResource(
                if (flag == "asset:yugoslavia") R.drawable.flag_yugoslavia
                else R.drawable.flag_northern_ireland,
            ),
            contentDescription = null,
            modifier = Modifier
                .height(14.dp)
                .clip(RoundedCornerShape(1.5.dp))
                // A hairline, because both of these are mostly white and
                // would otherwise bleed into the badge behind them.
                .border(0.5.dp, Color.White.copy(alpha = 0.3f), RoundedCornerShape(1.5.dp)),
        )
    } else {
        // Bigger than the number it replaces: a flag is a picture, and at
        // 11sp the difference between two tricolours is nothing. No display
        // font — the flags live in the system's emoji font and asking for
        // another one loses them.
        Text(flag, fontSize = 15.sp, color = Color.White)
    }
}

@Composable
private fun FlagBadge(flag: String, country: String) {
    var naming by remember(country) { mutableStateOf(false) }
    val haptics = LocalHapticFeedback.current

    Box {
        Box(
            Modifier
                // A 30x22 badge is half the size a thumb is owed, so the tap
                // area is grown past the paint rather than the paint past
                // what the row can spare.
                .clip(CircleShape)
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                ) {
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    naming = !naming
                }
                .padding(vertical = 6.dp, horizontal = 2.dp),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier
                    .sizeIn(minWidth = 30.dp, minHeight = 22.dp)
                    .clip(CircleShape)
                    .background(Color.Black.copy(alpha = 0.35f))
                    .padding(horizontal = 6.dp),
                contentAlignment = Alignment.Center,
            ) {
                FlagMark(flag)
            }
        }
        if (naming) ChipTip(country, Color.Black)
    }
}

private fun valueText(answer: RevealedAnswer): String? =
    badgeText(answer.value, answer.unit, answer.display)

/**
 * What a value badge reads, or nothing at all.
 *
 * Shared rather than per-screen because the board is not the only surface
 * that shows one, and the review had its own copy of this that had quietly
 * drifted: it dropped the number whenever the round carried no unit, which is
 * every football round, so a whole game's worth of appearances and goals
 * never appeared. One answer must not read two ways in one app, and the only
 * way to mean that is one function.
 */
internal fun badgeText(value: Double, unit: String?, display: String?): String? {
    // A shirt number is not a score. On a squad round the board is not ranked
    // by it — it is not ranked by anything — so putting "8 shirt" next to a
    // name states a fact nobody asked for and makes the row look like it
    // placed eighth.
    if (unit == "shirt") return null
    // A transfer fee is a price, not a count. "37500000 fee" is unreadable at
    // a glance and wraps the badge onto two lines; "37.5m" is the number
    // people actually say.
    if (unit == "fee") return money(value)
    // An authored round already knows how its number should read, and the raw
    // one would not fit the badge: 17098246 km² is not a thing anybody can take
    // in at a glance.
    display?.takeIf { it.isNotEmpty() }?.let { return it }
    val number = value.toInt().toString()
    // No unit and no number is an unordered round — "name any ten of these" is
    // not ranked by anything, and a zero next to a correct answer reads as
    // having scored nothing.
    if (unit.isNullOrEmpty()) return if (value == 0.0) null else number
    return "$number $unit"
}

/** A fee as people say it: 37.5m, 25m, 900k. No currency symbol — the board
 *  carries only the amount, and the written fee is in the clue. */
internal fun money(value: Double): String {
    fun trim(v: Double, suffix: String): String =
        if (v == Math.floor(v)) "${v.toInt()}$suffix" else String.format("%.1f%s", v, suffix)
    return when {
        value >= 1_000_000 -> trim(value / 1_000_000, "m")
        value >= 1_000 -> trim(value / 1_000, "k")
        else -> value.toInt().toString()
    }
}

/** The number beside a near miss's placing, for the feed's chip and the
 *  guesser's toast alike. They were two copies, and the rule that a zero with
 *  no unit means "this round has no number" reached only the chip, so the
 *  toast still read "12th, 0 goals" on a Ballon d'Or ranking. */
internal fun placingStat(value: Double, unit: String?, metric: String?): String? {
    if (unit == "shirt") return null
    if (unit == "fee") return money(value)
    if (unit.isNullOrEmpty() && value == 0.0) return null
    // `unit` is only set for the odd metrics. On an ordinary round the metric
    // IS the unit — and "none" is the marker an authored round carries, not a
    // word to print.
    val word = unit?.takeIf { it.isNotEmpty() } ?: metric.orEmpty().takeIf { it != "none" }.orEmpty()
    val number = value.toInt().toString()
    return if (word.isEmpty()) number else "$number $word"
}

package com.guessthelist.app

import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Checklist
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.FormatListNumbered
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.Keyboard
import androidx.compose.material.icons.filled.Lightbulb
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material.icons.filled.ViewAgenda
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private enum class Step {
    INTRO, ROUNDS, ACCOUNT, SETTINGS, PICK, INVITE;

    /** Which of the three dots this step sits under. */
    val slide: Int get() = minOf(ordinal, 2)
}

private val Muted = Color.White.copy(alpha = 0.7f)
private val Amber = Color(0xFFFABF24)

// The introduction: what the game is, what a round can be, then a real first
// game set up with the host rather than described to them. The mirror of iOS's
// OnboardingView.
//
// Nothing reaches the server until "Create game" except the account, so
// backing out half way leaves no empty room behind.
@Composable
fun OnboardingScreen(model: RoomViewModel, onDone: () -> Unit) {
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()

    var step by remember { mutableStateOf(Step.INTRO) }
    // The steps on the last slide. Somebody already signed in is not asked to
    // sign in again.
    var setup by remember { mutableStateOf(listOf(Step.ACCOUNT, Step.SETTINGS, Step.PICK, Step.INVITE)) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var hasAccount by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var rules by remember { mutableStateOf(GameRules()) }

    var starters by remember { mutableStateOf<List<PoolRound>>(emptyList()) }
    var startersFailed by remember { mutableStateOf(false) }
    var startersTry by remember { mutableIntStateOf(0) }
    var picked by remember { mutableStateOf<PoolRound?>(null) }
    var browsing by remember { mutableStateOf(false) }

    LaunchedEffect(startersTry, rules.bornFrom) {
        startersFailed = false
        // A round chosen for one set of players may not work for another.
        starters = emptyList()
        picked = null
        try {
            starters = Api.starterRounds(rules.bornFrom)
        } catch (e: CancellationException) {
            // Overtaken by another change of year, which loads its own.
            throw e
        } catch (_: Exception) {
            startersFailed = true
        }
    }

    fun go(to: Step) { focus.clearFocus(); error = null; step = to }

    fun run(body: suspend () -> Unit) {
        focus.clearFocus()
        error = null
        busy = true
        scope.launch {
            try { body() } catch (e: Exception) { error = Api.humanMessage(e) }
            busy = false
        }
    }

    suspend fun loadName(isNew: Boolean) {
        if (name.isNotEmpty()) return
        // A new account's name is only the front of its email address, which
        // is not worth offering back.
        name = Push.displayName(context)
            ?: model.accessToken?.takeIf { !isNew }
                ?.let { runCatching { Api.account(it).displayName }.getOrNull() }
                .orEmpty()
    }

    fun beginSetup() {
        val signedIn = model.accessToken != null
        setup = listOf(Step.ACCOUNT, Step.SETTINGS, Step.PICK, Step.INVITE).drop(if (signedIn) 1 else 0)
        go(setup[0])
        if (signedIn) scope.launch { loadName(isNew = false) }
    }

    fun back() {
        if (busy) return
        val before = setup.getOrNull(setup.indexOf(step) - 1)
        when {
            step == Step.ROUNDS -> go(Step.INTRO)
            before != null && !(before == Step.ACCOUNT && model.accessToken != null) -> go(before)
            else -> go(Step.ROUNDS)
        }
    }

    fun primary() {
        when (step) {
            Step.INTRO -> go(Step.ROUNDS)
            Step.ROUNDS -> beginSetup()
            Step.ACCOUNT -> run {
                val address = email.trim()
                model.signedIn(if (hasAccount) Api.signIn(address, password) else Api.signUp(address, password))
                password = ""
                loadName(isNew = !hasAccount)
                go(Step.SETTINGS)
            }
            Step.SETTINGS -> run {
                // Before the room exists: creating it copies the name onto the
                // host's card, and a rename afterwards would miss it.
                val token = model.accessToken ?: return@run go(Step.ACCOUNT)
                val chosen = name.trim().take(30)
                Api.setDisplayName(chosen, token)
                Push.noteDisplayName(context, chosen)
                go(Step.PICK)
            }
            Step.PICK -> run {
                val token = model.accessToken ?: return@run go(Step.ACCOUNT)
                val round = picked ?: return@run
                val joined = Api.createRoom(token, Push.token(context), rules, Push.secret(context))
                Push.adoptSecret(context, joined.deviceSecret)
                val ready = model.hostFirstGame(joined, round.roundId)
                go(Step.INVITE)
                if (!ready) error = "That round wouldn\u2019t load. You can choose another once you\u2019re in."
            }
            Step.INVITE -> onDone()
        }
    }

    val canContinue = when (step) {
        Step.ACCOUNT -> EMAIL.matches(email.trim()) && password.length >= (if (hasAccount) 1 else 8)
        Step.SETTINGS -> name.isNotBlank()
        Step.PICK -> picked != null
        else -> true
    }

    // No way back out of the invite: the room exists by then.
    BackHandler(enabled = step != Step.INTRO) { if (step != Step.INVITE) back() }

    Column(Modifier.fillMaxSize().background(Color(0xFF0A0A0C)).safeDrawingPadding()) {
        Box(Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 8.dp)) {
            Row(
                Modifier.align(Alignment.Center).clearAndSetSemantics {
                    contentDescription = "Slide ${step.slide + 1} of 3"
                },
                horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                repeat(3) { i ->
                    val on = i == step.slide
                    Box(
                        Modifier
                            .size(width = if (on) 20.dp else 7.dp, height = 7.dp)
                            .clip(RoundedCornerShape(50))
                            .background(Color.White.copy(alpha = if (on) 0.95f else 0.25f)),
                    )
                }
            }
            if (step != Step.INTRO && step != Step.INVITE) {
                IconButton(onClick = ::back, enabled = !busy, modifier = Modifier.align(Alignment.CenterStart)) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Muted)
                }
            }
            if (step != Step.INVITE) {
                TextButton(onClick = onDone, enabled = !busy, modifier = Modifier.align(Alignment.CenterEnd)) {
                    Text("Skip", color = Muted, fontSize = 16.sp)
                }
            }
        }

        Crossfade(step, Modifier.weight(1f), label = "step") { shown ->
            Column(
                Modifier
                    .fillMaxSize()
                    // The first two slides are slides, so they swipe. The rest
                    // are forms, where a stray sideways drag should not lose
                    // your place.
                    .pointerInput(shown) {
                        if (shown.slide == 2) return@pointerInput
                        var travelled = 0f
                        detectHorizontalDragGestures(
                            onDragStart = { travelled = 0f },
                            onDragEnd = {
                                if (travelled < -60.dp.toPx()) primary()
                                if (travelled > 60.dp.toPx() && shown == Step.ROUNDS) back()
                            },
                        ) { _, amount -> travelled += amount }
                    }
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                val place = setup.indexOf(shown).takeIf { it >= 0 }?.let { "Step ${it + 1} of ${setup.size}" }
                when (shown) {
                    Step.INTRO -> Intro()
                    Step.ROUNDS -> RoundKinds()

                    Step.ACCOUNT -> {
                        Heading(
                            place,
                            if (hasAccount) "Welcome back" else "Create your account",
                            if (hasAccount) "Sign in to host a game."
                            else "You need one to host. Your mates don’t: they join with a link.",
                        )
                        OutlinedTextField(
                            value = email,
                            onValueChange = { email = it },
                            label = { Text("Email") },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Email, imeAction = ImeAction.Next,
                            ),
                            modifier = Modifier.fillMaxWidth(),
                        )
                        OutlinedTextField(
                            value = password,
                            onValueChange = { password = it },
                            label = { Text("Password") },
                            supportingText = if (hasAccount) null else ({ Text("At least 8 characters") }),
                            singleLine = true,
                            visualTransformation = PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Password, imeAction = ImeAction.Go,
                            ),
                            keyboardActions = KeyboardActions(onGo = { if (canContinue && !busy) primary() }),
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Link(if (hasAccount) "New here? Create an account" else "I already have an account") {
                            hasAccount = !hasAccount
                            error = null
                        }
                    }

                    Step.SETTINGS -> {
                        Heading(place, "Your game", "How will you be playing?")
                        OutlinedTextField(
                            value = name,
                            onValueChange = { name = it },
                            label = { Text("Your name") },
                            supportingText = { Text("This is what your mates will see.") },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(
                                capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done,
                            ),
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Group("How you play") {
                            Choice(Icons.Filled.Groups, "Collaborate", GameRules.COLLABORATE_DETAIL,
                                rules.mode == MODE_COLLABORATE) { rules = rules.copy(mode = MODE_COLLABORATE) }
                            Choice(Icons.Filled.Sync, "Take turns", GameRules.TURNS_DETAIL,
                                rules.mode == MODE_TURNS) { rules = rules.copy(mode = MODE_TURNS) }
                        }
                        Group("Lives") {
                            LivesPicker(rules.lives) { rules = rules.copy(lives = it) }
                            Text(rules.livesDetail, fontSize = 14.sp, color = Muted)
                        }
                        Group("Players born") {
                            BirthYearPicker(rules.bornFrom) { rules = rules.copy(bornFrom = it) }
                            Text(rules.bornDetail, fontSize = 14.sp, color = Muted)
                        }
                        Group("Video") {
                            Choice(Icons.Filled.Videocam, "Video call",
                                "Everyone sees and hears each other in the app.",
                                rules.video) { rules = rules.copy(video = true) }
                            Choice(Icons.Filled.ViewAgenda, "Just the board",
                                "No camera or microphone. Good if you’re in the same room.",
                                !rules.video) { rules = rules.copy(video = false) }
                        }
                        Text(
                            "You can’t change these once the game is created.",
                            fontSize = 13.sp, color = Color.White.copy(alpha = 0.6f),
                        )
                    }

                    Step.PICK -> {
                        Heading(place, "Pick your first round", "These are good ones to start with.")
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            // A round found by browsing goes on top, so the
                            // thing that is selected is always on screen.
                            val rows = (listOfNotNull(picked) + starters).distinctBy { it.roundId }
                                .let { all -> if (starters.any { it.roundId == picked?.roundId }) starters else all }
                            rows.forEach { round ->
                                RoundRow(round, picked?.roundId == round.roundId, enabled = !busy) { picked = round }
                            }
                            if (starters.isEmpty() && !startersFailed) {
                                Box(Modifier.fillMaxWidth().height(120.dp), contentAlignment = Alignment.Center) {
                                    CircularProgressIndicator(color = Color.White)
                                }
                            }
                            if (startersFailed) {
                                Link("Couldn’t load the suggestions. Try again") { startersTry++ }
                            }
                        }
                        TextButton(onClick = { browsing = true }, enabled = !busy) {
                            Icon(Icons.Filled.Search, contentDescription = null, tint = GreenTop)
                            Spacer(Modifier.width(8.dp))
                            Text("Browse by round type", color = GreenTop, fontWeight = FontWeight.SemiBold)
                        }
                    }

                    Step.INVITE -> Invite(model, place)
                }
            }
        }

        Column(
            Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            (error ?: model.error.takeIf { step == Step.INVITE })?.let {
                Text(it, color = Color(0xFFF77070), fontSize = 14.sp, textAlign = TextAlign.Center)
            }
            Box(
                Modifier
                    .fillMaxWidth()
                    .height(52.dp)
                    .alpha(if (canContinue) 1f else 0.4f)
                    .clip(RoundedCornerShape(50))
                    .background(Brush.verticalGradient(listOf(VioletTop, VioletBottom)))
                    .clickable(enabled = canContinue && !busy, role = Role.Button) { primary() },
                contentAlignment = Alignment.Center,
            ) {
                if (busy) {
                    CircularProgressIndicator(Modifier.size(22.dp), color = Color.White, strokeWidth = 2.dp)
                } else {
                    Text(
                        when (step) {
                            Step.INTRO -> "Next"
                            Step.ROUNDS -> "Set up my first game"
                            Step.ACCOUNT -> if (hasAccount) "Sign in" else "Create account"
                            Step.SETTINGS -> "Choose a round"
                            Step.PICK -> "Create game"
                            Step.INVITE -> "Go to the game"
                        },
                        color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.SemiBold,
                    )
                }
            }
            // A phone that installed the app because of an invite opens it
            // here, with nothing to host and a game waiting for it.
            if (step == Step.ACCOUNT) {
                TextButton(onClick = onDone, enabled = !busy) {
                    Text("Joining a mate’s game? Enter their code", color = Muted, fontSize = 15.sp)
                }
            }
        }
    }

    if (browsing) {
        RoundPickerDialog(
            freezing = null,
            footballOnly = true,
            bornFrom = rules.bornFrom,
            onDismiss = { browsing = false },
            onPick = { picked = it; browsing = false },
        )
    }
}

/** Enough to catch a slip. The server has the real opinion. */
private val EMAIL = Regex("[^@\\s]+@[^@\\s]+\\.[^@\\s]{2,}")

@Composable
private fun Heading(place: String?, title: String, detail: String) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        place?.let { Text(it, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = GreenTop) }
        Text(
            title,
            fontFamily = AppFonts.Display, fontSize = 28.sp, lineHeight = 33.sp, color = Color.White,
            modifier = Modifier.semantics { heading() },
        )
        Text(detail, fontSize = 16.sp, color = Muted)
    }
}

@Composable
private fun Link(text: String, onClick: () -> Unit) {
    TextButton(onClick = onClick) { Text(text, color = GreenTop, fontWeight = FontWeight.SemiBold) }
}

@Composable
private fun Group(title: String, body: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
            title,
            fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = Color.White.copy(alpha = 0.85f),
            modifier = Modifier.semantics { heading() },
        )
        body()
    }
}

@Composable
private fun Intro() {
    Heading(null, "Ten answers. Find them all.",
        "Every round is a list of ten. You and your mates fill the board together.")
    DemoBoard()
    Point(Icons.Filled.Keyboard, GreenTop, "Type a name", "Get it right and it lands on the board.")
    Point(Icons.Filled.MyLocation, Amber, "Nearly", "Amber means they just missed the ten.")
    Point(Icons.Filled.Lightbulb, VioletTop, "Stuck?",
        "The host can hold Clue on any row to give everyone a hint.")
}

@Composable
private fun Point(icon: ImageVector, tint: Color, title: String, detail: String) {
    Row(
        Modifier.semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(24.dp))
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = Color.White)
            Text(detail, fontSize = 15.sp, color = Muted)
        }
    }
}

@Composable
private fun RoundKinds() {
    Heading(null, "Three kinds of round",
        "There are thousands to choose from, each marked Easy, Medium or Hard.")
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Kind(Icons.Filled.FormatListNumbered, "Top ten", "The order counts. Every answer has its own place.",
            "Premier League players (most goals of all time)")
        Kind(Icons.Filled.Checklist, "Any ten", "More than ten right answers. Any ten will do.",
            "Brazilian players who have won the World Cup")
        Kind(Icons.Filled.Flag, "All different", "Ten players, ten countries. Each country only counts once.",
            "Arsenal players (10 different nationalities)")
    }
}

@Composable
private fun Kind(icon: ImageVector, title: String, detail: String, example: String) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(CardSurface)
            .padding(14.dp)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Icon(icon, contentDescription = null, tint = VioletTop, modifier = Modifier.size(24.dp))
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = Color.White)
            Text(detail, fontSize = 15.sp, color = Muted)
            Text(example, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = GreenTop)
        }
    }
}

@Composable
private fun ChoiceRow(
    selected: Boolean, enabled: Boolean = true, onPick: () -> Unit, body: @Composable () -> Unit,
) {
    val shape = RoundedCornerShape(14.dp)
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .clip(shape)
            .background(CardSurface)
            .border(2.dp, if (selected) GreenTop else Color.Transparent, shape)
            .selectable(selected, enabled = enabled, role = Role.RadioButton, onClick = onPick)
            .padding(14.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        body()
        Icon(
            if (selected) Icons.Filled.CheckCircle else Icons.Filled.RadioButtonUnchecked,
            contentDescription = null,
            tint = if (selected) GreenTop else Color.White.copy(alpha = 0.3f),
        )
    }
}

@Composable
private fun Choice(icon: ImageVector, title: String, detail: String, selected: Boolean, onPick: () -> Unit) {
    ChoiceRow(selected, onPick = onPick) {
        // A nested Row so the text can take the space the tick leaves.
        Row(Modifier.fillMaxWidth(0.86f), horizontalArrangement = Arrangement.spacedBy(14.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, contentDescription = null, tint = VioletTop)
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(title, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = Color.White)
                Text(detail, fontSize = 14.sp, color = Muted)
            }
        }
    }
}

@Composable
private fun RoundRow(round: PoolRound, selected: Boolean, enabled: Boolean, onPick: () -> Unit) {
    ChoiceRow(selected, enabled, onPick) {
        Row(Modifier.fillMaxWidth(0.86f), verticalAlignment = Alignment.CenterVertically) {
            Text(
                round.title,
                fontSize = 15.sp, fontWeight = FontWeight.Medium, color = Color.White,
                modifier = Modifier.weight(1f),
            )
            round.grade?.let { GradeBadge(it) }
        }
    }
}

@Composable
private fun Invite(model: RoomViewModel, place: String?) {
    val context = LocalContext.current
    val code = model.state?.code
    Heading(place, "Invite your mates", "Your game is ready. Send them the link and they’re in.")
    Row(
        Modifier
            .fillMaxWidth()
            .height(52.dp)
            .clip(RoundedCornerShape(50))
            .background(GreenTop)
            .clickable(role = Role.Button) { shareInvite(context, code) },
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Filled.Share, contentDescription = null, tint = Color.Black)
        Text("Share the link", color = Color.Black, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
    }
    if (code != null) {
        Column(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(CardSurface).padding(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text("Or give them this code", fontSize = 14.sp, color = Muted)
            Text(
                code,
                fontFamily = AppFonts.Display, fontSize = 30.sp, letterSpacing = 4.sp, color = Color.White,
                modifier = Modifier.semantics { contentDescription = code.toList().joinToString(" ") },
            )
        }
    }
    val mates = model.state?.participants.orEmpty().filter { it.id != model.seat?.participantId }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
            if (mates.isEmpty()) "Nobody’s here yet" else "In the game",
            fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = Muted,
        )
        mates.forEach {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.CheckCircle, contentDescription = null, tint = GreenTop, modifier = Modifier.size(20.dp))
                Text(it.displayName, fontSize = 16.sp, color = Color.White)
            }
        }
    }
    Text(
        "They can join after you go in, too. Press Start when everyone’s here.",
        fontSize = 14.sp, color = Muted,
    )
}

/** The top of a real board, playing itself: two right answers and a near miss,
 *  then still. It plays once. A loop beside the words that explain it is a
 *  thing to look away from. */
@Composable
private fun DemoBoard() {
    val context = LocalContext.current
    // Animations turned off in the system settings: show the finished board.
    val still = remember {
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    }
    var beat by remember { mutableIntStateOf(if (still) 3 else 0) }
    LaunchedEffect(Unit) { while (beat < 3) { delay(900); beat++ } }

    Column(
        Modifier.fillMaxWidth().clearAndSetSemantics {
            contentDescription = "Example: most Premier League goals. Alan Shearer is first, " +
                "Harry Kane is second, and Michael Owen just misses out in 11th."
        },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        (1..5).forEach { rank ->
            val found = when (rank) {
                1 -> "ALAN SHEARER".takeIf { beat >= 1 }
                2 -> "HARRY KANE".takeIf { beat >= 3 }
                else -> null
            }
            val top by animateColorAsState(if (found != null) GreenTop else VioletTop, label = "top")
            val bottom by animateColorAsState(if (found != null) GreenBottom else VioletBottom, label = "bottom")
            Box(
                Modifier
                    // The real board's widths: 56% at rank 1, 4.9 points a row.
                    .fillMaxWidth((56f + (rank - 1) * 4.9f) / 100f)
                    .height(34.dp)
                    .clip(RoundedCornerShape(50))
                    .background(Brush.verticalGradient(listOf(top, bottom))),
                contentAlignment = Alignment.Center,
            ) {
                Text(found ?: "$rank", fontFamily = AppFonts.Display, fontSize = 14.sp, color = Color.White)
            }
        }
        Text(
            "Premier League players (most goals of all time)",
            fontFamily = AppFonts.Display, fontSize = 13.sp, color = Color.White, textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = 8.dp),
        )
        val near by animateFloatAsState(if (beat >= 2) 1f else 0f, label = "near")
        Text(
            "Michael Owen · 11th",
            fontSize = 14.sp, fontWeight = FontWeight.Bold, color = Color(0xFF1C1705),
            modifier = Modifier
                .padding(top = 4.dp)
                .alpha(near)
                .clip(RoundedCornerShape(50))
                .background(Amber)
                .padding(horizontal = 16.dp, vertical = 8.dp),
        )
    }
}

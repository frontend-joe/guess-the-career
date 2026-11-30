package com.guessthelist.app

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

// Looking a player up without leaving the room.
//
// Somebody has half a name in their head and wants to check it before they
// say it out loud — "was Ameobi at Bolton or wasn't he" — and until now that
// meant putting the phone down, opening a browser, and dropping out of the
// video call to do it. The question is thirty seconds of the game either way;
// the difference is whether it happens in here.
//
// Type a word, press search, get a list, tap a name to open the same career
// card the board opens. No autocomplete: a lookup per keystroke is a request
// per keystroke from every phone in the room, against a LIKE over three and a
// half thousand rows, on a server already carrying the video — to save a tap.
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlayerLookupSheet(onDismiss: () -> Unit) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val keyboard = LocalSoftwareKeyboardController.current
    val focus = remember { FocusRequester() }

    var query by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<PlayerLookupResult>>(emptyList()) }
    // What was actually searched for, as opposed to what is in the box now.
    // "Nobody called X" has to name the word that found nothing, or it reads
    // as a verdict on what you are halfway through typing.
    var searched by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var showing by remember { mutableStateOf<PlayerLookupResult?>(null) }

    fun search() {
        val term = query.trim()
        // Two characters is the server's floor as well: one letter is four
        // hundred names and nobody is looking anybody up with it.
        if (term.length < 2) return
        keyboard?.hide()
        loading = true
        failed = false
        scope.launch {
            runCatching { Api.lookupPlayers(term) }
                .onSuccess { results = it }
                .onFailure { results = emptyList(); failed = true }
            searched = term
            loading = false
        }
    }

    // Open with the keyboard up. The sheet exists to be typed into, and
    // asking for a tap on the only field on the screen is asking for nothing.
    LaunchedEffect(Unit) { focus.requestFocus() }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet) {
        Column(Modifier.padding(horizontal = 16.dp).padding(bottom = 16.dp)) {
            Text(
                "Look up a player",
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.padding(bottom = 10.dp),
            )
            Row(
                Modifier.fillMaxWidth().padding(bottom = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    placeholder = { Text("Surname, or part of one") },
                    singleLine = true,
                    leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                    trailingIcon = {
                        if (query.isNotEmpty()) {
                            IconButton(onClick = {
                                query = ""
                                results = emptyList()
                                searched = null
                                failed = false
                                focus.requestFocus()
                            }) { Icon(Icons.Filled.Clear, contentDescription = "Clear") }
                        }
                    },
                    // The keyboard's own key does it, because that is the key
                    // a thumb is already over after typing a word.
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { search() }),
                    modifier = Modifier.weight(1f).focusRequester(focus),
                )
                Button(onClick = { search() }, enabled = query.trim().length >= 2) {
                    Text("Search")
                }
            }
            HorizontalDivider()

            Box(Modifier.fillMaxWidth().heightIn(min = 180.dp), Alignment.Center) {
                when {
                    loading -> CircularProgressIndicator()
                    failed -> Message("Couldn't search just now.")
                    searched == null -> Message("Type a name and press search.")
                    results.isEmpty() -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Message("Nobody called “$searched”.")
                        // The database is not the game's authority on who
                        // exists, it is what the game has been taught so far.
                        // Somebody absent from here can still be shouted at
                        // the board and learned on the spot, and a flat "no"
                        // would be telling the room the opposite.
                        Text(
                            "They may still count — say it and see.",
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(top = 4.dp),
                        )
                    }
                    else -> LazyColumn(Modifier.fillMaxWidth().heightIn(max = 420.dp)) {
                        items(results, key = { it.id }) { player ->
                            ResultRow(player) { showing = player }
                        }
                    }
                }
            }
        }
    }

    showing?.let { player ->
        PlayerCardDialog(
            footballerId = player.id,
            name = player.name,
            onDismiss = { showing = null },
        )
    }
}

@Composable
private fun ResultRow(player: PlayerLookupResult, onOpen: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onOpen).padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                player.name,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            // The club and the span, because two players share a name far
            // more often than they share a name and a club. Three Scott
            // Parkers are a list; "Scott Parker — Tottenham Hotspur,
            // 1997–2017" is an answer.
            detailOf(player)?.let {
                Text(
                    it,
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Icon(
            Icons.AutoMirrored.Filled.KeyboardArrowRight,
            contentDescription = null,
            tint = Color(0xFF5C5C66),
        )
    }
}

/** Club, years and nationality, in that order of usefulness, skipping
 *  whichever the database does not have. */
private fun detailOf(player: PlayerLookupResult): String? =
    listOfNotNull(player.club, player.years, player.nationality)
        .takeIf { it.isNotEmpty() }
        ?.joinToString(" · ")

@Composable
private fun Message(text: String) {
    Text(
        text,
        fontSize = 13.sp,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
        modifier = Modifier.padding(horizontal = 24.dp),
    )
}

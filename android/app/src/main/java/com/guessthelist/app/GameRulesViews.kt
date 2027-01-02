package com.guessthelist.app

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AllInclusive
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.UnfoldMore
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** One step up from the background. iOS's BoardStyle.titleBand. */
internal val CardSurface = Color(0xFF191C23)

/** Hearts, full for what is left and hollow for what has gone. */
@Composable
internal fun LivesRow(left: Int, total: Int, size: Dp = 15.dp) {
    Row(
        Modifier.clearAndSetSemantics {
            contentDescription = if (left == 1) "1 life left" else "$left lives left"
        },
        horizontalArrangement = Arrangement.spacedBy(size / 5),
    ) {
        repeat(total) { i ->
            Icon(
                if (i < left) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
                contentDescription = null,
                tint = if (i < left) Color(0xFFF77070) else Color.White.copy(alpha = 0.3f),
                modifier = Modifier.size(size),
            )
        }
    }
}

/** Whose turn it is and what is left to lose, under the question. Takes no
 *  space in a game that has neither. */
@Composable
internal fun RoundStatusLine(model: RoomViewModel) {
    val live = model.round?.isLive == true
    val turn = model.turnLabel
    val mine = turn != null && model.canGuess
    val lives = if (live) model.livesLeft else null
    val over = !live && model.round?.outOfLives == true
    val text = if (over) "Out of lives" else turn
    if (text == null && lives == null) return

    Row(
        Modifier.fillMaxWidth().padding(bottom = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        text?.let {
            Text(
                it,
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                color = if (mine) Color.Black else Color.White,
                modifier = Modifier
                    .clip(RoundedCornerShape(50))
                    .background(if (mine) GreenTop else Color.White.copy(alpha = 0.12f))
                    .padding(horizontal = 12.dp, vertical = 5.dp),
            )
        }
        val total = model.state?.lives
        if (lives != null && total != null) LivesRow(lives, total)
    }
}

/** Unlimited, or one to five. */
@Composable
internal fun LivesPicker(lives: Int?, onPick: (Int?) -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        (listOf<Int?>(null) + GameRules.LIVES).forEach { value ->
            val selected = lives == value
            Box(
                Modifier
                    .weight(1f)
                    .height(48.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (selected) GreenTop else CardSurface)
                    .selectable(selected, role = Role.RadioButton) { onPick(value) },
                contentAlignment = Alignment.Center,
            ) {
                val colour = if (selected) Color.Black else Color.White
                if (value == null) {
                    Icon(Icons.Filled.AllInclusive, contentDescription = "Unlimited", tint = colour)
                } else {
                    Text("$value", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = colour)
                }
            }
        }
    }
}

/** Any year, or each year from the newest. */
@Composable
internal fun BirthYearPicker(year: Int?, onPick: (Int?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier
                .fillMaxWidth()
                .height(52.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(CardSurface)
                .clickable(role = Role.DropdownList) { open = true }
                .padding(horizontal = 14.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(GameRules.bornLabel(year), fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = Color.White)
            Icon(Icons.Filled.UnfoldMore, contentDescription = null, tint = Color.White.copy(alpha = 0.6f))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, modifier = Modifier.heightIn(max = 360.dp)) {
            (listOf<Int?>(null) + GameRules.BIRTH_YEARS).forEach { each ->
                DropdownMenuItem(
                    text = { Text(GameRules.bornLabel(each)) },
                    onClick = { open = false; onPick(each) },
                    trailingIcon = if (each != year) null else ({ Icon(Icons.Filled.Check, contentDescription = "Selected") }),
                )
            }
        }
    }
}

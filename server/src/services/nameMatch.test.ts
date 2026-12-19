import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchesName, norm, surnameOf } from './nameMatch.ts'

// These cases are the contract with client/src/pages/TenablePage.tsx's
// matches(). If one of them starts failing, the web game and the app have
// drifted apart and will accept different guesses for the same board.

test('exact and case/accent-insensitive matches', () => {
  assert.ok(matchesName('Javier Zanetti', 'Javier Zanetti'))
  assert.ok(matchesName('javier zanetti', 'Javier Zanetti'))
  assert.ok(matchesName('  Javier   Zanetti ', 'Javier Zanetti'.replace('  ', ' ')))
  assert.ok(matchesName('Mauro Zarate', 'Mauro Zárate'))
  assert.ok(matchesName('Gianluca Zambrotta', 'Gianluca Zambrotta'))
})

test('a bare surname is accepted', () => {
  assert.ok(matchesName('Zanetti', 'Javier Zanetti'))
  assert.ok(matchesName('Zidane', 'Zinedine Zidane'))
})

test('one typo in a surname is forgiven', () => {
  assert.ok(matchesName('Zenge', 'Walter Zenga'))
  assert.ok(matchesName('Zidnae', 'Zinedine Zidane'), 'transposition')
})

test('two errors are not forgiven', () => {
  assert.ok(!matchesName('Zxxga', 'Walter Zenga'))
})

test('a short surname is accepted exactly, and only exactly', () => {
  // This used to refuse a short surname outright, "exact or not". It was
  // reported from a game: "Flo" was a miss on Håvard Flo, in a round about
  // surnames beginning with F, while "Havard Flo" scored. The man's whole
  // surname, spelled correctly, turned down for being three letters.
  //
  // Length buys LATITUDE, not distinctiveness — ambiguity is already tolerated
  // one character up, where "Cole" is accepted for both Andy and Joe. These
  // are all real players in the database, and all whole surnames.
  assert.ok(matchesName('Flo', 'Håvard Flo', 'Flo'))
  assert.ok(matchesName('Ba', 'Demba Ba', 'Ba'))
  assert.ok(matchesName('Foe', 'Marc-Vivien Foé', 'Foé'))
  assert.ok(matchesName('Obi', 'Mikel John Obi', 'Obi'))
  assert.ok(matchesName('Te', 'Ricardo Vaz Tê', 'Tê'))
  // Jô is a whole name of two letters, so it never reaches the surname rules
  // at all — but it is the case that prompted the question, so it is pinned.
  assert.ok(matchesName('Jo', 'Jô', 'Jô'))

  // Exactly, though. A short surname gets no spelling allowance, because at
  // two or three characters one edit is a different person.
  assert.ok(!matchesName('Fla', 'Håvard Flo', 'Flo'))
  assert.ok(!matchesName('Flu', 'Håvard Flo', 'Flo'))
  assert.ok(!matchesName('Bo', 'Demba Ba', 'Ba'))

  // And a different first name is still a different person: Håvard, Jostein
  // and Tore André Flo are three separate players, all in the database.
  assert.ok(!matchesName('Tore Flo', 'Håvard Flo', 'Flo'))
})

test('the recorded surname beats the last word of the name', () => {
  // Seventy-seven players in the database have a surname that is not simply
  // the last word of their name, and it has been correctly split there the
  // whole time. Guessing it from the name gets every one of these wrong.
  assert.ok(!matchesName('Sar', 'Edwin van der Sar', 'van der Sar'))
  assert.ok(matchesName('van der Sar', 'Edwin van der Sar', 'van der Sar'))
  assert.ok(!matchesName('Gea', 'David de Gea', 'de Gea'))
  assert.ok(matchesName('de Gea', 'David de Gea', 'de Gea'))

  // A generational suffix is not a surname. Nothing about the last word says
  // so; the recorded surname does.
  assert.ok(!matchesName('Jr', 'Alan Kelly Jr.', 'Kelly Jr.'))
  assert.ok(matchesName('Kelly', 'Alan Kelly Jr.', 'Kelly Jr.'))

  // And the surname is not always at the end. Zheng Zhi's is Zheng — the
  // FIRST word — which no amount of looking at the last one can discover.
  assert.ok(matchesName('Zheng', 'Zheng Zhi', 'Zheng'))
  assert.ok(!matchesName('Zhi', 'Zheng Zhi', 'Zheng'))
})

test('without a recorded surname it falls back to the last word', () => {
  // Authored answers and scraped transfer rows naming somebody with no
  // footballer record have no surname to look up. The last word is the best
  // guess available and is what every board used before.
  assert.ok(matchesName('Flo', 'Håvard Flo'))
  assert.ok(matchesName('Ba', 'Demba Moussa Ba'))
  assert.ok(!matchesName('Fla', 'Håvard Flo'))

  // With one check the name itself can answer: a particle in front of the
  // last word says it is a fragment of a longer surname.
  assert.ok(!matchesName('Sar', 'Edwin van der Sar'))
  assert.ok(!matchesName('Red', 'Rubén de la Red'))
})

test('a surname typed in full matches, particles and all', () => {
  // surnameOf takes the last word, so van der Sar's "surname" is "sar" — three
  // characters, and the short-surname guard above then rejected the man's
  // actual surname typed in full. Only "Edwin van der Sar" worked.
  assert.ok(matchesName('van der Sar', 'Edwin van der Sar'))
  assert.ok(matchesName('Van der Sar', 'Edwin van der Sar'))
  assert.ok(matchesName('de Boer', 'Frank de Boer'))
  // The bare short surname is still not enough to go on — unchanged.
  assert.ok(!matchesName('Sar', 'Edwin van der Sar'))
  // And a tail is a tail: a middle fragment is not a name.
  assert.ok(!matchesName('van der', 'Edwin van der Sar'))
  assert.ok(!matchesName('der Sar', 'Edwin van der Vaart'))
})

test('fuzzy matching is distance 1, not distance 3', () => {
  assert.ok(!matchesName('Kane', 'Andy Cole'))
  // Four-character surnames one edit apart DO match — "Bale"/"Hale" is the
  // price of forgiving a typo, and the web game accepts it too.
  assert.ok(matchesName('Bale', 'Gareth Hale'))
})

test('a wrong name is rejected', () => {
  assert.ok(!matchesName('Dave Smith', 'Javier Zanetti'))
  assert.ok(!matchesName('Zola', 'Javier Zanetti'))
})

test('transliteration', () => {
  assert.equal(norm('Zlatan Ibrahimović'), 'zlatan ibrahimovic')
  assert.equal(norm('Łukasz Fabiański'), 'lukasz fabianski')
  assert.equal(surnameOf(norm('van der Vaart')), 'vaart')
})

test('a forename on its own is not a guess at anybody', () => {
  // The board that forced this: "La Liga players named Fernando", where the
  // word fits all ten rows and typing it ten times used to clear them.
  assert.equal(matchesName('Fernando', 'Fernando Torres', 'Torres'), false)
  assert.equal(matchesName('Fernando', 'Fernando Hierro', 'Hierro'), false)
  // Raúl is the name people say, and he is now reached by his surname. That
  // is the price of the rule above, paid knowingly.
  assert.equal(matchesName('Raul', 'Raul Gonzalez', 'Gonzalez'), false)
  assert.equal(matchesName('Gonzalez', 'Raul Gonzalez', 'Gonzalez'), true)
})

test('a player whose whole name is one word is still typed as that word', () => {
  // Nothing was lost for the players the deleted rule was written for: a
  // one-name player has that name recorded as their whole name, and the
  // exact match takes it.
  assert.equal(matchesName('Kaka', 'Kaká', 'Kaká'), true)
  assert.equal(matchesName('Ronaldinho', 'Ronaldinho', 'Ronaldinho'), true)
  assert.equal(matchesName('Doni', 'Doni', 'Doni'), true)
})

test('a full name whose first name contradicts the board is not that player', () => {
  // Reported from a real game: "Marcus Thuram" on a board holding Lilian
  // came back as already found, which is the worst available answer — it
  // says the man you named is up there when he is not.
  assert.equal(matchesName('Marcus Thuram', 'Lilian Thuram', 'Thuram'), false)
  assert.equal(matchesName('Lilian Thuram', 'Lilian Thuram', 'Thuram'), true)
  // Naming no first name is not contradicting one. A bare surname is still
  // the way most people guess.
  assert.equal(matchesName('Thuram', 'Lilian Thuram', 'Thuram'), true)
  // Nor is an initial.
  assert.equal(matchesName('L Thuram', 'Lilian Thuram', 'Thuram'), true)
  // The same rule the two Zanettis needed, now reached without a typo.
  assert.equal(matchesName('Cristiano Zanetti', 'Javier Zanetti', 'Zanetti'), false)
})

test('a misspelled first name is not a different person', () => {
  // The half of a foreign name people get right is the surname — it is the
  // half they have seen written down. So the common typo is the other one,
  // and it was fatal: every one of these was a miss on a board the man was
  // sitting on, with his surname spelled perfectly.
  assert.equal(matchesName('Dimitr Berbatov', 'Dimitar Berbatov', 'Berbatov'), true)
  assert.equal(matchesName('Vedren Corluka', 'Vedran Ćorluka', 'Ćorluka'), true)
  assert.equal(matchesName('Luke Modric', 'Luka Modrić', 'Modrić'), true)
  // One edit and four characters, the same latitude the surname gets. Two
  // edits is still a different word.
  assert.equal(matchesName('Lucca Modric', 'Luka Modrić', 'Modrić'), false)
  // And it buys nothing for a first name that is simply somebody else's.
  assert.equal(matchesName('Marcus Thuram', 'Lilian Thuram', 'Thuram'), false)
  assert.equal(matchesName('Cristiano Zanetti', 'Javier Zanetti', 'Zanetti'), false)
})

test('the strict reading still refuses a misspelled first name', () => {
  // pickAnswer asks the question both ways to find the answers a guess
  // reaches only by forgiveness, and then declines to forgive a guess that is
  // exactly some other player's name. That machinery only works if the strict
  // reading stays strict.
  assert.equal(matchesName('Dimitr Berbatov', 'Dimitar Berbatov', 'Berbatov', false), false)
  assert.equal(matchesName('Dimitar Berbatov', 'Dimitar Berbatov', 'Berbatov', false), true)
})

test('a tussenvoegsel is part of the surname, not a first name', () => {
  // "Van bronkhorst" — one letter short of Bronckhorst — was a miss on a
  // board Giovanni van Bronckhorst was sitting on, and it took two separate
  // wrong readings of the particle to get there.
  //
  // One: the typo allowance measured the guess's last word against the
  // RECORDED surname, which here is two words. "bronkhorst" against "van
  // bronckhorst" is five edits, not one, so nothing was ever forgiven in a
  // tussenvoegsel name.
  assert.ok(matchesName('Van bronkhorst', 'Giovanni van Bronckhorst', 'van Bronckhorst'))
  assert.ok(matchesName('van Persi', 'Robin van Persie', 'van Persie'))
  // Two: "van" was then read as the guess's first name and found to
  // contradict "Giovanni" — the man named by his own surname being refused
  // for naming somebody else.
  assert.ok(matchesName('van Bronckhorst', 'Giovanni van Bronckhorst', 'van Bronckhorst'))
  assert.ok(matchesName('G van Bronckhorst', 'Giovanni van Bronckhorst', 'van Bronckhorst'))
})

test('the surname without its particle is the surname', () => {
  // What SURNAME_PARTICLES' comment has always claimed — "Basten has always
  // been accepted for Marco van Basten" — and what stopped being true the
  // moment the importer began recording "van Basten" as the surname, because
  // every rule below that point compares one word against two.
  assert.ok(matchesName('Basten', 'Marco van Basten', 'van Basten'))
  assert.ok(matchesName('Persie', 'Robin van Persie', 'van Persie'))
  assert.ok(matchesName('Bronckhorst', 'Giovanni van Bronckhorst', 'van Bronckhorst'))
  assert.ok(matchesName('Bruyne', 'Kevin De Bruyne', 'De Bruyne'))
  // And the fragment that is too short to mean anything is STILL too short.
  // Three characters is too little to go on whether a particle put it there
  // or not; six characters of Persie is not a fragment of anything.
  assert.ok(!matchesName('Sar', 'Edwin van der Sar', 'van der Sar'))
  assert.ok(!matchesName('Gea', 'David de Gea', 'de Gea'))
})

test('two men of one surname are still two men', () => {
  // The particle must not take the first-name check down with it: that check
  // is the only thing standing between the de Boer twins.
  assert.ok(!matchesName('Frank de Boer', 'Ronald de Boer', 'de Boer'))
  assert.ok(!matchesName('Frank Boer', 'Ronald de Boer', 'de Boer'))
  assert.ok(matchesName('Ronald de Boer', 'Ronald de Boer', 'de Boer'))
})

test('a man known by one name is reached by it, and still by his surname', () => {
  // Gabriel Magalhães is Gabriel on the shirt, in the commentary and in the
  // room, and the room shouting it got a red chip because Wikipedia titles
  // him the way an encyclopedia has to. Renamed and pinned in 0134.
  assert.ok(matchesName('Gabriel', 'Gabriel', 'Magalhães'))
  // The surname is left alone by that rename, and goes on scoring. Shortening
  // it to match the display name is the Alisson mistake: it would take
  // "Becker" off the board to put "Alisson" on it.
  assert.ok(matchesName('Magalhaes', 'Gabriel', 'Magalhães'))
  assert.ok(matchesName('Gabriel Magalhaes', 'Gabriel', 'Magalhães'))
  // And the one word is HIS, not every Gabriel's. A player genuinely known by
  // one name has that word as his whole name, which the exact match at the
  // top takes; Gabriel Jesus's whole name is two words and his surname is
  // Jesus, so neither rule reaches him.
  assert.ok(!matchesName('Gabriel', 'Gabriel Jesus', 'Jesus'))
  assert.ok(!matchesName('Gabriel', 'Gabriel Martinelli', 'Martinelli'))
  assert.ok(!matchesName('Gabriel Jesus', 'Gabriel', 'Magalhães'))
})

// ── A long name typed badly ─────────────────────────────────────────────────
//
// One edit is the right allowance for a short surname and the wrong one for a
// name nobody has ever been sure how to spell. "Mkhtharyan" came back red at a
// Dortmund board with Mkhitaryan on it — ten letters, eight of them in the
// right place — and red says no player of that name exists, so the room ends up
// arguing about spelling instead of football. Same for Birchall typed
// Burchill, on a Trinidadian Championship board he was tenth on.
//
// From eight letters, two edits are forgiven. Below that, one: baines and
// barnes are one apart and are two different men.

test('a long surname forgives two slips', () => {
  assert.ok(matchesName('Mkhtharyan', 'Henrikh Mkhitaryan', 'Mkhitaryan'))
  assert.ok(matchesName('Burchill', 'Chris Birchall', 'Birchall'))
  // And the first name still has to not contradict, as it always did.
  assert.ok(!matchesName('Marcus Mkhtharyan', 'Henrikh Mkhitaryan', 'Mkhitaryan'))
})

test('a short surname still forgives only one', () => {
  // Seven letters: one edit, as before.
  assert.ok(matchesName('Terrier', 'Martin Terrier', 'Terrier'))
  assert.ok(!matchesName('Tarrior', 'Martin Terrier', 'Terrier'))
  // A bare surname one edit out has always been accepted and still is — it is
  // the contradicting first name that refuses it, which is unchanged.
  assert.ok(matchesName('Barnes', 'Leighton Baines', 'Baines'))
  assert.ok(!matchesName('John Barnes', 'Leighton Baines', 'Baines'))
})

test('the second edit is only for a name that starts the same way', () => {
  // People lose the middle of a name they have only ever heard. Essentially
  // nobody misses the letter they started typing with — and two long surnames
  // that differ at the front are two men who happen to rhyme.
  assert.ok(!matchesName('Morrison', 'Steve Harrison', 'Harrison'))
  assert.ok(!matchesName('Petrovic', 'Stefan Mitrovic', 'Mitrovic'))
  assert.ok(!matchesName('Torreira', 'David Ferreira', 'Ferreira'))
})

test('a fragment of a long name is not a typo of it', () => {
  // Measured on the shorter of the two, so a guess cannot buy latitude it did
  // not bring: five letters of fragment does not get a ten-letter budget.
  assert.ok(!matchesName('Mkhit', 'Henrikh Mkhitaryan', 'Mkhitaryan'))
  assert.ok(!matchesName('Mkhita', 'Henrikh Mkhitaryan', 'Mkhitaryan'))
})

test('the strict reading forgives nothing, however long the name', () => {
  // What pickAnswer uses to tell a spelling from a name. A misspelling must
  // never claim a slot that is already filled.
  assert.ok(!matchesName('Mkhtharyan', 'Henrikh Mkhitaryan', 'Mkhitaryan', false))
  assert.ok(matchesName('Mkhitaryan', 'Henrikh Mkhitaryan', 'Mkhitaryan', false))
})

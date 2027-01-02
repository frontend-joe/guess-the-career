import Foundation

// Mirrors of what the server sends. Kept deliberately close to
// server/src/services/gameRooms.ts and boardReplay.ts — when those change,
// these change with them, and a mismatch should fail to decode loudly rather
// than silently drop a field mid-game.

/// How a room is played.
///
/// A mode this build has never heard of reads as collaborate rather than
/// failing the whole room's decode.
enum GameMode: String, Codable {
    case collaborate, turns

    init(from decoder: Decoder) throws {
        self = GameMode(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .collaborate
    }
}

/// What a host chooses before a game exists. None of it can change after.
struct GameRules: Equatable {
    var video = true
    var mode = GameMode.collaborate
    /// Wrong answers allowed each round. Nil is unlimited.
    var lives: Int?

    /// Only players born in or after this year, for people too young to know
    /// the rest. Nil is everybody.
    var bornFrom: Int?

    static let livesRange = 1...5
    /// Newest first, which is the end anybody using this is looking for.
    static let birthYears = Array((1960...2005).reversed())

    static func bornLabel(_ year: Int?) -> String { year.map { "\($0) onwards" } ?? "Any year" }

    var bornDetail: String {
        bornFrom.map { "Answers are only players born in \($0) or later, so nobody\u{2019}s stuck on names from before their time." }
            ?? "Players from every era. Pick a year to leave out older ones."
    }

    var modeDetail: String {
        switch mode {
        case .collaborate: "Everyone guesses at once, as a team."
        case .turns: "One player at a time. You\u{2019}ll get a notification when it\u{2019}s your go."
        }
    }

    var livesDetail: String {
        guard lives != nil else { return "Get as many wrong as you like." }
        return switch mode {
        case .collaborate: "Shared by the room. Lose them all and the round is over."
        case .turns: "Each player gets their own, every round."
        }
    }
}

struct RoomParticipant: Codable, Identifiable, Equatable {
    let id: Int
    let displayName: String
    let role: String
    let slot: Int
    /// They have not walked out. Says nothing about whether anybody is
    /// holding the phone — see `active`.
    let present: Bool
    /// Their app asked the server for the state inside the last minute, so
    /// they are in the room in the sense that matters: able to hear you.
    ///
    /// Optional, and absent reads as "not known to be here" rather than
    /// failing the decode, so an app that reaches a server older than the
    /// field shows a room with no rings instead of no room.
    let active: Bool?
    /// What they have left this round, when each player has their own lives.
    let livesLeft: Int?

    var isHost: Bool { role == "host" }

    var isActive: Bool { active == true }
}

struct RevealedAnswer: Codable, Equatable {
    let rank: Int
    let name: String
    let value: Double
    let unit: String?
    /// What the badge should read when the number cannot speak for itself:
    /// "6,650", "17.1m". An authored round says so outright, because one
    /// formatting rule cannot serve river kilometres and country populations
    /// at once. Null on a football round, where the number always could.
    let display: String?
    /// The badge's flag, when the badge is a country. The server derives it
    /// from `display` so all three clients draw the same one; null for every
    /// badge that is not a country, and for a country Unicode has no flag
    /// for, where the board shows the word instead. Optional so a phone on an
    /// older build than the server still decodes the board.
    let flag: String?
    let nationality: String?
    let photoUrl: String?
    /// Who this row is, so tapping it can open their career. Null on an
    /// answer with no footballer record, and on rows logged before the board
    /// carried ids — both simply do not open.
    let footballerId: Int?
    let tMs: Int
    /// Revealed by giving up rather than guessed. Optional so a phone running
    /// an older build than the server still decodes the board rather than
    /// failing the whole round.
    let missed: Bool?
    /// Counted by the host rather than found on the list. Optional so a phone
    /// on an older build than the server still decodes the board.
    let allowed: Bool?

    var wasMissed: Bool { missed == true }
    var wasAllowed: Bool { allowed == true }
}

struct ReplayGuess: Codable, Equatable {
    let raw: String
    let verdict: String
    let matchedRank: Int?
    /// The stat behind the rank, so a near miss can say what it was beaten
    /// by. Optional for the same reason `byParticipantId` is: a round played
    /// before the server logged it has none, and the chip just shows the
    /// placing on its own.
    let value: Double?
    let unit: String?
    /// How the board badge reads that number, for the rounds where the raw
    /// number is not a stat. A shirt round's value is a season year, so the
    /// chip paired it with the round's metric and read "13th (1997 goals)";
    /// the badge beside him on the board said 97-99. Optional so an older
    /// phone still decodes, and nil on every round where the number can
    /// speak for itself.
    let display: String?
    /// The server has gone to Wikipedia about this name and has not come
    /// back. Optional so a phone on an older build than the server still
    /// decodes, and because a round played before this existed has none —
    /// both of which mean "not waiting", which is what nil reads as below.
    let checking: Bool?
    /// Turned down only because our records cannot say whether he played in
    /// the round's league. Optional so an older server still decodes.
    let unconfirmed: Bool?
    /// How tall a wrong answer really is, on a round about height. Optional
    /// so an older server still decodes, and nil on every other round.
    let actual: String?
    let tMs: Int
    /// Who said it. The log has recorded this since guessing stopped being the
    /// host's alone; the apps simply were not reading it. Optional so a phone
    /// on an older build than the server still decodes the board, and because
    /// a round played before this was logged has none.
    let byParticipantId: Int?
}

// A clue field can be a string, a number or null, so it needs a decoder of its
// own rather than a dictionary of one Swift type.
enum ClueValue: Codable, Equatable {
    case text(String)
    case number(Double)
    case missing

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .missing }
        else if let s = try? container.decode(String.self) { self = .text(s) }
        else if let d = try? container.decode(Double.self) { self = .number(d) }
        else { self = .missing }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .text(let s): try container.encode(s)
        case .number(let d): try container.encode(d)
        case .missing: try container.encodeNil()
        }
    }

    var display: String? {
        switch self {
        case .text(let s): return s.isEmpty ? nil : s
        case .number(let d): return String(safeInt(d))
        case .missing: return nil
        }
    }
}

struct TakenHint: Codable, Equatable {
    let rank: Int
    let clue: [String: ClueValue]?
    /// The answer's initials, once the host has spent a second clue on them.
    /// Optional rather than absent-means-empty: a phone on an older build
    /// than the server still decodes a board, and nil means "not given away"
    /// rather than "this round cannot".
    let initials: String?
    /// Facts this answer has that the room has not been given yet, in the
    /// order to offer them.
    ///
    /// Keys, never values: "there is a position clue here" gives nothing
    /// away, which is what makes it safe on every phone in the room rather
    /// than only the host's. Optional so a phone on an older build than the
    /// server still decodes a board, and empty on a clue that arrived whole.
    let hidden: [String]?
    /// Their player has since been named, so the clue has nothing left to
    /// point at and the board stops drawing it. Optional so a phone on an
    /// older build than the server still decodes a board; absent means no.
    let spent: Bool?
    let tMs: Int
}

/// A player the database had never heard of until somebody in this room named
/// them.
///
/// The rarest thing that happens in a round, and the game used to draw it
/// exactly like any other correct answer. It arrives in the board fold rather
/// than as a broadcast, so the recording shows the moment too.
struct Discovery: Codable, Equatable {
    let name: String
    let rank: Int
    let tMs: Int
    let byParticipantId: Int?
}

/// One guess that filled two or more slots at once.
///
/// A surname several players on the board share — "Hughes" on Northern Irish
/// Premier League appearances is Aaron at 1st and Michael at 9th. The server
/// has always awarded every one of them; what it never did was say so, and
/// two rows turning green in the same instant looks from across the room
/// like two people answering at once.
struct Sweep: Codable, Equatable {
    /// What was typed — the surname itself, which is the point of the thing.
    let raw: String
    /// Everyone it took, in board order. Always two or more.
    let names: [String]
    let ranks: [Int]
    let tMs: Int
    let byParticipantId: Int?
}

struct BoardState: Codable, Equatable {
    let title: String
    let target: Int
    let ordered: Bool
    /// Which game this round is. Optional so a phone on an older build than
    /// the server still decodes a board; absent means football, which is what
    /// every round was before there was a second category.
    let category: String?
    let metric: String

    var isFootball: Bool { (category ?? "football") == "football" }
    let impliedClues: [String]
    let revealed: [RevealedAnswer]
    let hints: [TakenHint]
    let guesses: [ReplayGuess]
    /// The most recent name this round taught the database. Optional so a
    /// phone on an older build than the server still decodes a board.
    let discovery: Discovery?
    /// The most recent guess that filled more than one slot. Optional for the
    /// same reason as `discovery`, and nil on every board where each answer
    /// was found one at a time.
    let sweep: Sweep?
}

struct RoomRound: Codable, Equatable {
    let instanceId: Int
    let seq: Int
    let status: String
    let startedAtMs: Int?
    let board: BoardState
    let blanks: [Int]
    /// Whose go it is, while a round of turns is live.
    let turnParticipantId: Int?
    /// What the room has left, when the lives are shared.
    let livesLeft: Int?
    /// The round ended because the lives ran out.
    let outOfLives: Bool?

    var isLive: Bool { status == "live" }
    var isPending: Bool { status == "pending" }
}

// A typed message, for the player whose microphone or camera is not working.
// The display name is the one the server snapshotted when it was sent, not the
// sender's current one.
struct ChatMessage: Codable, Equatable, Identifiable {
    let id: Int
    let participantId: Int?
    let displayName: String
    let body: String
    let createdAt: String
}

struct RoomState: Codable, Equatable {
    /// Participant ids mid-guess, as the server last heard. Only populated
    /// for a game with no video call, where the poll is the only transport a
    /// typing dot has; absent otherwise, and absent from an older server.
    var typing: [Int]?
    let code: String
    let status: String
    let stateVersion: Int
    let livekitRoom: String
    /// Whether this game is a video call. Set by the host at creation and
    /// never changed; false means nobody ever dials LiveKit. Optional so a
    /// phone talking to a server older than the flag still decodes a room,
    /// and absent means yes — which is what every room used to be.
    let video: Bool?
    /// Absent from a server older than the choice, which means collaborate
    /// with no limit: the only way there used to be.
    let mode: GameMode?
    let lives: Int?
    /// Only players born in or after this year. Absent is everybody.
    let bornFrom: Int?
    let hostUserId: Int
    /// The round picked and waiting to be started. Separate from `round`,
    /// which is what the board is showing — after a round finishes the board
    /// keeps its answers up while the host lines the next one up.
    let pendingInstanceId: Int?
    let participants: [RoomParticipant]
    let messages: [ChatMessage]
    let round: RoomRound?
    /// A renewed token for the seat this snapshot was fetched with, so sitting
    /// in a room keeps the seat alive. Optional because only /state sends it —
    /// create and join hand the seat over whole, and Swift's synthesised
    /// Codable has no defaults to fall back on.
    let participantToken: String?
}

// What create and join return: the state, plus the seat you were given.
struct JoinedRoom: Codable {
    let code: String
    let status: String
    let stateVersion: Int
    let livekitRoom: String
    let video: Bool?
    /// Absent from a server older than the choice, which means collaborate
    /// with no limit: the only way there used to be.
    let mode: GameMode?
    let lives: Int?
    /// Only players born in or after this year. Absent is everybody.
    let bornFrom: Int?
    let hostUserId: Int
    let pendingInstanceId: Int?
    let participants: [RoomParticipant]
    let messages: [ChatMessage]
    let round: RoomRound?
    let participantId: Int
    let participantToken: String
    /// Handed back when the call carried a push token, and the device's
    /// credential from then on. Absent when notifications are not set up.
    let deviceSecret: String?

    var state: RoomState {
        RoomState(
            code: code, status: status, stateVersion: stateVersion,
            livekitRoom: livekitRoom, video: video, mode: mode, lives: lives, bornFrom: bornFrom, hostUserId: hostUserId,
            pendingInstanceId: pendingInstanceId,
            participants: participants, messages: messages, round: round,
            participantToken: nil
        )
    }
}

// ACTION responses, which are not board state and must not borrow its types.
//
// These two used to decode into TakenHint and RevealedAnswer, both of which
// carry a non-optional `tMs` that only /state ever sends. Swift's synthesised
// Codable has no defaults, so the whole response failed with "The data
// couldn't be read because it is missing" — taking a clue and giving up both
// errored while working perfectly on the server. Android never showed it:
// kotlinx fills missing fields from its defaults.
struct HintResult: Codable {
    let rank: Int
    let clue: [String: ClueValue]?
    let stateVersion: Int
    let replayed: Bool
}

struct ClueFieldResult: Codable {
    let rank: Int
    let stateVersion: Int
    let replayed: Bool
}

struct InitialsResult: Codable {
    let rank: Int
    let initials: String
    let stateVersion: Int
    let replayed: Bool
}

struct AllowResult: Codable {
    let rank: Int
    let name: String
    let complete: Bool
}

struct GiveUpResult: Codable {
    struct Revealed: Codable {
        let rank: Int
        let name: String
        let value: Double
        let unit: String?
    }

    let revealed: [Revealed]
    let stateVersion: Int
}

/// What came of looking up the names the game did not recognise.
struct ReviewResolution: Codable {
    let added: [String]
    let alreadyKnown: [String]
    let failed: [String]
}

struct ChatResult: Codable {
    let message: ChatMessage
    let stateVersion: Int
    let replayed: Bool
}

struct GuessResult: Codable {
    let verdict: String
    /// On a miss: the player the database knows by that name, if any.
    /// Optional so a phone on an older build than the server still decodes.
    let known: String?
    /// A miss whose name has just been queued for a Wikipedia lookup, and
    /// which can still land on THIS board and score. Optional so a phone on
    /// an older build than the server still decodes.
    let checking: Bool?
    /// A miss the server cannot stand behind. See ReplayGuess.unconfirmed.
    let unconfirmed: Bool?
    let rank: Int?
    let value: Double?
    let unit: String?
    let name: String?
    let replayed: Bool
    let stateVersion: Int
    let complete: Bool
    /// The board this guess just changed, as the poll would have returned
    /// it a round trip later. Optional so a phone on an older build than the
    /// server — and one talking to a server older than this — still decodes.
    let state: RoomState?
}

struct LivekitCredentials: Codable {
    let url: String
    let roomName: String
    let identity: String
    let slot: Int
    let token: String
}

struct TokenPair: Codable {
    let accessToken: String
    let refreshToken: String
}

/// A round in the pool the host picks from. Named for the schedule it used to
/// come from; it is now any round of one category, and only Football has a
/// schedule at all — hence the optional date.
struct PoolRound: Codable, Identifiable, Equatable {
    let date: String?
    let roundId: Int
    let title: String
    let metric: String
    let category: String?
    /// Which RoundType it belongs to.
    let type: String?
    /// How big a pool the round draws its ten from.
    let answerCount: Int?
    /// "easy" / "medium" / "hard", decided by the server from `answerCount`.
    ///
    /// Served rather than worked out here so that two apps cannot label the
    /// same round two different ways. Optional, and a string rather than an
    /// enum, because a value this app has never heard of must not fail the
    /// whole list's decode.
    let difficulty: String?
    /// How many times this round has been played, in any room. Optional so a
    /// build older than the field still decodes.
    let playedCount: Int?
    /// When it was last played, as a UTC `YYYY-MM-DD HH:MM:SS` from SQLite.
    let lastPlayedAt: String?

    var id: Int { roundId }

    var played: Bool { (playedCount ?? 0) > 0 }

    /// The badge, or nothing at all when the server did not say.
    var grade: RoundGrade? { RoundGrade(rawValue: difficulty ?? "") }
}

/// How hard a round is, for the one line of UI that says so.
///
/// Hard is the SMALL pool, which reads backwards until you have played one:
/// a category with barely ten members is thin because it is obscure, and
/// having every qualifying name on the board is no help when you cannot
/// think of the tenth. See difficultyOf in services/tenable.ts.
enum RoundGrade: String {
    case easy, medium, hard

    var label: String {
        switch self {
        case .easy: "Easy"
        case .medium: "Medium"
        case .hard: "Hard"
        }
    }

}

/// One of the games Tenable is made of. Served rather than hardcoded, so a new
/// category does not need an app release.
/// One of the games this person is in, for choosing between them.
struct RoomSummary: Decodable, Identifiable, Equatable {
    let code: String
    let name: String?
    let participantId: Int
    let participantToken: String
    let isHost: Bool
    let players: [String]
    let roundTitle: String?
    let live: Bool
    let yourTurn: Bool

    var id: String { code }
    var seat: Seat { Seat(code: code, participantId: participantId, token: participantToken) }

    /// What to call it: the host's name for it, or who is in it.
    var title: String {
        if let name, !name.isEmpty { return name }
        return players.isEmpty ? "Just you" : "With " + players.formatted(.list(type: .and))
    }
}

/// Which notifications this phone gets. The wording is the server's.
struct PushSettings: Decodable, Equatable {
    struct Group: Decodable, Identifiable, Equatable {
        let key: String
        let label: String
        let detail: String
        var on: Bool
        var id: String { key }
    }
    var muted: Bool
    var groups: [Group]
}

struct RoundType: Codable, Identifiable, Hashable {
    let slug: String
    let label: String
    let example: String
    /// What the board asks for: "Top ten", "Any ten" and so on.
    let kind: String
    let rounds: Int

    var id: String { slug }
}

struct TenableCategory: Codable, Identifiable, Equatable {
    let slug: String
    let label: String
    let description: String
    let rounds: Int

    var id: String { slug }
}

// MARK: - Player card

// The same payload the web game's player modal reads, from
// GET /api/footballers/:id/card. That route predates the apps and speaks
// snake_case, so the keys are spelled out rather than renamed server-side —
// the web client decodes it as it stands and changing it would break there.
struct CardStint: Codable, Equatable {
    let years: String
    let club: String
    let apps: Int?
    let goals: Int?
    let stintType: String

    enum CodingKeys: String, CodingKey {
        case years, club, apps, goals
        case stintType = "stint_type"
    }

    var isInternational: Bool { stintType == "international" }
    var isYouth: Bool { stintType == "youth" }

    /// Wikipedia marks a loan with a leading arrow and/or a "(loan)" suffix,
    /// and a trial with "(trial)". The row shows the club and the tag apart,
    /// so strip them off the name rather than printing it raw.
    var parts: (name: String, tag: String?) {
        let loan = club.hasPrefix("→") || club.range(of: "(loan)", options: .caseInsensitive) != nil
        let trial = club.range(of: "(trial)", options: .caseInsensitive) != nil
        var name = club
        if let r = name.range(of: "^→\\s*", options: .regularExpression) { name.removeSubrange(r) }
        while let r = name.range(of: "\\s*\\((loan|trial)\\)", options: [.regularExpression, .caseInsensitive]) {
            name.removeSubrange(r)
        }
        return (name.trimmingCharacters(in: .whitespaces), loan ? "loan" : trial ? "trial" : nil)
    }

    /// "47 (18)", or just the appearances when the goals are unknown.
    var appsGoals: String {
        let a = apps ?? 0
        return goals != nil ? "\(a) (\(goals!))" : "\(a)"
    }
}

/// One trophy and how many times he won it. The name is the trophy alone —
/// "Champions League", not "3 Champions Leagues" — because the card prints
/// the count in its own column.
struct CardHonour: Codable, Equatable {
    let name: String
    let count: Int
}

struct FootballerCard: Codable, Equatable {
    let id: Int
    let name: String
    let fullName: String?
    let born: String?
    let birthplace: String?
    let heightCm: Int?
    let position: String?
    let nationality: String?
    let stints: [CardStint]
    /// Already in the order the card prints them and already stripped of the
    /// ones he never won — the server decides both, so the three cards cannot
    /// drift into three different orders. Defaulted because a card fetched
    /// from a server that predates the field must still decode.
    let honours: [CardHonour]

    enum CodingKeys: String, CodingKey {
        case id, name, born, birthplace, position, nationality, stints, honours
        case fullName = "full_name"
        case heightCm = "height_cm"
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        fullName = try c.decodeIfPresent(String.self, forKey: .fullName)
        born = try c.decodeIfPresent(String.self, forKey: .born)
        birthplace = try c.decodeIfPresent(String.self, forKey: .birthplace)
        heightCm = try c.decodeIfPresent(Int.self, forKey: .heightCm)
        position = try c.decodeIfPresent(String.self, forKey: .position)
        nationality = try c.decodeIfPresent(String.self, forKey: .nationality)
        stints = try c.decodeIfPresent([CardStint].self, forKey: .stints) ?? []
        honours = try c.decodeIfPresent([CardHonour].self, forKey: .honours) ?? []
    }

    var youth: [CardStint] { stints.filter(\.isYouth) }
    // Everything that is neither, rather than everything that is not
    // international — a youth row arriving would otherwise have been filed
    // as a senior spell, which is the one thing it must never be.
    var senior: [CardStint] { stints.filter { !$0.isInternational && !$0.isYouth } }
    var international: [CardStint] { stints.filter(\.isInternational) }

    /// "26 June 1991" — the long form the web modal shows, not the ISO date
    /// the database stores.
    var bornLong: String? {
        guard let born else { return nil }
        let iso = DateFormatter()
        iso.dateFormat = "yyyy-MM-dd"
        iso.locale = Locale(identifier: "en_GB")
        guard let date = iso.date(from: String(born.prefix(10))) else { return born }
        let out = DateFormatter()
        out.locale = Locale(identifier: "en_GB")
        out.dateFormat = "d MMMM yyyy"
        return out.string(from: date)
    }
}

// MARK: - Player lookup

/// One hit from the in-room player search. A name and just enough beside it
/// to tell two men with the same one apart.
struct PlayerLookupResult: Decodable, Identifiable {
    let id: Int
    let name: String
    let nationality: String?
    let position: String?
    let photoUrl: String?
    let club: String?
    let years: String?
}

// MARK: - History

/// One answer as it stood when the round ended.
///
/// `foundBy` is the name of whoever said it, or nil for one nobody got —
/// which is the whole reason anybody opens this screen.
struct HistoryAnswer: Decodable, Identifiable {
    let rank: Int
    let name: String
    let value: Double
    let unit: String?
    let display: String?
    let nationality: String?
    let photoUrl: String?
    let footballerId: Int?
    /// Whether this was one of the ten the board was asking for.
    ///
    /// False is the ranked tail — frozen with the round, ranked below the
    /// board, never answerable. It is listed because "who was eleventh" is
    /// the argument the room is having anyway, and it is kept apart because
    /// a name nobody could have scored is not a name anybody missed.
    let onBoard: Bool
    let foundBy: String?
    /// Who said it and got a near miss for it. Only ever set on a tail row.
    ///
    /// Separate from `foundBy` because the two are opposite results, and the
    /// row draws them in the two colours the room already saw live: green
    /// for the hit, orange for the near miss. One field in one colour would
    /// tell somebody they got a name that scored them nothing.
    let nearedBy: String?
    /// Nobody had ever recorded this man until somebody in this round said
    /// his name, and the game went and looked him up.
    ///
    /// A fact about the round rather than about the player: the next time he
    /// comes up he is in the database like everybody else. Defaulted so a
    /// round reviewed against an older server still decodes.
    let discovered: Bool?

    var id: Int { rank }
    var found: Bool { foundBy != nil }

    /// The country this answer stands for on a board of countries, and "" on
    /// every other board. The sort key of the review screen there.
    var nation: String { nationality ?? display ?? "" }

}

struct HistoryRound: Decodable, Identifiable {
    let instanceId: Int
    let seq: Int
    let title: String
    let metric: String
    let category: String
    let ordered: Bool
    let target: Int
    /// How many of the ten were named. The score.
    let found: Int
    /// How much of an unordered pool is not listed, because it was capped.
    let more: Int
    /// A board whose ten slots are ten COUNTRIES, named by naming a player.
    ///
    /// The review of one is a review of countries: the countries named and
    /// the countries missed, each A to Z by country, rather than one run in
    /// an order the round never had.
    let perNation: Bool
    let answers: [HistoryAnswer]

    var id: Int { instanceId }
    var score: String { "\(found) of \(target)" }
}

struct HistoryPage: Decodable {
    let rounds: [HistoryRound]
}

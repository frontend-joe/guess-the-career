import SwiftUI

// The introduction: what the game is, what a round can be, then a real first
// game set up with the host rather than described to them.
//
// Three slides, and the third is a short sequence. Nothing reaches the server
// until "Create game" except the account, so backing out half way leaves no
// empty room behind.
struct OnboardingView: View {
    @Environment(RoomStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    enum Step: Int, Comparable {
        case intro, rounds, account, settings, pick, invite

        static func < (a: Step, b: Step) -> Bool { a.rawValue < b.rawValue }
        /// Which of the three dots this step sits under.
        var slide: Int { min(rawValue, 2) }
    }

    @State private var step: Step = .intro
    @State private var busy = false
    @State private var error: String?

    @State private var email = ""
    @State private var password = ""
    @State private var hasAccount = false
    /// Signed up just now, so the server's name for them is only the front of
    /// their email address and not worth offering back.
    @State private var isNew = false

    @State private var name = ""
    @State private var rules = GameRules()

    @State private var starters: [PoolRound] = []
    @State private var startersFailed = false
    @State private var picked: PoolRound?
    @State private var browsing = false

    @FocusState private var focus: Field?
    private enum Field { case email, password, name }

    /// The steps this person will see on the last slide. Somebody already
    /// signed in is not asked to sign in again.
    @State private var setup: [Step] = [.account, .settings, .pick, .invite]

    var body: some View {
        VStack(spacing: 0) {
            topBar
            ScrollView {
                content
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 24)
                    .padding(.top, 12)
                    .padding(.bottom, 24)
                    .id(step)
                    .transition(.opacity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
            bottomBar
        }
        .background(BoardStyle.background.ignoresSafeArea())
        // The first two slides are slides, so they swipe. The rest are forms,
        // where a stray sideways drag should not lose your place.
        .simultaneousGesture(
            DragGesture(minimumDistance: 30).onEnded { drag in
                guard abs(drag.translation.width) > abs(drag.translation.height) * 1.5 else { return }
                if drag.translation.width < 0, step < .account { next() }
                if drag.translation.width > 0, step == .rounds { back() }
            }
        )
        .sheet(isPresented: $browsing) {
            RoundPickerView(footballOnly: true, bornFrom: rules.bornFrom, onPick: { picked = $0 }).presentationDragIndicator(.visible)
        }
        .task(id: rules.bornFrom) { await loadStarters() }
    }

    // MARK: - Chrome

    private var topBar: some View {
        ZStack {
            HStack(spacing: 7) {
                ForEach(0..<3, id: \.self) { i in
                    Capsule()
                        .fill(.white.opacity(i == step.slide ? 0.95 : 0.25))
                        .frame(width: i == step.slide ? 20 : 7, height: 7)
                }
            }
            .accessibilityElement()
            .accessibilityLabel("Slide \(step.slide + 1) of 3")

            HStack {
                // No way back out of the invite: the room exists by then.
                if step != .intro, step != .invite {
                    Button(action: back) {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 17, weight: .semibold))
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Back")
                }
                Spacer()
                if step != .invite {
                    Button("Skip") { store.finishOnboarding() }
                        .font(.body(16))
                        .frame(height: 44)
                        .padding(.trailing, 12)
                }
            }
            .foregroundStyle(.white.opacity(0.75))
            .disabled(busy)
        }
        .frame(height: 44)
        .padding(.horizontal, 8)
    }

    private var bottomBar: some View {
        VStack(spacing: 10) {
            if let error = error ?? (step == .invite ? store.error : nil) {
                Text(error)
                    .font(.body(14))
                    .foregroundStyle(Color(red: 0.97, green: 0.44, blue: 0.44))
                    .multilineTextAlignment(.center)
            }
            Button(action: primary) {
                ZStack {
                    Text(primaryLabel).opacity(busy ? 0 : 1)
                    if busy { ProgressView().tint(.white) }
                }
                .font(.body(17, weight: .semibold))
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 52)
                .background(
                    LinearGradient(colors: [BoardStyle.violet.top, BoardStyle.violet.bottom],
                                   startPoint: .top, endPoint: .bottom),
                    in: Capsule()
                )
                .opacity(canContinue ? 1 : 0.4)
            }
            .disabled(!canContinue || busy)

            // A phone that installed the app because of an invite opens it
            // here, with nothing to host and a game waiting for it.
            // Out of the way while typing, when the field needs the room.
            if step == .account, focus == nil {
                Button("Joining a mate\u{2019}s game? Enter their code") { store.finishOnboarding() }
                    .font(.body(15))
                    .foregroundStyle(.white.opacity(0.75))
                    .frame(minHeight: 44)
                    .disabled(busy)
            }
        }
        .padding(.horizontal, 24)
        .padding(.top, 8)
        .padding(.bottom, 12)
    }

    private var primaryLabel: String {
        switch step {
        case .intro: "Next"
        case .rounds: "Set up my first game"
        case .account: hasAccount ? "Sign in" : "Create account"
        case .settings: "Choose a round"
        case .pick: "Create game"
        case .invite: "Go to the game"
        }
    }

    private var canContinue: Bool {
        switch step {
        case .account: looksLikeEmail && password.count >= (hasAccount ? 1 : 8)
        case .settings: !name.trimmed.isEmpty
        case .pick: picked != nil
        default: true
        }
    }

    /// Enough to catch a slip. The server has the real opinion.
    private var looksLikeEmail: Bool {
        email.trimmed.wholeMatch(of: /[^@\s]+@[^@\s]+\.[^@\s]{2,}/) != nil
    }

    // MARK: - Moving

    private func primary() {
        switch step {
        case .intro: next()
        case .rounds: beginSetup()
        case .account: run { try await signIn() }
        case .settings: run { try await saveName() }
        case .pick: run { try await create() }
        case .invite: store.finishOnboarding()
        }
    }

    private func beginSetup() {
        // A host who reopened this from the lobby has an account already.
        let signedIn = store.accessToken != nil
        setup = signedIn ? [.settings, .pick, .invite] : [.account, .settings, .pick, .invite]
        go(setup[0])
        if signedIn { Task { await loadName() } }
    }

    private func next() {
        step == .rounds ? beginSetup() : go(.rounds)
    }

    private func back() {
        guard !busy else { return }
        if let i = setup.firstIndex(of: step), i > 0, !(setup[i - 1] == .account && store.accessToken != nil) {
            go(setup[i - 1])
        } else {
            go(step == .rounds ? .intro : .rounds)
        }
    }

    private func go(_ to: Step) {
        focus = nil
        error = nil
        withAnimation(.easeInOut(duration: reduceMotion ? 0.15 : 0.25)) { step = to }
    }

    private func run(_ body: @escaping () async throws -> Void) {
        focus = nil
        error = nil
        busy = true
        Task {
            do { try await body() } catch { self.error = API.humanMessage(error) }
            busy = false
        }
    }

    // MARK: - Doing

    private func signIn() async throws {
        let address = email.trimmed
        store.signedIn(
            hasAccount
                ? try await API.signIn(email: address, password: password)
                : try await API.signUp(email: address, password: password)
        )
        isNew = !hasAccount
        password = ""
        await loadName()
        go(.settings)
    }

    private func loadName() async {
        guard name.isEmpty else { return }
        if let saved = PushStore.shared.savedDisplayName {
            name = saved
        } else if !isNew, let token = store.accessToken {
            name = (try? await API.account(accessToken: token).displayName) ?? ""
        }
    }

    private func saveName() async throws {
        guard let token = store.accessToken else { return go(.account) }
        // Before the room exists: creating it copies the name onto the host's
        // card, and a rename afterwards would miss it.
        _ = try await API.setDisplayName(String(name.trimmed.prefix(30)), accessToken: token)
        PushStore.shared.noteDisplayName(String(name.trimmed.prefix(30)))
        go(.pick)
    }

    private func create() async throws {
        guard let token = store.accessToken, let picked else { return }
        let joined = try await API.createRoom(
            accessToken: token, name: nil, pushToken: PushStore.shared.tokenForJoin,
            rules: rules, deviceSecret: PushStore.shared.secret
        )
        PushStore.shared.adopt(secret: joined.deviceSecret)
        let ready = await store.hostFirstGame(joined, roundId: picked.roundId)
        go(.invite)
        if !ready { error = "That round wouldn\u{2019}t load. You can choose another once you\u{2019}re in." }
    }

    private func loadStarters() async {
        startersFailed = false
        // A round chosen for one set of players may not work for another.
        starters = []
        picked = nil
        do {
            starters = try await API.starterRounds(bornFrom: rules.bornFrom)
        } catch {
            // Overtaken by another change of year, which loads its own.
            startersFailed = !Task.isCancelled
        }
    }

    // MARK: - Slides

    @ViewBuilder
    private var content: some View {
        switch step {
        case .intro: intro
        case .rounds: roundTypes
        case .account: account
        case .settings: settings
        case .pick: pick
        case .invite: invite
        }
    }

    private func heading(_ title: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let i = setup.firstIndex(of: step), step.slide == 2 {
                Text("Step \(i + 1) of \(setup.count)")
                    .font(.body(13, weight: .semibold))
                    .foregroundStyle(BoardStyle.green.top)
            }
            Text(title)
                .font(.display(28))
                .foregroundStyle(.white)
                .accessibilityAddTraits(.isHeader)
            Text(detail)
                .font(.body(16))
                .foregroundStyle(.white.opacity(0.7))
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var intro: some View {
        VStack(alignment: .leading, spacing: 22) {
            heading("Ten answers. Find them all.",
                    "Every round is a list of ten. You and your mates fill the board together.")
            DemoBoard()
            VStack(alignment: .leading, spacing: 14) {
                point("keyboard", BoardStyle.green.top, "Type a name", "Get it right and it lands on the board.")
                point("scope", Color(red: 0.98, green: 0.75, blue: 0.14), "Nearly",
                      "Amber means they just missed the ten.")
                point("lightbulb.fill", BoardStyle.violet.top, "Stuck?",
                      "The host can hold Clue on any row to give everyone a hint.")
            }
        }
    }

    private func point(_ icon: String, _ tint: Color, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: icon)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.body(16, weight: .semibold)).foregroundStyle(.white)
                Text(detail).font(.body(15)).foregroundStyle(.white.opacity(0.7))
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    private var roundTypes: some View {
        VStack(alignment: .leading, spacing: 20) {
            heading("Three kinds of round",
                    "There are thousands to choose from, each marked Easy, Medium or Hard.")
            VStack(spacing: 12) {
                kind("list.number", "Top ten",
                     "The order counts. Every answer has its own place.",
                     "Premier League players (most goals of all time)")
                kind("checklist", "Any ten",
                     "More than ten right answers. Any ten will do.",
                     "Brazilian players who have won the World Cup")
                kind("flag.fill", "All different",
                     "Ten players, ten countries. Each country only counts once.",
                     "Arsenal players (10 different nationalities)")
            }
        }
    }

    private func kind(_ icon: String, _ title: String, _ detail: String, _ example: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: icon)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(BoardStyle.violet.top)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.body(17, weight: .semibold)).foregroundStyle(.white)
                Text(detail).font(.body(15)).foregroundStyle(.white.opacity(0.7))
                Text(example).font(.body(14, weight: .medium)).foregroundStyle(BoardStyle.green.top)
                    .padding(.top, 2)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(14)
        .background(BoardStyle.titleBand, in: RoundedRectangle(cornerRadius: 16))
        .accessibilityElement(children: .combine)
    }

    private var account: some View {
        VStack(alignment: .leading, spacing: 20) {
            heading(hasAccount ? "Welcome back" : "Create your account",
                    hasAccount ? "Sign in to host a game."
                               : "You need one to host. Your mates don\u{2019}t: they join with a link.")
            VStack(alignment: .leading, spacing: 14) {
                field("Email") {
                    TextField("", text: $email)
                        .keyboardType(.emailAddress)
                        .textContentType(.username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focus, equals: .email)
                        .submitLabel(.next)
                        .onSubmit { focus = .password }
                }
                field("Password", hint: hasAccount ? nil : "At least 8 characters") {
                    SecureField("", text: $password)
                        .textContentType(hasAccount ? .password : .newPassword)
                        .focused($focus, equals: .password)
                        .submitLabel(.go)
                        .onSubmit { if canContinue, !busy { primary() } }
                }
            }
            Button(hasAccount ? "New here? Create an account" : "I already have an account") {
                hasAccount.toggle()
                error = nil
            }
            .font(.body(15, weight: .semibold))
            .foregroundStyle(BoardStyle.green.top)
            .frame(minHeight: 44)
        }
    }

    private func field<F: View>(_ label: String, hint: String? = nil, @ViewBuilder _ input: () -> F) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.body(14, weight: .semibold)).foregroundStyle(.white.opacity(0.85))
            input()
                .font(.body(17))
                .foregroundStyle(.white)
                .padding(.horizontal, 14)
                .frame(height: 50)
                .background(BoardStyle.titleBand, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityLabel(label)
            if let hint {
                Text(hint).font(.body(13)).foregroundStyle(.white.opacity(0.6))
            }
        }
    }

    private var settings: some View {
        VStack(alignment: .leading, spacing: 20) {
            heading("Your game", "How will you be playing?")
            field("Your name", hint: "This is what your mates will see.") {
                TextField("", text: $name)
                    .textContentType(.nickname)
                    .textInputAutocapitalization(.words)
                    .focused($focus, equals: .name)
                    .submitLabel(.done)
            }
            group("How you play") {
                choice("person.3.fill", "Collaborate", "Everyone guesses at once, as a team.",
                       selected: rules.mode == .collaborate) { rules.mode = .collaborate }
                choice("arrow.triangle.2.circlepath", "Take turns",
                       "One player at a time. You\u{2019}ll get a notification when it\u{2019}s your go.",
                       selected: rules.mode == .turns) { rules.mode = .turns }
            }
            group("Lives") {
                LivesPicker(lives: $rules.lives)
                Text(rules.livesDetail)
                    .font(.body(14))
                    .foregroundStyle(.white.opacity(0.7))
                    .fixedSize(horizontal: false, vertical: true)
            }
            group("Players born") {
                Menu {
                    Picker("Players born", selection: $rules.bornFrom) { BirthYearOptions() }
                } label: {
                    HStack {
                        Text(GameRules.bornLabel(rules.bornFrom))
                            .font(.body(16, weight: .semibold))
                            .foregroundStyle(.white)
                        Spacer()
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(.white.opacity(0.6))
                    }
                    .modifier(ChoiceCard(selected: false))
                }
                .accessibilityLabel("Players born, \(GameRules.bornLabel(rules.bornFrom))")
                Text(rules.bornDetail)
                    .font(.body(14))
                    .foregroundStyle(.white.opacity(0.7))
                    .fixedSize(horizontal: false, vertical: true)
            }
            group("Video") {
                choice("video.fill", "Video call", "Everyone sees and hears each other in the app.",
                       selected: rules.video) { rules.video = true }
                choice("rectangle.grid.1x2.fill", "Just the board",
                       "No camera or microphone. Good if you\u{2019}re in the same room.",
                       selected: !rules.video) { rules.video = false }
            }
            Text("You can\u{2019}t change these once the game is created.")
                .font(.body(13))
                .foregroundStyle(.white.opacity(0.6))
        }
    }

    private func group<G: View>(_ title: String, @ViewBuilder _ body: () -> G) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.body(14, weight: .semibold))
                .foregroundStyle(.white.opacity(0.85))
                .accessibilityAddTraits(.isHeader)
            body()
        }
    }

    private func choice(
        _ icon: String, _ title: String, _ detail: String, selected: Bool, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(BoardStyle.violet.top)
                    .frame(width: 28)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.body(16, weight: .semibold)).foregroundStyle(.white)
                    Text(detail).font(.body(14)).foregroundStyle(.white.opacity(0.7))
                        .multilineTextAlignment(.leading)
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                tick(selected)
            }
            .modifier(ChoiceCard(selected: selected))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func tick(_ on: Bool) -> some View {
        Image(systemName: on ? "checkmark.circle.fill" : "circle")
            .font(.system(size: 20))
            .foregroundStyle(on ? BoardStyle.green.top : .white.opacity(0.3))
            .accessibilityHidden(true)
    }

    private var pick: some View {
        VStack(alignment: .leading, spacing: 20) {
            heading("Pick your first round", "These are good ones to start with.")
            VStack(spacing: 10) {
                // A round found by browsing goes on top, so the thing that is
                // selected is always on screen.
                if let picked, !starters.contains(picked) { roundRow(picked) }
                if starters.isEmpty, !startersFailed {
                    ProgressView().tint(.white).frame(maxWidth: .infinity, minHeight: 120)
                }
                ForEach(starters) { roundRow($0) }
                if startersFailed {
                    Button("Couldn\u{2019}t load the suggestions. Try again") { Task { await loadStarters() } }
                        .font(.body(15))
                        .foregroundStyle(.white.opacity(0.75))
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
            }
            Button { browsing = true } label: {
                Label("Browse by round type", systemImage: "magnifyingglass")
                    .font(.body(15, weight: .semibold))
                    .foregroundStyle(BoardStyle.green.top)
                    .frame(minHeight: 44)
            }
        }
        .disabled(busy)
    }

    private func roundRow(_ round: PoolRound) -> some View {
        let selected = picked == round
        return Button { picked = round } label: {
            HStack(spacing: 10) {
                Text(round.title)
                    .font(.body(15, weight: .medium))
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 4)
                if let grade = round.grade { GradeBadge(grade: grade) }
                tick(selected)
            }
            .modifier(ChoiceCard(selected: selected))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var invite: some View {
        let mates = (store.state?.participants ?? []).filter { $0.id != store.seat?.participantId }
        return VStack(alignment: .leading, spacing: 20) {
            heading("Invite your mates", "Your game is ready. Send them the link and they\u{2019}re in.")
            if let link = store.inviteLink, let code = store.state?.code {
                ShareLink(item: link, message: Text("Join my Tenable game")) {
                    Label("Share the link", systemImage: "square.and.arrow.up")
                        .font(.body(17, weight: .semibold))
                        .foregroundStyle(.black)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(BoardStyle.green.top, in: Capsule())
                }
                VStack(spacing: 4) {
                    Text("Or give them this code")
                        .font(.body(14)).foregroundStyle(.white.opacity(0.7))
                    Text(code)
                        .font(.display(30)).kerning(4).foregroundStyle(.white)
                        .textSelection(.enabled)
                        .accessibilityLabel(code.map(String.init).joined(separator: " "))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(BoardStyle.titleBand, in: RoundedRectangle(cornerRadius: 16))
            }
            VStack(alignment: .leading, spacing: 10) {
                Text(mates.isEmpty ? "Nobody\u{2019}s here yet" : "In the game")
                    .font(.body(14, weight: .semibold)).foregroundStyle(.white.opacity(0.7))
                ForEach(mates) { mate in
                    Label(mate.displayName, systemImage: "checkmark.circle.fill")
                        .font(.body(16))
                        .foregroundStyle(.white)
                }
            }
            Text("They can join after you go in, too. Press Start when everyone\u{2019}s here.")
                .font(.body(14))
                .foregroundStyle(.white.opacity(0.7))
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct ChoiceCard: ViewModifier {
    let selected: Bool

    func body(content: Content) -> some View {
        content
            .padding(14)
            .background(BoardStyle.titleBand, in: RoundedRectangle(cornerRadius: 14))
            .overlay {
                RoundedRectangle(cornerRadius: 14)
                    .strokeBorder(selected ? BoardStyle.green.top : .clear, lineWidth: 2)
            }
            .contentShape(Rectangle())
    }
}

/// The top of a real board, playing itself: two right answers and a near miss,
/// then still. It plays once. A loop beside the words that explain it is a
/// thing to look away from.
private struct DemoBoard: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var found: Set<Int> = []
    @State private var near = false

    private static let names = [1: "Alan Shearer", 2: "Harry Kane"]

    var body: some View {
        VStack(spacing: 5) {
            ForEach(1...5, id: \.self) { rank in
                let name = found.contains(rank) ? Self.names[rank] : nil
                let fill = name == nil ? BoardStyle.violet : BoardStyle.green
                Text(name?.uppercased() ?? "\(rank)")
                    .font(.display(14))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 34)
                    .background(
                        LinearGradient(colors: [fill.top, fill.bottom], startPoint: .top, endPoint: .bottom),
                        in: Capsule()
                    )
                    .containerRelativeFrame(.horizontal) { width, _ in
                        (width - 48) * BoardStyle.widthFraction(rank: rank)
                    }
            }
            Text("Premier League players (most goals of all time)")
                .font(.display(13))
                .foregroundStyle(.white)
                .multilineTextAlignment(.center)
                .padding(.top, 8)
            Text("Michael Owen \u{00B7} 11th")
                .font(.body(14, weight: .bold))
                .foregroundStyle(Color(red: 0.11, green: 0.09, blue: 0.02))
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(Color(red: 0.98, green: 0.75, blue: 0.14), in: Capsule())
                .opacity(near ? 1 : 0)
                .scaleEffect(near || reduceMotion ? 1 : 0.88)
                .padding(.top, 4)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement()
        .accessibilityLabel("Example: most Premier League goals. Alan Shearer is first, Harry Kane is second, and Michael Owen just misses out in 11th.")
        .task {
            guard !reduceMotion else {
                found = [1, 2]
                near = true
                return
            }
            for play in [{ _ = found.insert(1) }, { near = true }, { _ = found.insert(2) }] {
                try? await Task.sleep(for: .seconds(0.9))
                guard !Task.isCancelled else { return }
                withAnimation(.spring(response: 0.35, dampingFraction: 0.85)) { play() }
            }
        }
    }
}

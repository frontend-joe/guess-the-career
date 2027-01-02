import SwiftUI

@main
struct GuessTheListApp: App {
    @State private var store = RoomStore()
    // Remote notifications are still delivered to a UIApplicationDelegate,
    // with no SwiftUI equivalent. See Push/AppDelegate.swift.
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var push = PushStore.shared

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .preferredColorScheme(.dark)
                // Sign-in and seat together, and awaitable: an invite tapped at
                // launch waits on this rather than joining in front of it.
                .task { await store.launch() }
                .onOpenURL { store.handleInvite($0) }
                // A tapped notification and a tapped link are the same thing
                // and go the same way in. `initial: true` is what catches the
                // tap that LAUNCHED the app, which arrives before this view
                // has drawn and would otherwise be dropped.
                .onChange(of: push.pendingInvite, initial: true) { _, invite in
                    guard let invite else { return }
                    push.pendingInvite = nil
                    store.handleInvite(invite)
                }
        }
    }
}

struct RootView: View {
    @Environment(RoomStore.self) private var store

    var body: some View {
        // Ahead of the phase, because its last step happens in a room that
        // already exists: the invite cannot be shared before there is one.
        if store.showingOnboarding {
            OnboardingView()
        } else {
            switch store.phase {
            case .lobby: LobbyView()
            // A different game is a different screen: half a guess typed at one
            // board has no business on the next.
            case .inRoom: RoomView().id(store.seat?.code)
            }
        }
    }
}

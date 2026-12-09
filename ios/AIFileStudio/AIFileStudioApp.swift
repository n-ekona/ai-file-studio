import SwiftUI

@main
struct AIFileStudioApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
        }
    }
}

struct RootView: View {
    @EnvironmentObject private var app: AppModel

    var body: some View {
        Group {
            if app.status == .connected {
                TabView {
                    BrowseView()
                        .tabItem { Label("ブラウズ", systemImage: "folder") }
                    AISearchView()
                        .tabItem { Label("AI検索", systemImage: "sparkle.magnifyingglass") }
                    OrganizeView()
                        .tabItem { Label("AI整理", systemImage: "wand.and.stars") }
                    SettingsView()
                        .tabItem { Label("設定", systemImage: "gear") }
                }
            } else {
                SetupView()
            }
        }
    }
}

import SwiftUI
import CueDeckCore

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var token = ""
    @State private var confirmDisconnect = false
    @State private var signingIn = false
    @State private var showTokenField = false
    @AppStorage(Appearance.key) private var appearance = Appearance.system.rawValue
    @AppStorage(LessonAhead.key) private var lessonsAhead = true

    /// "Sign in with GitHub" needs the OAuth app's client id (App/Config.swift).
    static var canSignIn: Bool { !Config.githubClientID.isEmpty }

    var body: some View {
        @Bindable var model = model
        NavigationStack {
            Form {
                Section {
                    if model.hasToken {
                        LabeledContent("GitHub", value: "Connected")
                        statusRow
                        Button("Sync now") { Task { await model.sync() } }.disabled(model.syncing)
                        Button("Disconnect", role: .destructive) { confirmDisconnect = true }
                    } else if Self.canSignIn {
                        Button { signingIn = true } label: {
                            Label("Sign in with GitHub", systemImage: "person.badge.key")
                        }
                        DisclosureGroup("Advanced: paste a token", isExpanded: $showTokenField) { tokenFields }
                    } else {
                        tokenFields
                    }
                } header: {
                    Text("Sync")
                } footer: {
                    Text(model.hasToken
                         ? "Decks come from CueDeck in Chrome. Your progress is saved to the same private gist, so it's kept if you reinstall."
                         : Self.canSignIn
                         ? "Sign in with a code: GitHub asks you to approve access to your gists. Or paste the same token as Subling. It stays on this iPhone."
                         : "Use the same token as Subling. A new token needs Account permissions → Gists: Read and write. It stays on this iPhone.")
                }

                Section {
                    Stepper(value: $model.newPerDay, in: 0...500, step: 5) {
                        LabeledContent("New cards a day", value: "\(model.newPerDay)")
                    }
                    Stepper(value: $model.reviewsPerDay, in: 10...5000, step: 50) {
                        LabeledContent("Reviews a day", value: "\(model.reviewsPerDay)")
                    }
                } header: {
                    Text("Daily limits")
                } footer: {
                    Text("For each deck. A day starts at 4 am.")
                }

                Section {
                    Picker("Target recall", selection: $model.retention) {
                        Text("80%").tag(0.8)
                        Text("85%").tag(0.85)
                        Text("90%").tag(0.9)
                        Text("95%").tag(0.95)
                    }
                } header: {
                    Text("Scheduling")
                } footer: {
                    Text("How likely you are to remember a card when it comes back. Higher means more reviews. CueDeck schedules with FSRS, the same method as Anki.")
                }

                Section {
                    Toggle("Make Lessons Ahead of Time", isOn: $lessonsAhead)
                } header: {
                    Text("Teach me")
                } footer: {
                    Text("While a deck is open, Apple Intelligence writes lessons for its next cards on this iPhone, so they open at once.")
                }

                Section {
                    Picker("Appearance", selection: $appearance) {
                        ForEach(Appearance.allCases) { Text($0.label).tag($0.rawValue) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                } header: {
                    Text("Appearance")
                } footer: {
                    Text("Light or dark for CueDeck only, or the same as the rest of your iPhone.")
                }

                Section {
                    Text("Make cards from any video with CueDeck in Chrome, then turn on Phone & sync in its settings with the same token. New decks show up here when you pull down to refresh.")
                        .font(.subheadline)
                    Text("CueDeck also runs in Safari on this iPhone: Settings → Apps → Safari → Extensions.")
                        .font(.subheadline).foregroundStyle(.secondary)
                } header: {
                    Text("Making cards")
                }

                Section {
                    LabeledContent("Version", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
                    Link("CueDeck on GitHub", destination: URL(string: "https://github.com/dynnx/cuedeck")!)
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .sheet(isPresented: $signingIn) { GitHubSignInView() }
            .confirmationDialog("Disconnect GitHub?", isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button("Disconnect", role: .destructive) { model.disconnect() }
            } message: {
                Text("Your decks and progress stay on this iPhone. Syncing stops until you add a token again.")
            }
        }
    }

    @ViewBuilder private var tokenFields: some View {
        SecureField("GitHub token", text: $token)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .font(.body.monospaced())
        Button("Connect") { Task { await model.setToken(token); token = "" } }
            .disabled(token.trimmingCharacters(in: .whitespaces).isEmpty)
        Link("Make a token on GitHub", destination: URL(string: "https://github.com/settings/personal-access-tokens/new")!)
    }

    @ViewBuilder private var statusRow: some View {
        if model.syncing {
            HStack { Text("Syncing…").foregroundStyle(.secondary); Spacer(); ProgressView() }
        } else if let err = model.syncError {
            Text(err).foregroundStyle(.red).font(.footnote)
        } else if model.gistHasNoDecks {
            Text("Connected. No CueDeck decks in the gist yet.").font(.footnote).foregroundStyle(.secondary)
        } else if let last = model.lastSync {
            LabeledContent("Last sync") { Text(last, format: .relative(presentation: .named)) }
        }
    }
}

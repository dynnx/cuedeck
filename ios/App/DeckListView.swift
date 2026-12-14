import SwiftUI
import PhotosUI
import UniformTypeIdentifiers
import CueDeckCore

struct DeckListView: View {
    @Environment(AppModel.self) private var model
    @State private var showSettings = false
    @State private var studying: StudyTarget?
    @State private var importing = false
    @State private var scanning = false
    @State private var pickingPhotos = false
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var loadingPhotos = false
    @State private var importInput: ImportInput?
    @State private var deleting: Deck?
    @State private var renaming: Deck?
    /// The deck on screen, if any.
    @State private var path: [String] = []

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if model.decks.isEmpty {
                    emptyState
                } else {
                    let all = model.counts(model.decks)
                    Section {
                        TodayRow(counts: all, decks: model.decks.filter { !$0.cards.isEmpty }.count) { studying = StudyTarget(deckIds: nil) }
                    }
                    Section {
                        ForEach(model.decks) { deck in
                            NavigationLink(value: deck.id) { DeckRow(deck: deck) }
                                .swipeActions(edge: .trailing) {
                                    if deck.isPhoneDeck {
                                        Button { deleting = deck } label: { Label("Delete", systemImage: "trash") }
                                            .tint(.red)
                                    }
                                }
                                // Long press; Rename is also in VoiceOver's Actions rotor.
                                .contextMenu {
                                    Button { renaming = deck } label: { Label("Rename", systemImage: "pencil") }
                                    if deck.isPhoneDeck {
                                        Button(role: .destructive) { deleting = deck } label: { Label("Delete", systemImage: "trash") }
                                    }
                                }
                                .accessibilityAction(named: "Rename") { renaming = deck }
                        }
                    } header: {
                        Text("Decks")
                    } footer: {
                        syncFooter
                    }
                }
                if let err = model.syncError, model.decks.isEmpty {
                    Section { Label(err, systemImage: "exclamationmark.triangle").foregroundStyle(.red).font(.footnote) }
                }
            }
            .navigationTitle("CueDeck")
            .navigationDestination(for: String.self) { id in DeckView(deckId: id, studying: $studying) }
            .refreshable { await model.sync() }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if model.syncing || loadingPhotos { ProgressView() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    addMenu
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showSettings = true } label: { Image(systemName: "gearshape") }
                        .accessibilityLabel("Settings")
                }
            }
            .sheet(isPresented: $showSettings) { SettingsView() }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.pdf]) { result in
                if case .success(let url) = result { importInput = .pdf(url) }
            }
            .fullScreenCover(isPresented: $scanning) {
                DocumentScanner { images in
                    scanning = false
                    if !images.isEmpty { importInput = .scan(images) }
                }
                .ignoresSafeArea()
            }
            .photosPicker(isPresented: $pickingPhotos, selection: $photoItems, maxSelectionCount: 20,
                          selectionBehavior: .ordered, matching: .images)
            .onChange(of: photoItems) { _, items in
                guard !items.isEmpty else { return }
                loadingPhotos = true
                Task {
                    var images: [UIImage] = []
                    for item in items {
                        if let data = try? await item.loadTransferable(type: Data.self), let img = UIImage(data: data) { images.append(img) }
                    }
                    photoItems = []
                    loadingPhotos = false
                    if !images.isEmpty { importInput = .scan(images) }
                }
            }
            .sheet(item: $importInput) { input in ImportView(input: input) }
            .renameDeckSheet($renaming)
            .confirmationDialog(deleting.map { "Delete “\($0.displayName)”?" } ?? "", isPresented: Binding(
                get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { deck in
                Button("Delete Deck", role: .destructive) { model.deletePhoneDeck(deck.id) }
            } message: { _ in
                Text(model.hasToken ? "The deck and its progress are removed from this iPhone and from sync." : "The deck and its progress are removed from this iPhone.")
            }
            .onChange(of: model.openedPDF, initial: true) { _, url in
                guard let url else { return }
                model.openedPDF = nil
                importInput = .pdf(url)
            }
            .onChange(of: model.openedDeck, initial: true) { _, id in
                guard let id else { return }
                model.openedDeck = nil
                // Already there: leave it as it was left, a study session included.
                guard path != [id] else { return }
                showSettings = false
                studying = nil
                path = [id]
            }
            .fullScreenCover(item: $studying) { t in
                StudyView(deckIds: t.deckIds)
            }
        }
    }

    private var addMenu: some View {
        Menu {
            if DocumentScanner.isAvailable {
                Button { scanning = true } label: { Label("Scan Assignment or Notes", systemImage: "doc.viewfinder") }
            }
            Button { pickingPhotos = true } label: { Label("Choose Photos", systemImage: "photo.on.rectangle") }
            Button { importing = true } label: { Label("Import PDF", systemImage: "doc") }
        } label: {
            Image(systemName: "plus")
        }
        .accessibilityLabel("New deck")
    }

    /// Photo of an assignment → cards: the main way in on a phone.
    @ViewBuilder private var makeButtons: some View {
        if DocumentScanner.isAvailable {
            Button { scanning = true } label: { Label("Scan an Assignment", systemImage: "doc.viewfinder") }
                .buttonStyle(.borderedProminent)
            Button("Choose Photos") { pickingPhotos = true }
        } else {
            Button { pickingPhotos = true } label: { Label("Choose Photos", systemImage: "photo.on.rectangle") }
                .buttonStyle(.borderedProminent)
        }
        Button("Make cards from a PDF") { importing = true }
    }

    @ViewBuilder private var emptyState: some View {
        if !model.hasToken {
            ContentUnavailableView {
                Label("Connect your decks", systemImage: "rectangle.stack")
            } description: {
                Text("Cards you make with CueDeck in Chrome come here through a private GitHub gist. Add the same GitHub token you use for Subling.")
            } actions: {
                makeButtons
                Button(SettingsView.canSignIn ? "Connect GitHub" : "Add GitHub token") { showSettings = true }
            }
            .listRowBackground(Color.clear)
        } else if model.syncing && model.lastSync == nil {
            HStack { Spacer(); ProgressView("Loading decks…"); Spacer() }.listRowBackground(Color.clear).padding(.vertical, 40)
        } else {
            ContentUnavailableView {
                Label("No decks yet", systemImage: "rectangle.stack.badge.plus")
            } description: {
                Text(model.gistHasNoDecks || model.lastSync != nil
                     ? "Make cards with CueDeck in Chrome and turn on Phone & sync in its settings, with the same token. Then pull down here."
                     : "Pull down to sync.")
            } actions: {
                makeButtons
            }
            .listRowBackground(Color.clear)
        }
    }

    /// "Synced 2 min ago", "Syncing…" or the last error. Pull down to sync again.
    @ViewBuilder private var syncFooter: some View {
        let _ = model.tick
        if model.syncing {
            Text("Syncing…")
        } else if let err = model.syncError {
            Label(err, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
        } else if let last = model.lastSync, model.hasToken {
            Text("Synced \(Self.ago(last))")
        } else if !model.hasToken {
            Text("On this iPhone only. Add a GitHub token in Settings to sync.")
        }
    }

    static func ago(_ date: Date) -> String {
        let secs = Date().timeIntervalSince(date)
        if secs < 60 { return "just now" }
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .short
        // "2 min. ago" → "2 min ago"
        return f.localizedString(fromTimeInterval: -secs).replacingOccurrences(of: ".", with: "")
    }
}

struct StudyTarget: Identifiable {
    let deckIds: [String]?
    var id: String { deckIds?.joined(separator: ",") ?? "all" }
}

private struct TodayRow: View {
    let counts: Counts
    let decks: Int
    let study: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(counts.total == 0 ? "All caught up" : "\(counts.total) to study")
                        .font(.title2.weight(.bold))
                    Text(counts.total == 0 ? "Nothing is due right now." : "Across \(decks) \(decks == 1 ? "deck" : "decks")")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer()
                CountsView(counts: counts)
            }
            if counts.total > 0 {
                Button(action: study) {
                    Text("Study all").font(.headline).frame(maxWidth: .infinity).padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(.vertical, 6)
    }
}

private struct DeckRow: View {
    @Environment(AppModel.self) private var model
    let deck: Deck

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(deck.displayName).font(.body.weight(.medium)).lineLimit(2)
                Text(subtitle).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                if let ex = model.exam(deck.id) {
                    let n = ex.daysLeft(now: nowMs()) ?? 9
                    Label(ex.label(now: nowMs()), systemImage: "calendar")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(n <= 1 ? Color.orange : Color.accentColor)
                }
            }
            Spacer(minLength: 8)
            CountsView(counts: model.counts([deck]), size: .footnote)
        }
        .padding(.vertical, 2)
    }

    private var subtitle: String {
        let n = deck.cards.count
        // A set whose cards were all deleted stays in Chrome's library, empty; it stays here too.
        let cards = n == 0 ? "No cards" : "\(n) \(n == 1 ? "note" : "notes")"
        if deck.source.kind == "pdf" { return deck.isPhoneDeck ? "Made on iPhone · \(cards)" : "PDF · \(cards)" }
        return deck.source.channel.isEmpty ? cards : "\(deck.source.channel) · \(cards)"
    }
}

import SwiftUI
import CueDeckCore

/// A card picked for editing (long press → Edit).
struct CardEditTarget: Identifiable {
    let deckId: String
    let card: Card
    var id: String { deckId + "/" + card.id }
}

/// Edit a synced card's front, back, hint and extra. Phone decks change in place; a Chrome deck's
/// change is sent through the gist and applied by Chrome on its next sync.
struct CardEditView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let target: CardEditTarget
    @State private var front: String
    @State private var back: String
    @State private var hint: String
    @State private var extra: String

    init(target: CardEditTarget) {
        self.target = target
        _front = State(initialValue: target.card.front)
        _back = State(initialValue: target.card.back)
        _hint = State(initialValue: target.card.hint)
        _extra = State(initialValue: target.card.extra)
    }

    private var isCloze: Bool { target.card.type == .cloze }
    private var changed: Bool {
        front != target.card.front || back != target.card.back || hint != target.card.hint || extra != target.card.extra
    }
    private var empty: Bool { front.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(isCloze ? "Text" : "Front", text: $front, axis: .vertical).lineLimit(2...10)
                } header: {
                    Text(isCloze ? "Text" : "Front")
                } footer: {
                    if isCloze { Text(verbatim: "The hidden part is written as {{c1::…}}.") }
                }
                if !isCloze || !back.isEmpty {
                    Section(isCloze ? "Note" : "Back") {
                        TextField("Back", text: $back, axis: .vertical).lineLimit(1...8)
                    }
                }
                Section("Hint") {
                    TextField("Hint", text: $hint, axis: .vertical).lineLimit(1...4)
                }
                Section {
                    TextField("Extra", text: $extra, axis: .vertical).lineLimit(1...12)
                } header: {
                    Text("Extra")
                } footer: {
                    Text(verbatim: "Shown with the answer. Math is written in LaTeX between \\( and \\); formatting tags are kept as written.")
                }
                if !PhoneDecks.isPhoneId(target.deckId) {
                    Section {
                        Label("This deck comes from CueDeck in Chrome. The change is sent with the next sync, and Chrome saves it into the deck.",
                              systemImage: "arrow.triangle.2.circlepath")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle("Edit Card")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        model.editCard(deck: target.deckId, card: target.card.id, front: front, back: back, hint: hint, extra: extra)
                        dismiss()
                    }
                    .disabled(!changed || empty)
                }
            }
        }
        .interactiveDismissDisabled(changed)
    }
}

/// "Delete Card" confirmation, shared by the deck view and study.
struct DeleteCardDialog: ViewModifier {
    @Environment(AppModel.self) private var model
    @Binding var target: CardEditTarget?
    var deleted: (CardEditTarget) -> Void = { _ in }

    func body(content: Content) -> some View {
        content.confirmationDialog("Delete this card?", isPresented: Binding(get: { target != nil }, set: { if !$0 { target = nil } }),
                                   titleVisibility: .visible, presenting: target) { t in
            Button(model.isLastCard(deck: t.deckId) && PhoneDecks.isPhoneId(t.deckId) ? "Delete Card and Deck" : "Delete Card",
                   role: .destructive) {
                model.deleteCard(deck: t.deckId, card: t.card.id)
                deleted(t)
            }
        } message: { t in
            Text(message(t))
        }
    }

    private func message(_ t: CardEditTarget) -> String {
        if PhoneDecks.isPhoneId(t.deckId) {
            return model.isLastCard(deck: t.deckId) ? "It's the last card, so the deck is deleted too." : "The card and its progress are removed."
        }
        if model.isLastCard(deck: t.deckId) {
            return "It's the last card. The deck stays here and in Chrome, empty, until you delete the set in Chrome."
        }
        return "The card is removed here now, and from the deck in Chrome on its next sync."
    }
}

extension View {
    func deleteCardDialog(_ target: Binding<CardEditTarget?>, deleted: @escaping (CardEditTarget) -> Void = { _ in }) -> some View {
        modifier(DeleteCardDialog(target: target, deleted: deleted))
    }
}

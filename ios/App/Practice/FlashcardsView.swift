import SwiftUI
import AVFoundation
import CueDeckCore

/// Flashcards: flip through the cards. Tap (or Flip) turns a card over; swipe or the arrows move.
/// With Sort on, each card goes to Know or Still learning, and the next pass is the still-learning
/// pile. Star, shuffle and read aloud.
struct FlashcardsView: View {
    @Environment(PracticeStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let deck: Deck
    let items: [PracticeItem]
    let settings: PracticeSettings

    @AppStorage("practice.flash.sort") private var sorting = false
    @AppStorage("practice.flash.shuffle") private var shuffled = false

    @State private var flash: FlashSession
    /// Each item as asked (Answer with), fixed for the session.
    @State private var shown: [String: PracticeItem] = [:]
    @State private var back = false
    @State private var drag: CGFloat = 0
    @State private var speaker = AVSpeechSynthesizer()
    @State private var feedback = 0

    init(deck: Deck, items: [PracticeItem], settings: PracticeSettings) {
        self.deck = deck; self.items = items; self.settings = settings
        _flash = State(initialValue: FlashSession(items: items))
    }

    private var current: PracticeItem? {
        guard flash.pos < flash.order.count else { return nil }
        let id = flash.order[flash.pos]
        return shown[id] ?? items.first { $0.id == id }
    }

    var body: some View {
        VStack(spacing: 0) {
            PracticeHeader(fraction: flash.order.isEmpty ? 1 : Double(flash.pos) / Double(flash.order.count),
                           text: headerText, label: "Cards gone through")
            if let item = current {
                card(item)
                controls(item)
            } else {
                finished
            }
        }
        .sensoryFeedback(.impact(weight: .light), trigger: feedback)
        .onAppear(perform: setUp)
        .onDisappear { speaker.stopSpeaking(at: .immediate) }
    }

    private var headerText: String {
        let place = "\(min(flash.pos + 1, flash.order.count)) of \(flash.order.count)"
        guard sorting else { return place }
        return place + " · Know \(flash.know.count) · Still learning \(flash.learning.count)" + (flash.pass > 1 ? " · Pass \(flash.pass)" : "")
    }

    // MARK: The card

    private func card(_ item: PracticeItem) -> some View {
        PracticeCard(item: item, deck: deck, back: back)
            .id(item.id + (back ? "/b" : "/f"))
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(alignment: .topTrailing) {
                if store.isStarred(deck.id, item.id) {
                    Image(systemName: "star.fill").foregroundStyle(.yellow).padding(12).accessibilityHidden(true)
                }
            }
            .overlay { swipeHint }
            .padding(.horizontal, 16).padding(.vertical, 8)
            .offset(x: drag)
            .rotationEffect(.degrees(reduceMotion ? 0 : Double(drag) / 40))
            .simultaneousGesture(TapGesture().onEnded { flip() })
            .simultaneousGesture(
                DragGesture(minimumDistance: 24)
                    .onChanged { v in if abs(v.translation.width) > abs(v.translation.height) { drag = v.translation.width } }
                    .onEnded { v in
                        let dx = v.translation.width
                        withAnimation(.spring(duration: 0.25)) { drag = 0 }
                        guard abs(dx) > 90, abs(dx) > abs(v.translation.height) else { return }
                        if sorting { sort(know: dx > 0) } else if dx < 0 { move(1) } else { move(-1) }
                    }
            )
            .frame(maxHeight: .infinity)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(back ? "Card back" : "Card front")
            .accessibilityAction(named: "Flip") { flip() }
    }

    /// While swiping with Sort on: which pile the card is going to.
    @ViewBuilder private var swipeHint: some View {
        if sorting && abs(drag) > 30 {
            let know = drag > 0
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(know ? Color.green : Color.orange, lineWidth: 3)
                .overlay(alignment: know ? .topLeading : .topTrailing) {
                    Text(know ? "Know" : "Still learning").font(.headline).foregroundStyle(know ? .green : .orange)
                        .padding(14)
                }
                .opacity(min(1, Double(abs(drag)) / 90))
                .allowsHitTesting(false)
        }
    }

    // MARK: Buttons

    private func controls(_ item: PracticeItem) -> some View {
        AnswerPanel {
            HStack(spacing: 0) {
                tool(store.isStarred(deck.id, item.id) ? "Unstar" : "Star",
                     store.isStarred(deck.id, item.id) ? "star.fill" : "star") {
                    store.toggleStar(deck.id, item.id)
                    feedback += 1
                }
                tool("Read aloud", speaker.isSpeaking ? "speaker.wave.2.fill" : "speaker.wave.2") { speak(item) }
                tool(shuffled ? "Shuffle on" : "Shuffle off", "shuffle", on: shuffled) { toggleShuffle() }
                tool(sorting ? "Sort on" : "Sort off", "tray.2", on: sorting) {
                    sorting.toggle()
                    restartSession()
                }
            }
            if sorting {
                HStack(spacing: 10) {
                    Button { sort(know: false) } label: {
                        Label("Still learning", systemImage: "arrow.uturn.left").font(.headline).frame(maxWidth: .infinity, minHeight: 50)
                    }
                    .buttonStyle(.bordered).tint(.orange)
                    .keyboardShortcut(.leftArrow, modifiers: [])
                    Button { sort(know: true) } label: {
                        Label("Know", systemImage: "checkmark").font(.headline).frame(maxWidth: .infinity, minHeight: 50)
                    }
                    .buttonStyle(.bordered).tint(.green)
                    .keyboardShortcut(.rightArrow, modifiers: [])
                }
                Button { flip() } label: { Text("Flip").frame(maxWidth: .infinity, minHeight: 36) }
                    .buttonStyle(.borderless)
                    .keyboardShortcut(.space, modifiers: [])
            } else {
                HStack(spacing: 10) {
                    Button { move(-1) } label: { Image(systemName: "chevron.left").font(.headline).frame(minWidth: 44, minHeight: 50) }
                        .buttonStyle(.bordered)
                        .disabled(flash.pos == 0)
                        .keyboardShortcut(.leftArrow, modifiers: [])
                        .accessibilityLabel("Previous card")
                    Button { flip() } label: { Text("Flip").font(.headline).frame(maxWidth: .infinity, minHeight: 50) }
                        .buttonStyle(.borderedProminent)
                        .keyboardShortcut(.space, modifiers: [])
                    Button { move(1) } label: { Image(systemName: "chevron.right").font(.headline).frame(minWidth: 44, minHeight: 50) }
                        .buttonStyle(.bordered)
                        .keyboardShortcut(.rightArrow, modifiers: [])
                        .accessibilityLabel("Next card")
                }
            }
        }
    }

    private func tool(_ label: String, _ symbol: String, on: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 3) {
                Image(systemName: symbol).font(.body.weight(.medium))
                Text(label).font(.caption2)
            }
            .foregroundStyle(on ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
            .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    // MARK: End of a pass

    @ViewBuilder private var finished: some View {
        if sorting {
            let learning = flash.learning.count
            PracticeDone(symbol: learning == 0 ? "checkmark.seal.fill" : "tray.2.fill", color: learning == 0 ? .green : .orange,
                         title: learning == 0 ? "You know them all" : "Pass \(flash.pass) done",
                         lines: ["Know \(flash.know.count) · Still learning \(learning)"]) {
                if learning > 0 {
                    Button { if flash.nextPass(Practice.systemRandom, shuffled: shuffled) { back = false } } label: {
                        Text("Keep going with \(learning)").font(.headline).frame(maxWidth: .infinity, minHeight: 50)
                    }
                    .buttonStyle(.borderedProminent)
                }
                Button { restartSession() } label: { Text("Start over").frame(maxWidth: .infinity, minHeight: 44) }
                    .buttonStyle(.bordered)
            }
        } else {
            PracticeDone(symbol: "checkmark.circle", title: "End of the deck",
                         lines: ["You went through all \(flash.order.count) \(flash.order.count == 1 ? "card" : "cards")."]) {
                Button { restartSession() } label: { Text("Start over").font(.headline).frame(maxWidth: .infinity, minHeight: 50) }
                    .buttonStyle(.borderedProminent)
                Button { flash.pos = max(0, flash.order.count - 1); back = false } label: {
                    Text("Back to the last card").frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
            }
        }
    }

    // MARK: Actions

    private func setUp() {
        guard shown.isEmpty else { return }
        restartSession()
    }

    private func restartSession() {
        var s: [String: PracticeItem] = [:]
        for it in items { s[it.id] = Practice.oriented(it, settings.direction) }
        shown = s
        flash = FlashSession(items: items, shuffled: shuffled)
        back = false
    }

    private func flip() {
        withAnimation(.easeOut(duration: 0.15)) { back.toggle() }
        feedback += 1
    }

    private func move(_ step: Int) {
        let to = flash.pos + step
        guard to >= 0, to <= flash.order.count else { return }
        speaker.stopSpeaking(at: .immediate)
        withAnimation(.easeOut(duration: 0.15)) {
            flash.pos = to
            back = false
        }
    }

    private func sort(know: Bool) {
        guard let item = current else { return }
        speaker.stopSpeaking(at: .immediate)
        withAnimation(.easeOut(duration: 0.15)) {
            flash.sort(item.id, know: know)
            back = false
        }
        feedback += 1
    }

    /// Shuffles the cards still to come (or puts them back in deck order).
    private func toggleShuffle() {
        shuffled.toggle()
        let seen = Array(flash.order.prefix(flash.pos))
        let rest = Array(flash.order.dropFirst(flash.pos))
        let ordered = shuffled ? Practice.shuffle(rest) : items.map(\.id).filter(rest.contains)
        flash.reorder(seen + ordered)
        back = false
    }

    private func speak(_ item: PracticeItem) {
        if speaker.isSpeaking { speaker.stopSpeaking(at: .immediate); return }
        let text = back ? item.answer : item.prompt.replacingOccurrences(of: QuizItems.blank, with: "blank")
        let u = AVSpeechUtterance(string: text)
        u.voice = AVSpeechSynthesisVoice(language: AVSpeechSynthesisVoice.currentLanguageCode())
        speaker.speak(u)
    }
}

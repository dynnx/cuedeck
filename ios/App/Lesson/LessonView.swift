import SwiftUI
import WebKit
import CueDeckCore

// "Teach me": the lesson player. The stage is a card-style page (MathML, the card's diagram SVG)
// that animates each scene in and reveals worked steps one at a time; the voice reads the
// narration with live captions underneath. Never changes when a card is due.

/// A card to teach.
struct LessonTarget: Identifiable {
    let card: Card
    let deckId: String
    var id: String { deckId + "/" + card.id }
}

/// Other cards' answers in the deck, nearest first: wrong choices for the offline lesson's check.
enum LessonPool {
    static func answers(for card: Card, in deck: Deck?) -> [String] {
        guard let deck else { return [] }
        let at = deck.cards.firstIndex { $0.id == card.id } ?? 0
        var out: [String] = []
        for (i, c) in deck.cards.enumerated().sorted(by: { abs($0.offset - at) < abs($1.offset - at) })
        where i != at && c.id != card.id && c.type != .cloze {
            let a = Lessons.plainOf(c.back)
            if !a.isEmpty && a.count <= 80 && !out.contains(a) { out.append(a) }
            if out.count >= 12 { break }
        }
        return out
    }
}

/// One card's lesson, full screen, with a close button.
struct LessonSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let target: LessonTarget

    var body: some View {
        NavigationStack {
            LessonScreen(card: target.card, deck: model.deck(target.deckId))
                .navigationTitle("Lesson")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button { dismiss() } label: { Image(systemName: "xmark") }.accessibilityLabel("Close")
                    }
                }
        }
    }
}

/// Gets the card's lesson (cache, Apple Intelligence or the card alone), then plays it.
struct LessonScreen: View {
    let card: Card
    let deck: Deck?
    /// Shown at the end beside Replay (the deck's lessons: Next card).
    var next: (() -> Void)? = nil
    var nextTitle = "Next card"

    @State private var made: LessonMaker.Made?
    @State private var player: LessonPlayer?
    @State private var fresh = 0
    @State private var waitedLong = false

    var body: some View {
        Group {
            if let player, let made {
                LessonPlayerView(player: player, card: card, note: made.note, next: next, nextTitle: nextTitle,
                                 remake: LessonMaker.modelReady && !made.lesson.offline ? { remake() } : nil, deck: deck)
                    .id(ObjectIdentifier(player))
            } else {
                writing
            }
        }
        .onAppear { LessonStage.warmUp(); NaturalVoice.shared.warm() }
        .task(id: "\(card.id)#\(fresh)") { await load() }
    }

    private var writing: some View {
        VStack(spacing: 16) {
            Spacer()
            ProgressView().controlSize(.large)
            Text("Writing your lesson…").font(.headline)
            Text("Apple Intelligence is writing a short lesson about this card, on this iPhone.")
                .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
            if waitedLong {
                Button("Play a Simple Lesson Now") { useOffline() }
                    .buttonStyle(.bordered)
            }
            Spacer()
        }
        .padding(24)
        .task {
            try? await Task.sleep(for: .seconds(6))
            waitedLong = true
        }
    }

    private func load() async {
        let pool = LessonPool.answers(for: card, in: deck)
        let m = await LessonMaker.lesson(for: card, deck: deck?.displayName ?? "", pool: pool, fresh: fresh > 0)
        guard !Task.isCancelled, made == nil else { return }
        show(m)
    }

    private func show(_ m: LessonMaker.Made) {
        made = m
        player = LessonPlayer(lesson: m.lesson)
    }

    private func useOffline() {
        show(LessonMaker.Made(lesson: Lessons.offline(card, pool: LessonPool.answers(for: card, in: deck), deck: deck?.displayName ?? ""),
                              note: "A simple lesson made from the card."))
    }

    private func remake() {
        player?.close()
        player = nil
        made = nil
        waitedLong = false
        fresh += 1
    }
}

/// The player: stage, check choices, captions, controls, and what to do at the end.
struct LessonPlayerView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var player: LessonPlayer
    let card: Card
    var note: String? = nil
    var next: (() -> Void)? = nil
    var nextTitle = "Next card"
    var remake: (() -> Void)? = nil
    /// Playing a "Try one like it" problem: no problem or tutor of its own.
    var isProblem = false
    /// The card's deck: the tutor can answer about its other cards too.
    var deck: Deck? = nil

    @State private var tutoring = false
    @State private var resumeAfterAsk = false
    @State private var problem: LessonPlayer?
    @State private var writingProblem = false
    @State private var problemFailed = false
    @State private var askedProblems: [String] = []
    /// The stage's first page has loaded (the first web view in a launch takes about a second):
    /// the narration waits for it, so the voice never runs ahead of a blank stage.
    @State private var stageReady = false

    var body: some View {
        VStack(spacing: 0) {
            if let note { noteBar(note) }
            if player.voiceOn && player.speaker.english, let v = voiceNote { noteBar(v) }
            ProgressView(value: player.progress)
                .tint(.accentColor)
                .padding(.horizontal, 16).padding(.top, 6)
                .accessibilityLabel("Lesson progress")
                .accessibilityValue("Scene \(player.sceneIndex + 1) of \(player.lesson.scenes.count)")
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.3), value: player.progress)
            LessonStage(html: stageHTML, sceneKey: "\(player.sceneIndex)|\(typeSize)|\(reduceMotion)",
                        step: player.step, reduceMotion: reduceMotion, onLoad: { begin() })
                .frame(maxHeight: .infinity)
                .opacity(stageReady ? 1 : 0)
                .overlay { if !stageReady { ProgressView().controlSize(.large).accessibilityLabel("Loading the lesson") } }
            if player.scene.kind == .check && !player.finished { checkPanel }
            if player.finished {
                endPanel
                    .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
            } else {
                captions
                controls
            }
        }
        .animation(reduceMotion ? .easeInOut(duration: 0.15) : .spring(duration: 0.35), value: player.finished)
        .background(Color(.systemBackground))
        .toolbar {
            if !isProblem && LessonMaker.modelReady {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { ask() } label: { Image(systemName: "bubble.left.and.text.bubble.right") }
                        .accessibilityLabel("Ask a question")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                if let remake {
                    Menu {
                        Button { remake() } label: { Label("Make a New Lesson", systemImage: "arrow.clockwise") }
                    } label: { Image(systemName: "ellipsis.circle") }
                    .accessibilityLabel("Lesson options")
                }
            }
        }
        .task {
            // Never wait more than 2 s for the stage.
            try? await Task.sleep(for: .seconds(2))
            begin()
        }
        .onDisappear { player.close() }
        .sheet(isPresented: $tutoring, onDismiss: { if resumeAfterAsk { resumeAfterAsk = false; player.play() } }) {
            TutorView(lesson: player.lesson, card: card, deck: deck, voiceOn: player.voiceOn)
        }
        .fullScreenCover(item: $problem) { p in ProblemSheet(player: p, card: card) }
        .alert("Couldn't write a problem", isPresented: $problemFailed) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("Apple Intelligence couldn't write a problem like this one right now. Try again in a moment.")
        }
    }

    /// Show the stage and start playing, once.
    /// Opens the tutor, pausing the lesson until it closes.
    private func ask() {
        resumeAfterAsk = player.playing && !player.finished
        if player.playing { player.pause() }
        tutoring = true
    }

    private func begin() {
        guard !stageReady else { return }
        stageReady = true
        player.start()
    }

    private var stageHTML: String {
        let sc = player.scene
        let diagram = !sc.diagram.isEmpty ? sc.diagram : sc.visual.map { VisualRenderer.shared.svg($0) } ?? ""
        return LessonPage.html(sc, step: player.step, diagram: diagram, accent: model.design.accent,
                               textScale: typeSize.cardTextScale, reduceMotion: reduceMotion, math: CardMath.transform)
    }

    /// The natural voice downloading, or unable to start.
    private var voiceNote: String? {
        let nv = NaturalVoice.shared
        guard nv.usesNatural else { return nil }
        switch nv.state {
        case .downloading(let f):
            return "Getting the natural voice: \(Int(f * 100))% (one time, about \(NaturalVoice.approxMB) MB). The iPhone's voice reads until it's ready."
        case .failed(let why): return why
        default: return nil
        }
    }

    private func noteBar(_ text: String) -> some View {
        Label(text, systemImage: "info.circle")
            .font(.footnote).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16).padding(.vertical, 8)
            .background(Color(.secondarySystemBackground))
    }

    // MARK: The check

    private var checkPanel: some View {
        let sc = player.scene
        let picked = player.picked[player.sceneIndex]
        let correct = sc.choices.firstIndex(of: sc.answer) ?? 0
        return VStack(alignment: .leading, spacing: 10) {
            if let picked {
                let right = picked == correct
                Label(right ? "Right!" : "Not quite", systemImage: right ? "checkmark.circle.fill" : "xmark.circle.fill")
                    .font(.headline).foregroundStyle(right ? .green : .red)
            } else {
                Text("Tap your answer").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
            }
            ChoiceButtons(options: sc.choices.map(Lessons.inlineMath), correct: correct, picked: picked) { player.pick($0) }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        .transition(.opacity)
    }

    // MARK: Captions and controls

    private var captions: some View {
        let text = player.caption
        return Text(captionText(text, range: player.voiceOn ? player.speaker.range : nil))
            .font(.title3.weight(.medium))
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 64, alignment: .topLeading)
            .fixedSize(horizontal: false, vertical: true)
            .lineLimit(typeSize.isAccessibilitySize ? 8 : 5)
            .padding(.horizontal, 18).padding(.vertical, 12)
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(alignment: .bottomTrailing) {
                if player.voiceOn && player.speaker.making {
                    ProgressView().controlSize(.small).padding(10).accessibilityLabel("Making the voice")
                }
            }
            .padding(.horizontal, 12)
            .accessibilityLabel(text.isEmpty ? "No caption" : text)
            .accessibilityAddTraits(.updatesFrequently)
            .animation(nil, value: text)
    }

    /// The caption with the word being read stressed.
    private func captionText(_ text: String, range: NSRange?) -> AttributedString {
        var a = AttributedString(text)
        a.foregroundColor = .secondary
        guard let range, let r = Range(range, in: text) else {
            a.foregroundColor = .primary
            return a
        }
        // Read so far: full colour; the word now: the accent.
        if let done = Range(NSRange(location: 0, length: range.location + range.length), in: text),
           let ad = Range(done, in: a) { a[ad].foregroundColor = .primary }
        if let ar = Range(r, in: a) { a[ar].foregroundColor = .accentColor }
        return a
    }

    private var controls: some View {
        HStack(spacing: 0) {
            Button { player.voiceOn.toggle() } label: {
                Image(systemName: player.voiceOn ? "speaker.wave.2.fill" : "speaker.slash.fill")
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel(player.voiceOn ? "Voice on" : "Voice off")
            .accessibilityHint("Turns the narration voice on or off")
            Spacer()
            Button { player.previousScene() } label: {
                Image(systemName: "backward.end.fill").font(.title2).frame(width: 52, height: 52)
            }
            .accessibilityLabel("Previous scene")
            Button { player.toggle() } label: {
                Image(systemName: player.playing ? "pause.circle.fill" : "play.circle.fill")
                    .font(.system(size: 54)).symbolRenderingMode(.hierarchical)
                    .contentTransition(.symbolEffect(.replace))
                    .frame(width: 72, height: 64)
            }
            .keyboardShortcut(.space, modifiers: [])
            .accessibilityLabel(player.playing ? "Pause" : player.heldForTry ? "Show the steps" : "Play")
            Button { player.nextScene() } label: {
                Image(systemName: "forward.end.fill").font(.title2).frame(width: 52, height: 52)
            }
            .accessibilityLabel("Next scene")
            Spacer()
            Menu {
                Picker("Speed", selection: $player.speed) {
                    ForEach(LessonPlayer.speeds, id: \.self) { s in Text(speedLabel(s)).tag(s) }
                }
                if player.speaker.english {
                    Picker("Voice", selection: Binding(get: { NaturalVoice.shared.voice },
                                                       set: { NaturalVoice.shared.voice = $0; player.voiceChanged() })) {
                        ForEach(NaturalVoice.voices, id: \.id) { v in Text(v.name).tag(v.id) }
                        Text("iPhone voice").tag(NaturalVoice.iphone)
                    }
                    .pickerStyle(.menu)
                }
            } label: {
                Text(speedLabel(player.speed)).font(.subheadline.weight(.semibold)).monospacedDigit()
                    .frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityLabel("Speed and voice")
            .accessibilityValue(speedLabel(player.speed))
        }
        .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 8)
    }

    private func speedLabel(_ s: Double) -> String {
        s.formatted(.number.precision(.fractionLength(0...2))) + "×"
    }

    // MARK: The end

    private var endPanel: some View {
        VStack(spacing: 10) {
            Label(isProblem ? "That's how it's done" : "Lesson done", systemImage: "checkmark.circle.fill")
                .font(.headline).foregroundStyle(.green)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let next {
                Button { next() } label: { Text(nextTitle).font(.headline).frame(maxWidth: .infinity, minHeight: 48) }
                    .buttonStyle(.borderedProminent)
            }
            HStack(spacing: 10) {
                Button { player.replay() } label: {
                    Label("Replay", systemImage: "arrow.counterclockwise").frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
                if !isProblem && LessonMaker.modelReady {
                    Button { tryOne() } label: {
                        Group {
                            if writingProblem { ProgressView() } else { Label("Try One Like It", systemImage: "pencil.and.list.clipboard") }
                        }
                        .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.bordered)
                    .disabled(writingProblem)
                    .accessibilityLabel(writingProblem ? "Writing a problem" : "Try one like it")
                }
            }
            if !isProblem && LessonMaker.modelReady {
                Button { ask() } label: {
                    Label("Ask a Question", systemImage: "bubble.left.and.text.bubble.right").frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
            }
        }
        .padding(16)
        .background(.bar)
    }

    private func tryOne() {
        writingProblem = true
        Task {
            let p = await LessonMaker.problem(player.lesson, card: card, avoid: askedProblems)
            writingProblem = false
            guard let p else { problemFailed = true; return }
            askedProblems.append(p.question)
            problem = LessonPlayer(lesson: Lessons.lesson(from: p), stopAfterFirst: true)
        }
    }
}

extension LessonPlayer: Identifiable {
    nonisolated var id: ObjectIdentifier { ObjectIdentifier(self) }
}

/// "Try one like it": the problem, then (on play) its worked steps.
struct ProblemSheet: View {
    @Environment(\.dismiss) private var dismiss
    let player: LessonPlayer
    let card: Card

    var body: some View {
        NavigationStack {
            LessonPlayerView(player: player, card: card,
                             note: player.heldForTry ? "Work it out yourself, then press play to see the steps." : nil,
                             isProblem: true)
                .navigationTitle("Try One Like It")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button { dismiss() } label: { Image(systemName: "xmark") }.accessibilityLabel("Close")
                    }
                }
        }
    }
}

// MARK: - The stage

/// The scene's page. A new scene loads a new page (it animates in); a new step only moves the
/// highlight, with a one-line script from the app (the page itself runs no script).
struct LessonStage: UIViewRepresentable {
    let html: String
    let sceneKey: String
    let step: Int
    let reduceMotion: Bool
    /// Called after each page load (the first one shows the stage).
    var onLoad: (() -> Void)? = nil

    /// Starts the web content process before a lesson needs it (call when a lesson is opened).
    @MainActor static func warmUp() {
        guard warm == nil else { return }
        let w = WKWebView(frame: .zero)
        w.loadHTMLString("<html></html>", baseURL: nil)
        warm = w
    }
    @MainActor private static var warm: WKWebView?

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.dataDetectorTypes = []
        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.navigationDelegate = context.coordinator
        web.allowsLinkPreview = false
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        let c = context.coordinator
        c.reduceMotion = reduceMotion
        c.onLoad = onLoad
        if c.sceneKey != sceneKey {
            c.sceneKey = sceneKey
            c.step = step
            c.loadedStep = step
            c.loaded = false
            c.html = html
            web.loadHTMLString(html, baseURL: nil)
        } else if c.step != step {
            c.step = step
            c.html = html
            if c.loaded { c.apply(web) }
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var sceneKey = ""
        var step = 0
        var loadedStep = 0
        var loaded = false
        var html = ""
        var reduceMotion = false
        var onLoad: (() -> Void)?

        func apply(_ web: WKWebView) {
            let want = step
            web.evaluateJavaScript(LessonPage.stepScript(want, reduceMotion: reduceMotion)) { [weak self] _, error in
                guard let self else { return }
                if error != nil {
                    // No script at all here: the page with the step in it.
                    self.loaded = false
                    self.loadedStep = want
                    web.loadHTMLString(self.html, baseURL: nil)
                } else {
                    self.loadedStep = want
                    if UIAccessibility.isVoiceOverRunning { UIAccessibility.post(notification: .layoutChanged, argument: web) }
                }
            }
        }

        func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
            loaded = true
            if step != loadedStep { apply(web) }
            onLoad?()
            if UIAccessibility.isVoiceOverRunning { UIAccessibility.post(notification: .screenChanged, argument: web) }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            action.request.url?.absoluteString.lowercased().hasPrefix("about:blank") == true ? .allow : .cancel
        }
    }
}

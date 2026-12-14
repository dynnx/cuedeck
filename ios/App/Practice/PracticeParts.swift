import SwiftUI
import CueDeckCore

/// One side of an item's card, drawn like the study screen draws it (math, pictures, diagram).
struct PracticeCard: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    let item: PracticeItem
    let deck: Deck
    var back = false

    var body: some View {
        CardWebView(html: CardPage.html(item.displayCard, side: back ? .back : .front, deck: deck, design: model.design,
                                        math: CardMath.transform, textScale: typeSize.cardTextScale, marginInstalled: model.marginInstalled))
    }
}

/// Multiple-choice options. Before an answer: buttons. After: the right one green, a wrong pick red.
struct ChoiceButtons: View {
    let options: [String]
    let correct: Int
    let picked: Int?
    let pick: (Int) -> Void

    var body: some View {
        VStack(spacing: 8) {
            ForEach(Array(options.enumerated()), id: \.offset) { i, text in
                Button { if picked == nil { pick(i) } } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text("\(i + 1)").font(.subheadline.weight(.semibold)).foregroundStyle(.secondary).monospacedDigit()
                            .accessibilityHidden(true)
                        Text(text).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                        if let mark = mark(i) { Image(systemName: mark.symbol).foregroundStyle(mark.color).accessibilityHidden(true) }
                    }
                    .padding(.vertical, 10).padding(.horizontal, 12)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(background(i), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(border(i), lineWidth: 1.5))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .keyboardShortcut(KeyEquivalent(Character("\(i + 1)")), modifiers: [])
                .accessibilityLabel(text)
                .accessibilityValue(accessibilityValue(i))
            }
        }
    }

    private func mark(_ i: Int) -> (symbol: String, color: Color)? {
        guard let picked else { return nil }
        if i == correct { return ("checkmark.circle.fill", .green) }
        if i == picked { return ("xmark.circle.fill", .red) }
        return nil
    }

    private func background(_ i: Int) -> Color {
        guard let picked else { return Color(.secondarySystemBackground) }
        if i == correct { return .green.opacity(0.15) }
        if i == picked { return .red.opacity(0.15) }
        return Color(.secondarySystemBackground)
    }

    private func border(_ i: Int) -> Color {
        guard let picked else { return .clear }
        if i == correct { return .green }
        if i == picked { return .red }
        return .clear
    }

    private func accessibilityValue(_ i: Int) -> String {
        guard let picked else { return "" }
        if i == correct { return i == picked ? "Your answer, correct" : "Correct answer" }
        return i == picked ? "Your answer, wrong" : ""
    }
}

/// True / False buttons, marked after an answer.
struct TrueFalseButtons: View {
    let truth: Bool
    let picked: Bool?
    let pick: (Bool) -> Void

    var body: some View {
        HStack(spacing: 10) {
            button(true)
            button(false)
        }
    }

    private func button(_ value: Bool) -> some View {
        let title = value ? "True" : "False"
        let isRight = picked != nil && value == truth
        let isWrongPick = picked == value && value != truth
        return Button { if picked == nil { pick(value) } } label: {
            Label(title, systemImage: isRight ? "checkmark.circle.fill" : isWrongPick ? "xmark.circle.fill" : (value ? "checkmark" : "xmark"))
                .font(.headline)
                .frame(maxWidth: .infinity, minHeight: 50)
        }
        .buttonStyle(.bordered)
        .tint(isRight ? .green : isWrongPick ? .red : .accentColor)
        .keyboardShortcut(KeyEquivalent(value ? "t" : "f"), modifiers: [])
        .accessibilityValue(isRight ? "Correct answer" : isWrongPick ? "Your answer, wrong" : "")
    }
}

/// A typed answer: the field, Answer and Don't know.
struct TypedAnswerField: View {
    @Binding var text: String
    var prompt = "Type the answer"
    let submit: () -> Void
    let dontKnow: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 10) {
            TextField(prompt, text: $text, axis: .vertical)
                .lineLimit(1...4)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .focused($focused)
                .onSubmit { if !text.trimmingCharacters(in: .whitespaces).isEmpty { submit() } }
                .padding(12)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            HStack(spacing: 10) {
                Button("Don't know") { dontKnow() }
                    .buttonStyle(.bordered)
                    .frame(minHeight: 44)
                Button { submit() } label: { Text("Answer").font(.headline).frame(maxWidth: .infinity, minHeight: 44) }
                    .buttonStyle(.borderedProminent)
                    .disabled(text.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
        .onAppear { focused = true }
    }
}

/// How a typed answer went, and what can be done about it: "I was right" after a wrong answer
/// (as Quizlet has; an almost answer already counts), or the person's own verdict on a long answer the app can't grade.
struct TypedFeedback: View {
    let grade: PracticeGrade?
    let typed: String
    let answer: String
    /// Counted as right (graded so, or overridden).
    let right: Bool
    var override: (() -> Void)?
    var verdict: ((Bool) -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            switch grade?.result {
            case .check?:
                Text("Compare your answer").font(.headline)
                labeled("Your answer", typed)
                labeled("Answer", answer)
                if let verdict {
                    HStack(spacing: 10) {
                        Button { verdict(false) } label: { Text("I was wrong").frame(maxWidth: .infinity, minHeight: 44) }
                            .buttonStyle(.bordered).tint(.red)
                        Button { verdict(true) } label: { Text("I was right").frame(maxWidth: .infinity, minHeight: 44) }
                            .buttonStyle(.bordered).tint(.green)
                    }
                }
            default:
                Label(title, systemImage: right ? "checkmark.circle.fill" : "xmark.circle.fill")
                    .font(.headline).foregroundStyle(right ? .green : .red)
                if grade?.result == .almost {
                    labeled("Your answer", typed)
                    labeled("Spelling", grade?.matched ?? answer)
                } else if !right || grade == nil {
                    if !typed.isEmpty { labeled("Your answer", typed) }
                    labeled("Answer", answer)
                }
                if let override, !right, !typed.isEmpty {
                    Button { override() } label: { Label("I was right", systemImage: "hand.thumbsup") }
                        .buttonStyle(.bordered)
                        .accessibilityHint("Counts this answer as right")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }

    private var title: String {
        if right {
            switch grade?.result {
            case .almost?: return "Almost! Counted as right"
            case .correct?: return "Correct"
            default: return "Counted as right"
            }
        }
        return typed.isEmpty ? "The answer" : "Not quite"
    }

    private func labeled(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            Text(value).textSelection(.enabled)
        }
        .accessibilityElement(children: .combine)
    }
}

/// "Teach me this" after a wrong answer: a short narrated lesson about the card (LessonSheet).
struct TeachThisButton: View {
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Label("Teach Me This", systemImage: "play.rectangle").font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity, minHeight: 40)
        }
        .buttonStyle(.bordered)
        .accessibilityLabel("Teach me this")
        .accessibilityHint("Plays a short narrated lesson about this card")
    }
}

/// The bar at the bottom of a question: the answer area, then Continue once answered.
struct ContinueButton: View {
    let action: () -> Void
    var body: some View {
        Button(action: action) { Text("Continue").font(.headline).frame(maxWidth: .infinity, minHeight: 50) }
            .buttonStyle(.borderedProminent)
            .keyboardShortcut(.return, modifiers: [])
    }
}

/// A short status line under the progress bar: "Round 2 · 3 of 7".
struct PracticeHeader: View {
    let fraction: Double
    let text: String
    var label = "Progress"

    var body: some View {
        VStack(spacing: 6) {
            ProgressView(value: fraction).tint(.green)
                .accessibilityLabel(label)
                .accessibilityValue("\(Int((fraction * 100).rounded())) percent")
            Text(text).font(.footnote).foregroundStyle(.secondary).monospacedDigit()
        }
        .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 4)
    }
}

/// The answer area at the bottom of the screen, scrolling when large text makes it tall.
struct AnswerPanel<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) {
            Divider()
            if typeSize.isAccessibilitySize {
                ScrollView { inner }.frame(maxHeight: 420)
            } else {
                inner
            }
        }
        .background(.bar)
    }

    private var inner: some View {
        VStack(spacing: 12) { content }
            .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 10)
    }
}

/// A finished screen: big symbol, title, lines, buttons.
struct PracticeDone<Actions: View>: View {
    let symbol: String
    var color: Color = .green
    let title: String
    let lines: [String]
    @ViewBuilder let actions: Actions

    var body: some View {
        VStack(spacing: 14) {
            Spacer()
            Image(systemName: symbol).font(.system(size: 52, weight: .light)).foregroundStyle(color).accessibilityHidden(true)
            Text(title).font(.title2.weight(.bold)).multilineTextAlignment(.center)
            ForEach(lines, id: \.self) { Text($0) }
                .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
            Spacer()
            VStack(spacing: 10) { actions }
        }
        .padding(.horizontal, 24).padding(.bottom, 16)
    }
}

extension LearnQuestion {
    var spoken: String {
        switch self {
        case .mc: "Multiple choice"
        case .tf: "True or false"
        case .written: "Written"
        case .recall: "Recall"
        }
    }
}

func masteryLabel(_ m: Int) -> String { m >= Practice.mastered ? "Mastered" : m == 1 ? "Familiar" : "Not yet" }

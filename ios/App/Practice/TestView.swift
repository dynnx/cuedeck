import SwiftUI
import CueDeckCore

/// Test: a practice test (true/false, multiple choice, written, matching). Submit grades it all and
/// shows each question with your answer and the right one; New test makes another.
struct TestView: View {
    let deck: Deck
    let items: [PracticeItem]
    let settings: PracticeSettings

    @State private var test: PracticeTest?
    @State private var responses: [TestResponse?] = []
    @State private var texts: [Int: String] = [:]
    @State private var graded: TestGrade?
    /// Written questions marked "I was right" in the review.
    @State private var overrides: Set<Int> = []
    @State private var confirmSubmit = false
    @State private var submitted = 0
    @State private var teaching: LessonTarget?
    @FocusState private var focus: Int?

    var body: some View {
        Group {
            if let test {
                form(test)
            } else {
                ProgressView()
            }
        }
        .onAppear { if test == nil { newTest() } }
        .sensoryFeedback(.success, trigger: submitted)
        .fullScreenCover(item: $teaching) { t in LessonSheet(target: t) }
    }

    private func form(_ test: PracticeTest) -> some View {
        ScrollViewReader { proxy in
            List {
                if let g = graded {
                    Section { scoreCard(g, test) }.id("top")
                } else {
                    Section {
                        Text("\(test.questions.count) \(test.questions.count == 1 ? "question" : "questions") · \(test.itemCount) \(test.itemCount == 1 ? "card" : "cards")")
                            .font(.subheadline).foregroundStyle(.secondary)
                    }.id("top")
                }
                ForEach(Array(test.questions.enumerated()), id: \.offset) { i, q in
                    Section {
                        question(q, index: i)
                    } header: {
                        HStack {
                            Text("\(q.n) of \(test.questions.count) · \(PracticeView.title(q.kind))")
                            Spacer()
                            if let g = graded { resultBadge(g.results[i]) }
                        }
                    }
                }
                Section {
                    if graded == nil {
                        Button { submitTapped(test) } label: { Text("Submit").font(.headline).frame(maxWidth: .infinity, minHeight: 44) }
                            .buttonStyle(.borderedProminent)
                    } else {
                        Button { newTest(); proxy.scrollTo("top", anchor: .top) } label: {
                            Text("New test").font(.headline).frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.borderedProminent)
                    }
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            }
            .scrollDismissesKeyboard(.interactively)
            .confirmationDialog("Submit the test?", isPresented: $confirmSubmit, titleVisibility: .visible) {
                Button("Submit") { submit(test); proxy.scrollTo("top", anchor: .top) }
            } message: {
                Text("Some questions have no answer yet.")
            }
            .onChange(of: submitted) { proxy.scrollTo("top", anchor: .top) }
        }
    }

    // MARK: Questions

    @ViewBuilder private func question(_ q: TestQuestion, index i: Int) -> some View {
        let done = graded != nil
        switch q.kind {
        case .tf:
            VStack(alignment: .leading, spacing: 6) {
                Text(q.item.prompt).font(.body.weight(.semibold))
                Text(q.shown)
            }
            .accessibilityElement(children: .combine)
            let picked: Bool? = { if case .truth(let b)? = responses[i] { return b }; return nil }()
            HStack(spacing: 10) {
                ForEach([true, false], id: \.self) { b in
                    Button { if !done { responses[i] = .truth(b) } } label: {
                        HStack(spacing: 8) {
                            Image(systemName: symbol(selected: picked == b, right: done ? b == q.truth : nil))
                                .foregroundStyle(color(selected: picked == b, right: done ? b == q.truth : nil))
                            Text(b ? "True" : "False").foregroundStyle(.primary)
                        }
                        .font(.headline).frame(maxWidth: .infinity, minHeight: 40)
                    }
                    .buttonStyle(.bordered)
                    .tint(tint(selected: picked == b, right: done ? b == q.truth : nil))
                    .accessibilityAddTraits(picked == b ? .isSelected : [])
                    .accessibilityValue(done && b == q.truth ? "Correct answer" : "")
                }
            }
            .buttonStyle(.borderless)
        case .mc:
            Text(q.item.prompt).font(.body.weight(.semibold))
            let picked: Int? = { if case .choice(let c)? = responses[i] { return c }; return nil }()
            ForEach(Array(q.options.enumerated()), id: \.offset) { j, option in
                Button { if !done { responses[i] = .choice(j) } } label: {
                    HStack {
                        Image(systemName: symbol(selected: picked == j, right: done ? j == q.correct : nil))
                            .foregroundStyle(color(selected: picked == j, right: done ? j == q.correct : nil))
                            .accessibilityHidden(true)
                        Text(option).foregroundStyle(.primary)
                    }
                }
                .accessibilityAddTraits(picked == j ? .isSelected : [])
                .accessibilityValue(done && j == q.correct ? "Correct answer" : "")
            }
        case .written:
            Text(q.item.prompt).font(.body.weight(.semibold))
            if let g = graded {
                writtenReview(q, index: i, result: g.results[i])
            } else {
                TextField("Type the answer", text: textBinding(i), axis: .vertical)
                    .lineLimit(1...4)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($focus, equals: i)
                    .submitLabel(.next)
            }
        case .match:
            Text("Match each to its answer.").font(.subheadline).foregroundStyle(.secondary)
            let chosen: [String?] = { if case .match(let list)? = responses[i] { return list }; return Array(repeating: nil, count: q.items.count) }()
            ForEach(Array(q.items.enumerated()), id: \.offset) { j, it in
                VStack(alignment: .leading, spacing: 6) {
                    Text(it.prompt).font(.body.weight(.semibold))
                    if let g = graded {
                        let ok = g.results[i].each[j]
                        Label(chosen[j] ?? "No answer", systemImage: ok ? "checkmark.circle.fill" : "xmark.circle.fill")
                            .foregroundStyle(ok ? .green : .red)
                        if !ok { Text("Answer: \(it.answer)").font(.subheadline).foregroundStyle(.secondary) }
                    } else {
                        Menu {
                            ForEach(q.answers, id: \.self) { a in
                                Button(a) { setMatch(i, j, a, count: q.items.count) }
                            }
                            if chosen[j] != nil { Button("Clear", role: .destructive) { setMatch(i, j, nil, count: q.items.count) } }
                        } label: {
                            HStack {
                                Text(chosen[j] ?? "Choose an answer").foregroundStyle(chosen[j] == nil ? .secondary : .primary)
                                    .multilineTextAlignment(.leading)
                                Spacer()
                                Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .accessibilityLabel("Answer for \(it.prompt)")
                        .accessibilityValue(chosen[j] ?? "None chosen")
                    }
                }
            }
        }
        if done, q.kind == .tf || q.kind == .mc, graded?.results[i].right == 0 {
            Text("Answer: \(q.item.answer)").font(.subheadline).foregroundStyle(.secondary)
        }
        if done, q.kind != .match, let r = graded?.results[i], r.right < r.points {
            TeachThisButton { teaching = LessonTarget(card: q.item.studyCard.card, deckId: deck.id) }
                .buttonStyle(.borderless)
        }
    }

    @ViewBuilder private func writtenReview(_ q: TestQuestion, index i: Int, result: TestResult) -> some View {
        let typed = texts[i, default: ""].trimmingCharacters(in: .whitespacesAndNewlines)
        let mine: Bool? = { if case .text(_, let m)? = responses[i] { return m }; return nil }()
        if result.detail?.result == .check && mine == nil {
            TypedFeedback(grade: result.detail, typed: typed, answer: q.item.answer, right: false,
                          verdict: { ok in responses[i] = .text(typed, mine: ok); regrade() })
        } else {
            TypedFeedback(grade: result.detail, typed: typed, answer: q.item.answer, right: result.right == 1,
                          override: result.detail?.result == .wrong ? { overrides.insert(i); regrade() } : nil)
        }
    }

    private func scoreCard(_ g: TestGrade, _ test: PracticeTest) -> some View {
        VStack(spacing: 6) {
            Text("\(g.percent)%").font(.system(size: 48, weight: .bold, design: .rounded))
                .foregroundStyle(g.percent >= 80 ? .green : g.percent >= 50 ? .orange : .red)
            Text("\(g.score) of \(g.total) right").font(.headline)
            let toCheck = test.questions.indices.filter { g.results[$0].detail?.result == .check && !isJudged($0) }.count
            if toCheck > 0 {
                Text("\(toCheck) long \(toCheck == 1 ? "answer" : "answers") to check below.")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
        .accessibilityElement(children: .combine)
    }

    private func resultBadge(_ r: TestResult) -> some View {
        Text(r.points > 1 ? "\(r.right)/\(r.points)" : r.right == 1 ? "Right" : "Wrong")
            .font(.caption.weight(.semibold))
            .foregroundStyle(r.right == r.points ? .green : r.right > 0 ? .orange : .red)
    }

    // MARK: Helpers

    private func tint(selected: Bool, right: Bool?) -> Color {
        if let right { return right ? .green : (selected ? .red : .gray) }
        return .accentColor
    }

    private func symbol(selected: Bool, right: Bool?) -> String {
        if let right, right { return "checkmark.circle.fill" }
        if right != nil, selected { return "xmark.circle.fill" }
        return selected ? "largecircle.fill.circle" : "circle"
    }

    private func color(selected: Bool, right: Bool?) -> Color {
        if let right, right { return .green }
        if right != nil, selected { return .red }
        return selected ? .accentColor : .secondary
    }

    private func textBinding(_ i: Int) -> Binding<String> {
        Binding { texts[i, default: ""] } set: { t in
            texts[i] = t
            responses[i] = t.trimmingCharacters(in: .whitespaces).isEmpty ? nil : .text(t, mine: nil)
        }
    }

    private func setMatch(_ i: Int, _ j: Int, _ a: String?, count: Int) {
        var list: [String?] = { if case .match(let l)? = responses[i] { return l }; return Array(repeating: nil, count: count) }()
        list[j] = a
        responses[i] = list.allSatisfy { $0 == nil } ? nil : .match(list)
    }

    private func isJudged(_ i: Int) -> Bool {
        if case .text(_, let m)? = responses[i] { return m != nil }
        return false
    }

    private func isAnswered(_ q: TestQuestion, _ r: TestResponse?) -> Bool {
        guard let r else { return false }
        if case .match(let list) = r { return list.count == q.items.count && list.allSatisfy { $0 != nil } }
        return true
    }

    private func submitTapped(_ test: PracticeTest) {
        let unanswered = test.questions.indices.contains { !isAnswered(test.questions[$0], responses[$0]) }
        if unanswered { confirmSubmit = true } else { submit(test) }
    }

    private func submit(_ test: PracticeTest) {
        focus = nil
        graded = Practice.gradeTest(test, responses, overrides: overrides)
        submitted += 1
    }

    private func regrade() {
        guard let test else { return }
        graded = Practice.gradeTest(test, responses, overrides: overrides)
    }

    private func newTest() {
        let t = Practice.buildTest(items, count: settings.testCount, kinds: settings.testKinds, direction: settings.direction,
                                   seed: UInt64(Date().timeIntervalSince1970 * 1000))
        test = t
        responses = Array(repeating: nil, count: t.questions.count)
        texts = [:]
        overrides = []
        graded = nil
    }
}

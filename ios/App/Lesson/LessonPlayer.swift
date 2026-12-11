import Foundation
import AVFoundation
import NaturalLanguage
import Observation
import CueDeckCore

/// The voice reading a lesson. English lessons use the natural voice (NaturalVoice, Kokoro on this
/// iPhone) once it has downloaded; until then, and for other languages, the best system voice in
/// the lesson's language (premium, then enhanced). Also the word being read, for the captions.
@MainActor @Observable
final class LessonSpeaker: NSObject, AVSpeechSynthesizerDelegate, AVAudioPlayerDelegate {
    @ObservationIgnored private let synth = AVSpeechSynthesizer()
    @ObservationIgnored private var voice: AVSpeechSynthesisVoice?
    @ObservationIgnored private var current: AVSpeechUtterance?
    @ObservationIgnored private var done: (() -> Void)?
    /// The part of the text being read now (for the captions).
    private(set) var range: NSRange?
    private(set) var voiceName = ""
    /// Waiting for the natural voice to make this line.
    private(set) var making = false

    /// The lesson is in English, so the natural voice can read it.
    @ObservationIgnored private(set) var english = false
    @ObservationIgnored private var audio: AVAudioPlayer?
    @ObservationIgnored private var request = 0
    @ObservationIgnored private var naturalPaused = false
    @ObservationIgnored private var captionTask: Task<Void, Never>?
    @ObservationIgnored private var words: [(range: NSRange, end: Double)] = []

    override init() {
        super.init()
        synth.delegate = self
    }

    var isPaused: Bool { synth.isPaused || naturalPaused }

    /// Picks the voice for this language ("en", "es-MX"…).
    func choose(language: String) {
        let infos = AVSpeechSynthesisVoice.speechVoices().map { v in
            VoiceInfo(name: v.name, identifier: v.identifier, language: v.language,
                      quality: v.quality == .premium ? .premium : v.quality == .enhanced ? .enhanced : .standard)
        }
        let best = Lessons.rankVoices(infos, language: language).first
        let base = language.split(separator: "-").first.map(String.init) ?? language
        if let best, best.language.lowercased().hasPrefix(base.lowercased()) {
            voice = AVSpeechSynthesisVoice(identifier: best.identifier)
        } else {
            voice = AVSpeechSynthesisVoice(language: language)
        }
        voiceName = voice?.name ?? ""
        english = base.lowercased() == "en"
    }

    /// The natural voice reads this line (when it's ready, or downloaded and loading).
    func natural(_ text: String) -> Bool {
        let nv = NaturalVoice.shared
        guard english && nv.usesNatural && NaturalVoice.englishish(text) else { return false }
        switch nv.state {
        case .ready, .loading: return true
        case .idle: return NaturalVoice.isDownloaded
        case .downloading, .failed: return false
        }
    }

    /// Lines coming up, made while this one plays.
    func prefetch(_ texts: [String], speed: Double) {
        guard english else { return }
        NaturalVoice.shared.prefetch(texts, speed: speed)
    }

    /// Speaks `text` at `speed` (1 = normal) and calls `done` when it has been read (not when stopped).
    func speak(_ text: String, speed: Double, done: @escaping () -> Void) {
        stop()
        activateAudio()
        self.done = done
        let nv = NaturalVoice.shared
        if english && nv.usesNatural && NaturalVoice.englishish(text) {
            if natural(text) {
                request += 1
                let r = request
                making = true
                Task { [weak self] in
                    let d = await nv.audio(text, speed: speed)
                    guard let self, r == self.request, self.done != nil else { return }
                    self.making = false
                    if let d, self.play(d, text: text) { return }
                    self.speakSystem(text, speed: speed) // the natural voice failed: the iPhone's reads it
                }
                return
            }
            // Not downloaded yet: it downloads in the background; the iPhone's voice reads until then.
            if case .failed = nv.state {} else { Task { await nv.prepare() } }
        }
        speakSystem(text, speed: speed)
    }

    private func speakSystem(_ text: String, speed: Double) {
        let u = AVSpeechUtterance(string: text)
        u.voice = voice
        u.rate = Self.rate(speed)
        u.postUtteranceDelay = 0.25
        current = u
        range = nil
        synth.speak(u)
    }

    /// Plays the natural voice's audio; false if it can't be played.
    private func play(_ data: Data, text: String) -> Bool {
        guard let p = try? AVAudioPlayer(data: data) else { return false }
        p.delegate = self
        p.prepareToPlay()
        audio = p
        words = Self.wordTimes(text)
        if !naturalPaused { p.play(); followCaptions() }
        return true
    }

    /// Each word's range, and how far through the line (0–1, by letters) it ends.
    static func wordTimes(_ text: String) -> [(range: NSRange, end: Double)] {
        let ns = text as NSString
        var out: [(NSRange, Int)] = []
        var total = 0
        ns.enumerateSubstrings(in: NSRange(location: 0, length: ns.length), options: .byWords) { _, r, _, _ in
            total += r.length + 1
            out.append((r, total))
        }
        return out.map { ($0.0, Double($0.1) / Double(max(total, 1))) }
    }

    /// Moves the caption highlight along with the audio.
    private func followCaptions() {
        captionTask?.cancel()
        captionTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let p = self.audio, p.isPlaying else { return }
                // Speech has a little silence at each end.
                let f = min(1, max(0, (p.currentTime - 0.1) / max(p.duration - 0.3, 0.1)))
                if let w = self.words.first(where: { $0.end >= f }) ?? self.words.last, self.range != w.range { self.range = w.range }
                try? await Task.sleep(for: .milliseconds(60))
            }
        }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        let id = ObjectIdentifier(player)
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated {
                guard let self, let a = self.audio, ObjectIdentifier(a) == id else { return }
                self.captionTask?.cancel()
                self.audio = nil
                self.range = nil
                let d = self.done
                self.done = nil
                d?()
            }
        }
    }

    static func rate(_ speed: Double) -> Float {
        let r = Float(Double(AVSpeechUtteranceDefaultSpeechRate) * pow(speed, 0.6))
        return min(max(r, AVSpeechUtteranceMinimumSpeechRate), AVSpeechUtteranceMaximumSpeechRate)
    }

    func pause() {
        if audio != nil || making {
            naturalPaused = true
            audio?.pause()
            captionTask?.cancel()
        } else {
            synth.pauseSpeaking(at: .word)
        }
    }

    func resume() {
        if naturalPaused {
            naturalPaused = false
            if let a = audio { a.play(); followCaptions() }
        } else {
            synth.continueSpeaking()
        }
    }

    func stop() {
        done = nil
        current = nil
        range = nil
        request += 1
        making = false
        naturalPaused = false
        captionTask?.cancel()
        audio?.stop()
        audio = nil
        if synth.isSpeaking || synth.isPaused { synth.stopSpeaking(at: .immediate) }
    }

    func activateAudio() {
        // Plays with the ring switch off, and lowers music while it talks.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
        try? AVAudioSession.sharedInstance().setActive(true)
    }

    func deactivateAudio() {
        try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    }

    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, willSpeakRangeOfSpeechString r: NSRange, utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated {
                guard let self, let c = self.current, ObjectIdentifier(c) == id else { return }
                self.range = r
            }
        }
    }

    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated {
                guard let self, let c = self.current, ObjectIdentifier(c) == id else { return }
                self.range = nil
                let d = self.done
                self.done = nil
                self.current = nil
                d?()
            }
        }
    }

    /// The language a lesson is written in, by its narration.
    static func language(of lesson: Lesson) -> String { language(text: lesson.scenes.map(\.say).joined(separator: " ")) }

    static func language(text: String) -> String {
        let r = NLLanguageRecognizer()
        r.processString(text)
        let found = r.dominantLanguage?.rawValue ?? Locale.current.language.languageCode?.identifier ?? "en"
        // The reader's own region when it's their language ("en" → "en-GB" in the UK).
        if Locale.current.language.languageCode?.identifier == found, let region = Locale.current.region?.identifier {
            return "\(found)-\(region)"
        }
        return found
    }
}

/// A lesson playing: which beat, playing or paused, the check's answer, voice and speed.
/// Never touches the card's reviews.
@MainActor @Observable
final class LessonPlayer {
    let lesson: Lesson
    let beats: [Beat]
    /// "Try one like it": stop after the problem, so the student works it first.
    let stopAfterFirst: Bool
    let speaker = LessonSpeaker()

    private(set) var index = 0
    private(set) var playing = false
    private(set) var finished = false
    /// At a check, read out and waiting for a tap.
    private(set) var waiting = false
    /// Stopped after the problem ("Try one like it").
    private(set) var heldForTry = false
    /// The choice picked in each check scene.
    private(set) var picked: [Int: Int] = [:]
    private(set) var started = false

    var voiceOn: Bool {
        didSet {
            UserDefaults.standard.set(voiceOn, forKey: "lesson.voice")
            if playing && !waiting { runBeat() } else { speaker.stop() }
        }
    }
    var speed: Double { didSet { UserDefaults.standard.set(speed, forKey: "lesson.speed") } }

    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var token = 0
    /// Paused partway through a beat read without the voice: the beat starts again on play.
    @ObservationIgnored private var pausedSpeech = false

    static let speeds: [Double] = [0.75, 1, 1.25, 1.5]

    init(lesson: Lesson, stopAfterFirst: Bool = false) {
        self.lesson = lesson
        beats = Lessons.beats(lesson)
        self.stopAfterFirst = stopAfterFirst
        let d = UserDefaults.standard
        voiceOn = d.object(forKey: "lesson.voice") as? Bool ?? true
        let s = d.double(forKey: "lesson.speed")
        speed = Self.speeds.contains(s) ? s : 1
        speaker.choose(language: LessonSpeaker.language(of: lesson))
        // Start loading the natural voice now, and make the first lines before they're needed.
        if voiceOn, speaker.english, NaturalVoice.shared.usesNatural, NaturalVoice.isDownloaded {
            let first = beats.prefix(2).map { spoken($0) }
            let sp = speed
            Task { for t in first where NaturalVoice.englishish(t) { _ = await NaturalVoice.shared.audio(t, speed: sp) } }
        }
    }

    /// The voice was changed in the menu: read the current line again with it.
    func voiceChanged() {
        if playing && !waiting && voiceOn { runBeat() }
    }

    var beat: Beat? { beats.indices.contains(index) ? beats[index] : nil }
    var sceneIndex: Int { beat?.scene ?? max(0, lesson.scenes.count - 1) }
    var scene: LessonScene { lesson.scenes[sceneIndex] }

    /// The step to highlight on the stage: the narrated step, or all of them once finished.
    var step: Int {
        guard let b = beat else { return scene.steps.count - 1 }
        return scene.steps.isEmpty ? 0 : b.step
    }

    /// What's being read now (the captions).
    var caption: String {
        guard let b = beat else { return "" }
        if waiting { return b.say }
        return spoken(b)
    }

    var progress: Double { beats.isEmpty ? 1 : finished ? 1 : Double(index) / Double(beats.count) }

    func spoken(_ b: Beat) -> String {
        let sc = lesson.scenes[b.scene]
        guard sc.kind == .check, b.step == 1 else { return b.say }
        guard let p = picked[b.scene] else { return b.say }
        return sc.choices.indices.contains(p) && sc.choices[p] == sc.answer ? "Right! \(b.say)" : "Not quite. \(b.say)"
    }

    // MARK: Controls

    func start() {
        guard !started else { return }
        started = true
        play()
    }

    func play() {
        if finished { replay(); return }
        if heldForTry { heldForTry = false; index = min(index + 1, beats.count); playing = true; runBeat(); return }
        playing = true
        if voiceOn && speaker.isPaused && !pausedSpeech { speaker.resume(); return }
        pausedSpeech = false
        if waiting { return }
        runBeat()
    }

    func pause() {
        playing = false
        if voiceOn { speaker.pause() } else { pausedSpeech = true }
        timer?.cancel()
    }

    func toggle() { playing ? pause() : play() }

    func replay() {
        stopAll()
        picked = [:]
        finished = false
        heldForTry = false
        index = 0
        playing = true
        runBeat()
    }

    func nextScene() {
        let s = sceneIndex
        guard let i = beats.firstIndex(where: { $0.scene > s }) else { finish(); return }
        jump(to: i)
    }

    func previousScene() {
        if finished { jump(to: beats.firstIndex { $0.scene == lesson.scenes.count - 1 } ?? 0); return }
        let s = sceneIndex
        let first = beats.firstIndex { $0.scene == s } ?? 0
        // Partway into a scene: back to its start; at its start: the scene before.
        if index > first { jump(to: first) } else { jump(to: beats.firstIndex { $0.scene == s - 1 } ?? 0) }
    }

    func jump(to i: Int) {
        stopAll()
        finished = false
        heldForTry = false
        index = max(0, min(i, beats.count - 1))
        if let b = beat, b.step == 1, lesson.scenes[b.scene].kind == .check, picked[b.scene] == nil {
            index -= 1 // never past an unanswered check's question
        }
        if let b = beat, lesson.scenes[b.scene].kind == .check, b.step == 0 { picked[b.scene] = nil }
        if playing { runBeat() }
    }

    /// The student's answer to the check: the answer beat follows, right or wrong.
    func pick(_ choice: Int) {
        guard let b = beat, lesson.scenes[b.scene].kind == .check, picked[b.scene] == nil else { return }
        picked[b.scene] = choice
        stopAll()
        if b.step == 0 { index += 1 }
        playing = true
        runBeat()
    }

    func stopAll() {
        token += 1
        timer?.cancel()
        timer = nil
        speaker.stop()
        waiting = false
        pausedSpeech = false
    }

    func close() {
        playing = false
        stopAll()
        speaker.deactivateAudio()
    }

    // MARK: Running

    private func runBeat() {
        token += 1
        let t = token
        timer?.cancel()
        waiting = false
        guard let b = beat else { finish(); return }
        let text = spoken(b)
        if voiceOn {
            speaker.speak(text, speed: speed) { [weak self] in self?.beatDone(t) }
            // The natural voice makes the next lines while this one plays: on the GPU a few ahead;
            // on the CPU (the Simulator), slower than speech, the rest of the lesson.
            let ahead = NaturalVoice.shared.device == "native" ? 3 : beats.count
            speaker.prefetch(beats[(index + 1)..<min(index + 1 + ahead, beats.count)].map { spoken($0) }, speed: speed)
        } else {
            speaker.stop()
            let secs = Lessons.beatSeconds(text, rate: speed)
            timer = Task { [weak self] in
                try? await Task.sleep(for: .seconds(secs))
                guard !Task.isCancelled else { return }
                self?.beatDone(t)
            }
        }
    }

    private func beatDone(_ t: Int) {
        guard t == token, playing, let b = beat else { return }
        if b.wait && picked[b.scene] == nil {
            waiting = true
            return
        }
        if stopAfterFirst && index == 0 {
            heldForTry = true
            playing = false
            return
        }
        index += 1
        if index >= beats.count { finish() } else { runBeat() }
    }

    private func finish() {
        token += 1
        timer?.cancel()
        index = beats.count
        finished = true
        playing = false
        waiting = false
    }
}

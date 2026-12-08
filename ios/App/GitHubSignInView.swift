import SwiftUI
import SafariServices
import CueDeckCore

/// Sign in with a code (GitHub's device flow): show the code, open github.com/login/device, wait
/// for approval, then save the token where a pasted token goes, so sync works the same.
struct GitHubSignInView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    enum Step: Equatable { case asking, code(DeviceCode), saving, failed(String) }

    @State private var step: Step = .asking
    @State private var copied = false
    @State private var browser: WebPage?
    @State private var attempt = 0

    var body: some View {
        NavigationStack {
            VStack(spacing: 22) {
                switch step {
                case .asking:
                    Spacer()
                    ProgressView("Getting a code…")
                    Spacer()
                case .code(let code):
                    codeView(code)
                case .saving:
                    Spacer()
                    ProgressView("Connecting…")
                    Spacer()
                case .failed(let msg):
                    Spacer()
                    ContentUnavailableView {
                        Label("Couldn't sign in", systemImage: "exclamationmark.triangle")
                    } description: {
                        Text(msg)
                    } actions: {
                        Button("Try Again") { attempt += 1 }.buttonStyle(.borderedProminent)
                    }
                    Spacer()
                }
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity)
            .navigationTitle("Sign in to GitHub")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .task(id: attempt) { await run() }
            .sheet(item: $browser) { page in SafariView(url: page.url).ignoresSafeArea() }
        }
    }

    private func codeView(_ code: DeviceCode) -> some View {
        VStack(spacing: 22) {
            Spacer()
            Text("Enter this code on GitHub")
                .font(.headline)
            Text(code.userCode)
                .font(.system(size: 40, weight: .semibold, design: .monospaced))
                .tracking(2)
                .textSelection(.enabled)
                .accessibilityLabel(code.userCode.map(String.init).joined(separator: " "))
            Button {
                UIPasteboard.general.string = code.userCode
                copied = true
            } label: {
                Label(copied ? "Copied" : "Copy Code", systemImage: copied ? "checkmark" : "doc.on.doc")
            }
            .buttonStyle(.bordered)
            Button {
                UIPasteboard.general.string = code.userCode
                copied = true
                browser = WebPage(url: code.verificationURI)
            } label: {
                Text("Open GitHub").font(.headline).frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.borderedProminent)
            HStack(spacing: 8) {
                ProgressView()
                Text("Waiting for you to approve CueDeck…").foregroundStyle(.secondary)
            }
            .font(.subheadline)
            Spacer()
            Text("CueDeck asks only for access to your gists. The code works for \(Int(code.expiresIn / 60)) minutes.")
                .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                .padding(.bottom, 8)
        }
    }

    private func run() async {
        step = .asking
        copied = false
        let flow = GitHubDeviceFlow(clientID: Config.githubClientID)
        do {
            let code = try await flow.start()
            step = .code(code)
            let token = try await flow.waitForToken(code)
            browser = nil
            step = .saving
            await model.setToken(token)
            dismiss()
        } catch is CancellationError {
            return
        } catch {
            if Task.isCancelled { return }
            browser = nil
            step = .failed(error.localizedDescription)
        }
    }
}

struct WebPage: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}

/// github.com inside the app, so the app keeps waiting for the approval while the code is typed.
struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ vc: SFSafariViewController, context: Context) {}
}

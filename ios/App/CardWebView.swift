import SwiftUI
import WebKit

/// Shows a card page. JavaScript is off; links open in Safari. With `onLongPress`, text can't be
/// selected and a long press calls it instead (Edit / Delete in study).
struct CardWebView: UIViewRepresentable {
    let html: String
    var onLongPress: (() -> Void)? = nil

    func makeCoordinator() -> Coordinator { Coordinator() }

    private var page: String {
        guard onLongPress != nil else { return html }
        let style = "<style>html,body,*{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}</style>"
        if let r = html.range(of: "</head>") { return html.replacingCharacters(in: r, with: style + "</head>") }
        return style + html
    }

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
        let press = UILongPressGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.pressed(_:)))
        press.minimumPressDuration = 0.45
        press.delegate = context.coordinator
        web.addGestureRecognizer(press)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.onLongPress = onLongPress
        let page = page
        guard context.coordinator.shown != page else { return }
        context.coordinator.shown = page
        web.loadHTMLString(page, baseURL: nil)
    }

    final class Coordinator: NSObject, WKNavigationDelegate, UIGestureRecognizerDelegate {
        var shown = ""
        var onLongPress: (() -> Void)?

        @objc func pressed(_ g: UILongPressGestureRecognizer) {
            guard g.state == .began, let onLongPress else { return }
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            onLongPress()
        }

        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool { onLongPress != nil }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            if action.navigationType == .linkActivated, let url = action.request.url {
                if ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                    await MainActor.run { UIApplication.shared.open(url) }
                }
                return .cancel
            }
            return action.request.url?.scheme == "about" || action.navigationType == .other ? .allow : .cancel
        }
    }
}

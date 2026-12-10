import SwiftUI
import WebKit
import CueDeckCore

extension DynamicTypeSize {
    /// Body text at this size relative to the default (Large): card pages scale their fonts by it
    /// (CardPage.html `textScale`), so cards follow Settings › Display & Brightness › Text Size.
    var cardTextScale: Double {
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(self))
        return Double(UIFontMetrics(forTextStyle: .body).scaledValue(for: 17, compatibleWith: traits) / 17)
    }
}

/// Shows a card page. JavaScript is off; links open in Safari. With `onLongPress`, text can't be
/// selected and a long press calls it instead (Edit / Delete in study).
/// When a new page has loaded (the next card, or the answer), VoiceOver moves to it.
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
        context.coordinator.announce = true
        context.coordinator.shown = page
        web.loadHTMLString(page, baseURL: nil)
    }

    final class Coordinator: NSObject, WKNavigationDelegate, UIGestureRecognizerDelegate {
        var shown = ""
        var onLongPress: (() -> Void)?
        /// A new page (the next card or its answer): VoiceOver goes to it once it has loaded.
        var announce = false

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard announce else { return }
            announce = false
            if UIAccessibility.isVoiceOverRunning {
                UIAccessibility.post(notification: .layoutChanged, argument: webView)
            }
        }

        @objc func pressed(_ g: UILongPressGestureRecognizer) {
            guard g.state == .began, let onLongPress else { return }
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            onLongPress()
        }

        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool { onLongPress != nil }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        // Only the card page itself loads: a <meta http-equiv="refresh"> in card text from the sync
        // file must not replace it with another site (CardPage.navigation).
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            switch CardPage.navigation(to: action.request.url, linkActivated: action.navigationType == .linkActivated) {
            case .load: return .allow
            case .openOutside(let url):
                await MainActor.run { UIApplication.shared.open(url) }
                return .cancel
            case .cancel: return .cancel
            }
        }
    }
}

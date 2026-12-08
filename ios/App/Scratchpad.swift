import SwiftUI
import PencilKit
import CueDeckCore

/// LaTeX on cards drawn as MathML: Temml (bundled temml.min.js) in one shared JavaScriptCore context.
enum CardMath {
    static let renderer: MathRenderer? = Bundle.main.url(forResource: "temml.min", withExtension: "js")
        .flatMap(MathRenderer.init(temmlURL:))

    static func transform(_ html: String) -> String { renderer?.transform(html) ?? html }
}

/// A transparent PencilKit canvas over the card, to work a problem by finger before the answer.
struct Scratchpad: View {
    @Binding var drawing: PKDrawing
    let done: () -> Void

    var body: some View {
        ZStack(alignment: .bottom) {
            ScratchCanvas(drawing: $drawing)
                .accessibilityLabel("Scratchpad")
            HStack(spacing: 4) {
                Button("Clear", systemImage: "trash") { drawing = PKDrawing() }
                    .disabled(drawing.strokes.isEmpty)
                Divider().frame(height: 18)
                Button("Done") { done() }
                    .fontWeight(.semibold)
            }
            .labelStyle(.titleAndIcon)
            .font(.subheadline)
            .buttonStyle(.borderless)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(.regularMaterial, in: Capsule())
            .overlay(Capsule().strokeBorder(Color.primary.opacity(0.08)))
            .padding(.bottom, 12)
        }
    }
}

struct ScratchCanvas: UIViewRepresentable {
    @Binding var drawing: PKDrawing

    func makeCoordinator() -> Coordinator { Coordinator(drawing: $drawing) }

    func makeUIView(context: Context) -> PKCanvasView {
        let canvas = PKCanvasView()
        canvas.backgroundColor = .clear
        canvas.isOpaque = false
        canvas.drawingPolicy = .anyInput
        // Ink is given in light-mode terms; PencilKit shows it inverted in dark mode.
        let ink = UIColor.label.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))
        canvas.tool = PKInkingTool(.pen, color: ink, width: 3)
        canvas.drawing = drawing
        canvas.delegate = context.coordinator
        canvas.alwaysBounceVertical = false
        canvas.showsVerticalScrollIndicator = false
        return canvas
    }

    func updateUIView(_ canvas: PKCanvasView, context: Context) {
        if canvas.drawing != drawing { canvas.drawing = drawing }
    }

    final class Coordinator: NSObject, PKCanvasViewDelegate {
        let drawing: Binding<PKDrawing>
        init(drawing: Binding<PKDrawing>) { self.drawing = drawing }

        func canvasViewDrawingDidChange(_ canvas: PKCanvasView) {
            if drawing.wrappedValue != canvas.drawing { drawing.wrappedValue = canvas.drawing }
        }
    }
}

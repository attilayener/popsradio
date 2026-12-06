import SwiftUI
import UIKit
import CoreImage
import CoreImage.CIFilterBuiltins
import PopsRadioKit

/// What an iPhone that isn't on a Channel shows (#307, docs/client-behaviour.md, RFC 0003):
/// the Pairing code in large type as two groups of three, its QR code (the Portal's add
/// link), and "Ask an Admin to add this Radio". Once an Admin has added it, its name and
/// "Added", until the Channel list arrives (#308). Settings still hold the hack day path:
/// a name, a Channel name and the token.
struct PairingView: View {
    @ObservedObject var pairing: PairingModel
    @ObservedObject var radio: RadioModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var showingSettings = false

    var body: some View {
        ZStack {
            Color(hex: 0x222222).ignoresSafeArea()
            VStack(spacing: 20) {
                HStack {
                    Text(Radio.name).font(.title2.bold())
                    Spacer()
                    Button { showingSettings = true } label: {
                        Image(systemName: "gearshape").font(.title2)
                    }
                    .accessibilityLabel("Settings")
                }
                Spacer()
                switch pairing.state {
                case let .paired(name):
                    paired(name)
                case .starting, .waiting:
                    waiting(pairing.state.code)
                }
                Spacer()
            }
            .foregroundStyle(.white)
            .padding()
        }
        .sheet(isPresented: $showingSettings) {
            SettingsView(settings: radio.settings) { radio.update($0) }
        }
        .onAppear {
            pairing.appActive(scenePhase == .active)
            pairing.shown(true)
        }
        .onDisappear { pairing.shown(false) }
        .onChange(of: scenePhase) { _, phase in pairing.appActive(phase == .active) }
    }

    @ViewBuilder
    private func waiting(_ code: PairingCode?) -> some View {
        Text("Pair this Radio")
            .font(.headline)
            .foregroundStyle(.white.opacity(0.8))
        Text(code?.shown ?? "··· ···")
            .font(.system(size: 64, weight: .heavy, design: .monospaced))
            .minimumScaleFactor(0.5)
            .lineLimit(1)
            .accessibilityLabel(code.map { "Pairing code \($0.code.map(String.init).joined(separator: " "))" } ?? "Getting a Pairing code")
        Group {
            if let code, let image = QRCode.image(code.qr) {
                Image(uiImage: image)
                    .interpolation(.none)
                    .resizable()
                    .scaledToFit()
                    .accessibilityLabel("QR code to add this Radio")
            } else {
                Color.white.opacity(0.08)
            }
        }
        .frame(width: 240, height: 240)
        Text("Ask an Admin to add this Radio")
            .font(.title3.bold())
            .multilineTextAlignment(.center)
        Text(pairing.problem ?? (code == nil ? "Getting a Pairing code…" : " "))
            .font(.footnote)
            .foregroundStyle(.white.opacity(0.7))
            .multilineTextAlignment(.center)
    }

    @ViewBuilder
    private func paired(_ name: String) -> some View {
        Text("PAIRED")
            .font(.system(size: 44, weight: .heavy))
        Text(name.isEmpty ? "Added" : "Added as \(name)")
            .font(.title3)
            .multilineTextAlignment(.center)
    }
}

/// A QR code made with Core Image's CIQRCodeGenerator, from the `qr` string exactly as the
/// service gave it, level M, with the generator's quiet zone.
enum QRCode {
    private static let context = CIContext()

    /// `text` as a QR code, each module `scale` pixels, black on white. Nil if it can't be made.
    static func image(_ text: String, scale: CGFloat = 8) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: scale, y: scale)),
              let cg = context.createCGImage(output, from: output.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}

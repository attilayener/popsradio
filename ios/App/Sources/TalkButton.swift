import PopsRadioKit
import SwiftUI

/// The big orange HOLD TO TALK button (docs/client-behaviour.md): down while a finger is on it.
/// A gesture the system cancels (a call, the app leaving the front) counts as coming up.
struct TalkButton: View {
    var press: @MainActor () -> Void
    var release: @MainActor () -> Void
    @GestureState private var held = false

    var body: some View {
        Text("HOLD TO TALK")
            .font(.title.bold())
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, minHeight: 180)
            .background(
                RoundedRectangle(cornerRadius: 32)
                    .fill(Color(hex: ScreenLook.talkButton))
                    .brightness(held ? -0.12 : 0)
            )
            .scaleEffect(held ? 0.97 : 1)
            .gesture(DragGesture(minimumDistance: 0).updating($held) { _, state, _ in state = true })
            .onChange(of: held) { _, down in down ? press() : release() }
            .accessibilityLabel("Hold to talk")
            .accessibilityAddTraits(.isButton)
    }
}

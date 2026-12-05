import SwiftUI
import PopsRadioKit

@main
struct PopsRadioApp: App {
    var body: some Scene {
        WindowGroup {
            RadioView()
        }
    }
}

/// The one screen. For now it only names the Radio.
struct RadioView: View {
    var body: some View {
        Text(Radio.name)
            .font(.largeTitle.bold())
            .padding()
    }
}

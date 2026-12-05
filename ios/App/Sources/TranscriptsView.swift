import PopsRadioKit
import SwiftUI

/// The Channel's Transcripts (#304, #408; docs/client-behaviour.md "Transcripts", "Transcripts
/// paused"), in the same order as every other Radio: oldest at the top, newest at the bottom with
/// the Talker's name and its time. While the Account's Transcripts are paused, a steady line sits
/// below the newest. A new one is scrolled into view unless the person has scrolled up to read;
/// scrolling to the top fetches older ones in above without moving what's on the screen
/// (`TranscriptsScroll`). No show/hide control.
struct TranscriptsView: View {
    @ObservedObject var radio: RadioModel
    /// The bottom of the list is in view, so a new line there is followed.
    @State private var atBottom = true

    /// The bottom of the list.
    private static let end = "end"

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    ForEach(radio.transcripts) { row in
                        line(row)
                            .onAppear {
                                if row.id == radio.transcripts.first?.id { radio.loadOlderTranscripts() }
                            }
                    }
                    Color.clear
                        .frame(height: 1)
                        .id(Self.end)
                        .onAppear { atBottom = true }
                        .onDisappear { atBottom = false }
                }
                .padding(12)
            }
            .defaultScrollAnchor(.bottom)
            .onChange(of: radio.transcripts.map(\.id)) { were, ids in
                switch TranscriptsScroll.after(ids, were: were, atBottom: atBottom) {
                case .bottom:
                    withAnimation { proxy.scrollTo(Self.end, anchor: .bottom) }
                case .keep(let id):
                    proxy.scrollTo(id, anchor: .top)
                case nil:
                    break
                }
            }
        }
        .background(Color.black.opacity(0.2), in: RoundedRectangle(cornerRadius: 12))
        .accessibilityIdentifier("transcripts")
    }

    @ViewBuilder
    private func line(_ row: TranscriptRow) -> some View {
        if let name = row.name {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline) {
                    Text(name).font(.subheadline.bold())
                    Spacer()
                    if let time = row.time {
                        Text(time).font(.caption).opacity(0.7)
                    }
                }
                Text(row.text).font(.body)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        } else {
            Text(row.text)
                .font(.callout)
                .opacity(0.8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("transcripts-paused")
        }
    }
}

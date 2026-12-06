import SwiftUI

/// The Channel's Transcripts (#304, docs/client-behaviour.md "Transcripts", "Transcripts
/// paused"): the newest on top with the Talker's name and its time, older ones below where
/// there's room, fetched as the list is scrolled to its end. While the Account's Transcripts
/// are paused, or the Account is closed (#450), a steady line sits where the newest one does.
/// No show/hide control.
struct TranscriptsView: View {
    @ObservedObject var radio: RadioModel

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                if let line = radio.closedLine {
                    Text(line)
                        .font(.callout)
                        .accessibilityIdentifier("account-closed")
                }
                if let line = radio.pausedLine {
                    Text(line)
                        .font(.callout)
                        .opacity(0.8)
                        .accessibilityIdentifier("transcripts-paused")
                }
                ForEach(radio.transcripts) { t in
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(t.name).font(.subheadline.bold())
                            Spacer()
                            if let time = t.time {
                                Text(time).font(.caption).opacity(0.7)
                            }
                        }
                        Text(t.text).font(.body)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                    .onAppear {
                        if t.id == radio.transcripts.last?.id { radio.loadOlderTranscripts() }
                    }
                }
            }
            .padding(12)
        }
        .background(Color.black.opacity(0.2), in: RoundedRectangle(cornerRadius: 12))
        .accessibilityIdentifier("transcripts")
    }
}

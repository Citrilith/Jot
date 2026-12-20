import AVFAudio
import SwiftUI

@main
struct VoiceApp: App {
  @State private var link = VoiceLink()
  @Environment(\.scenePhase) private var phase
  var body: some Scene {
    WindowGroup {
      VoiceView(link: link)
        .onAppear { link.start() }
        .onChange(of: phase) { _, next in
          if next == .background { link.stop() }
          if next == .active && !link.online { link.start() }
        }
    }
  }
}

struct VoiceView: View {
  @Bindable var link: VoiceLink
  @FocusState private var editing: Bool
  @State private var confirmMic = false
  @Environment(\.colorScheme) private var scheme
  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 9) {
        Image("Jot").resizable().scaledToFit().frame(width: 28, height: 34)
        Text("Jot Voice").font(.title3.bold())
        Spacer()
        if link.hasShared || link.hasLive {
          Menu {
            Button("On this iPhone") { link.select(.device) }
            if link.hasShared { Button("Shared demo") { link.select(.shared) } }
            if link.hasLive { Button("Soniox") { link.select(.soniox) } }
          } label: {
            Label(link.mode.rawValue, systemImage: "chevron.up.chevron.down")
              .font(.subheadline.weight(.medium))
          }.accessibilityLabel("Voice mode")
        }
        Circle().fill(link.online ? Color.green : Color.orange).frame(width: 8, height: 8)
          .accessibilityHidden(true)
        Text(link.status).font(.caption.weight(.medium)).foregroundStyle(.secondary)
      }.padding(.horizontal).padding(.vertical, 10)
      Divider()
      if let session = link.surface {
        JotScreen(session: session)
      } else {
        ContentUnavailableView("Couldn’t open screen", systemImage: "exclamationmark.triangle")
      }
      Divider()
      VStack(alignment: .leading, spacing: 12) {
        HStack(alignment: .top, spacing: 8) {
          Image(systemName: "waveform").foregroundStyle(.blue)
          Text(link.message).font(.subheadline).lineLimit(3).frame(
            maxWidth: .infinity, alignment: .leading)
        }
        if !link.caption.isEmpty {
          Text(link.caption).font(.caption).foregroundStyle(.secondary).lineLimit(2)
        }
        if link.live {
          if link.recording {
            HStack(spacing: 12) {
              Label(link.micStatus, systemImage: "mic.fill")
                .font(.caption.weight(.medium)).foregroundStyle(.red)
                .layoutPriority(1)
              ProgressView(value: link.inputLevel).tint(.green)
                .frame(minWidth: 56).accessibilityLabel("iPhone microphone level")
            }
          } else {
            Label(
              link.talking
                ? "Microphone off. Stop this chat to start voice."
                : "Sending starts a Soniox session. Requests and Jot screen data are shared and stored. Charges may apply.",
              systemImage: link.talking ? "mic.slash" : "info.circle"
            )
            .font(.caption).foregroundStyle(.secondary)
          }
        } else {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack {
              prompt("Shopping list", "Make a checklist Groceries: oats, apples, milk")
              prompt("Add counter", "Add a counter for guests")
              prompt("Add choices", "Add a choice Meet up: Morning, Afternoon")
              prompt("Day hike", "Plan a day hike")
            }
          }
        }
        HStack(spacing: 10) {
          if link.live {
            let busy = link.talking || link.connectingVoice
            Button {
              if busy {
                link.endVoice()
              } else {
                editing = false
                confirmMic = true
              }
            } label: {
              Image(systemName: busy ? "stop.circle.fill" : "mic.circle.fill")
                .font(.system(size: 39)).foregroundStyle(busy ? Color.red : Color.blue).frame(
                  width: 44, height: 44)
            }
            .disabled(link.ending)
            .accessibilityLabel(busy ? "End conversation" : "Start voice")
          }
          TextField(
            link.live ? "Ask for a screen" : "Try “Add a note: bring snacks”", text: $link.draft
          )
          .focused($editing).submitLabel(.send).onSubmit { send() }
          .padding(12).background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 15))
          Button {
            send()
          } label: {
            Image(systemName: "arrow.up.circle.fill").font(.system(size: 39)).frame(
              width: 44, height: 44)
          }.accessibilityLabel("Send request").disabled(
            !link.canStart || link.draft.trimmingCharacters(in: .whitespaces).isEmpty)
        }
      }
      .disabled(!link.online).padding(.horizontal).padding(.top, 12).padding(.bottom, 10)
    }
    .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) {
      note in
      if (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt)
        == AVAudioSession.InterruptionType.began.rawValue
      {
        link.endVoice()
      }
    }
    .alert("Start voice with Soniox?", isPresented: $confirmMic) {
      Button("Start voice") { Task { await link.beginVoice() } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(
        "Your Mac will send microphone audio and Jot screen data to Soniox. Soniox stores the conversation and charges may apply. Tap Stop to end it."
      )
    }
    .background(
      scheme == .dark
        ? Color(red: 0.086, green: 0.135, blue: 0.19) : Color(red: 0.955, green: 0.972, blue: 0.985)
    )
  }

  private func send() {
    editing = false
    link.send(link.draft)
  }

  private func prompt(_ label: String, _ request: String) -> some View {
    Button(label) {
      editing = false
      link.send(request)
    }
    .font(.subheadline.weight(.medium)).buttonStyle(.bordered).buttonBorderShape(.capsule)
  }
}

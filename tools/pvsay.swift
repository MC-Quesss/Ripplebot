// pvsay: speak text in a macOS Personal Voice, which `say` cannot reach.
//   pvsay -v <name> <text...>      speak aloud, return when done
//   pvsay -v <name> -o <file.caf> <text...>   write audio to a file
//   pvsay -s <speed> ...           speed as a multiple of normal (0.9 = a little slower)
//   pvsay -l                       list the Personal Voices this app may use
// The Mac must allow apps to use Personal Voice (Settings → Accessibility →
// Personal Voice), and the app running this must have been allowed once.
import AVFoundation

var args = Array(CommandLine.arguments.dropFirst())
var name: String? = nil, out: String? = nil, list = false, speed: Float = 1
while let a = args.first, a.hasPrefix("-") {
  args.removeFirst()
  switch a {
  case "-v": name = args.isEmpty ? nil : args.removeFirst()
  case "-o": out = args.isEmpty ? nil : args.removeFirst()
  case "-s": speed = Float(args.isEmpty ? "1" : args.removeFirst()) ?? 1
  case "-l": list = true
  default: break
  }
}
let text = args.joined(separator: " ")

// Ask once; for a command-line tool the answer may never come back, so the
// voice list itself is what says whether access was granted.
AVSpeechSynthesizer.requestPersonalVoiceAuthorization { _ in }
let personal = AVSpeechSynthesisVoice.speechVoices().filter { $0.voiceTraits.contains(.isPersonalVoice) }
if list { for v in personal { print(v.name) }; exit(0) }
guard let want = name, let voice = personal.first(where: { $0.name.caseInsensitiveCompare(want) == .orderedSame }) else {
  FileHandle.standardError.write("pvsay: no Personal Voice named \(name ?? "?") available\n".data(using: .utf8)!)
  exit(2)
}
guard !text.isEmpty else { exit(0) }

let synth = AVSpeechSynthesizer()
let utt = AVSpeechUtterance(string: text)
utt.voice = voice
utt.rate = min(max(AVSpeechUtteranceDefaultSpeechRate * speed, AVSpeechUtteranceMinimumSpeechRate), AVSpeechUtteranceMaximumSpeechRate)

final class Done: NSObject, AVSpeechSynthesizerDelegate {
  func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) { exit(0) }
  func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) { exit(0) }
}
let done = Done()

if let path = out {
  var file: AVAudioFile? = nil
  synth.write(utt) { buf in
    guard let pcm = buf as? AVAudioPCMBuffer else { return }
    if pcm.frameLength == 0 { exit(file == nil ? 3 : 0) }
    if file == nil { file = try? AVAudioFile(forWriting: URL(fileURLWithPath: path), settings: pcm.format.settings, commonFormat: pcm.format.commonFormat, interleaved: pcm.format.isInterleaved) }
    try? file?.write(from: pcm)
  }
} else {
  synth.delegate = done
  synth.speak(utt)
}
signal(SIGTERM) { _ in exit(0) }
RunLoop.main.run(until: Date().addingTimeInterval(120))
exit(4)

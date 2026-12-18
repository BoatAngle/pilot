// pilot-voice: microphone in, speech out, through ONE audio engine so Apple's voice
// processing can cancel Pilot's own voice from the mic (you can talk over it).
//
// stdout (JSON lines):
//   {"t":"ready","mic":true,"vp":true}
//   {"t":"mic","pcm":"<base64 PCM16 mono 24 kHz, 20 ms>"}
//   {"t":"speaking","id":1}                 first audio of utterance 1 is playing
//   {"t":"spoken","id":1,"synth_ms":..,"audio_s":..}   finished playing (or synthesized, with --mute)
//   {"t":"stopped"}                         speech cut off by {"cmd":"stop"}
// stdin (JSON lines):
//   {"cmd":"say","id":1,"text":"...","voice":"optional name"}
//   {"cmd":"play","id":2,"path":"/tmp/x.wav"}
//   {"cmd":"stop"}   {"cmd":"mic","on":false}   {"cmd":"quit"}
// flags: --no-mic (output only)  --mute (synthesize, don't play)

import AVFoundation
import AppKit

setvbuf(stdout, nil, _IOLBF, 0)
let outLock = NSLock()
func emit(_ obj: [String: Any]) {
    var o = obj
    o["ts"] = (Date().timeIntervalSince1970 * 1000).rounded()
    guard let data = try? JSONSerialization.data(withJSONObject: o) else { return }
    outLock.lock()
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    outLock.unlock()
}

let args = CommandLine.arguments
let wantMic = !args.contains("--no-mic")
let mute = args.contains("--mute")

let engine = AVAudioEngine()
let player = AVAudioPlayerNode()
let playFormat = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
let micFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000, channels: 1, interleaved: true)!
var micOn = true
var vpEnabled = false

// MARK: - Format conversion

var converters: [String: AVAudioConverter] = [:]
func convert(_ buf: AVAudioPCMBuffer, to fmt: AVAudioFormat) -> AVAudioPCMBuffer? {
    if buf.format == fmt { return buf }
    let key = "\(buf.format)->\(fmt)"
    let conv: AVAudioConverter
    if let c = converters[key] {
        conv = c
    } else {
        guard let c = AVAudioConverter(from: buf.format, to: fmt) else { return nil }
        if buf.format.channelCount > 1 && fmt.channelCount == 1 { c.channelMap = [0] }
        converters[key] = c
        conv = c
    }
    let cap = AVAudioFrameCount(Double(buf.frameLength) * fmt.sampleRate / buf.format.sampleRate) + 32
    guard let out = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: cap) else { return nil }
    var fed = false
    var err: NSError?
    conv.convert(to: out, error: &err) { _, status in
        if fed { status.pointee = .noDataNow; return nil }
        fed = true
        status.pointee = .haveData
        return buf
    }
    return err == nil ? out : nil
}

// MARK: - Microphone (24 kHz PCM16, 20 ms frames)

var micPending = Data()
let frameBytes = 24000 * 2 / 50

func startMic() {
    let input = engine.inputNode
    do {
        try input.setVoiceProcessingEnabled(true)  // echo cancellation + noise suppression
        vpEnabled = true
    } catch {
        emit(["t": "error", "msg": "voice processing unavailable (\(error.localizedDescription)); no echo cancellation — use headphones"])
    }
    let hw = input.outputFormat(forBus: 0)
    input.installTap(onBus: 0, bufferSize: 2048, format: hw) { buf, _ in
        guard micOn, let pcm = convert(buf, to: micFormat), let ch = pcm.int16ChannelData else { return }
        micPending.append(Data(bytes: ch[0], count: Int(pcm.frameLength) * 2))
        while micPending.count >= frameBytes {
            let frame = micPending.prefix(frameBytes)
            micPending.removeFirst(frameBytes)
            emit(["t": "mic", "pcm": frame.base64EncodedString()])
        }
    }
}

// MARK: - Speech out

final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
    let synth = AVSpeechSynthesizer()
    var current = 0
    var pendingBuffers = 0
    var synthDone = false
    var started = false
    var t0 = Date()
    var frames: Double = 0
    var synthMs = 0

    override init() {
        super.init()
        synth.delegate = self
    }

    func say(id: Int, text: String, voice: String?) {
        stop(silent: true)
        current = id; pendingBuffers = 0; synthDone = false; started = false; t0 = Date(); frames = 0
        let u = AVSpeechUtterance(string: text)
        if let v = voice, let found = AVSpeechSynthesisVoice.speechVoices().first(where: { $0.name == v || $0.identifier == v }) {
            u.voice = found
        } else {
            u.voice = AVSpeechSynthesisVoice(language: "en-US")
        }
        let myId = id
        synth.write(u) { [weak self] b in
            guard let self, self.current == myId, let pcm = b as? AVAudioPCMBuffer, pcm.frameLength > 0 else { return }
            self.enqueue(pcm, id: myId)
        }
    }

    func play(id: Int, path: String) {
        stop(silent: true)
        current = id; pendingBuffers = 0; synthDone = false; started = false; t0 = Date(); frames = 0
        do {
            let f = try AVAudioFile(forReading: URL(fileURLWithPath: path))
            guard let buf = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length)) else { return }
            try f.read(into: buf)
            enqueue(buf, id: id)
            synthDone = true
            synthMs = 0
            maybeFinished()
        } catch {
            emit(["t": "error", "msg": "cannot play \(path): \(error.localizedDescription)"])
        }
    }

    func enqueue(_ buf: AVAudioPCMBuffer, id: Int) {
        frames += Double(buf.frameLength) / buf.format.sampleRate
        if !started {
            started = true
            emit(["t": "speaking", "id": id, "first_audio_ms": Int(Date().timeIntervalSince(t0) * 1000)])
        }
        if mute { return }
        guard let out = convert(buf, to: playFormat) else { return }
        pendingBuffers += 1
        player.scheduleBuffer(out, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, self.current == id else { return }
                self.pendingBuffers -= 1
                self.maybeFinished()
            }
        }
        if !player.isPlaying { player.play() }
    }

    func maybeFinished() {
        guard synthDone, pendingBuffers <= 0, current != 0 else { return }
        emit(["t": "spoken", "id": current, "synth_ms": synthMs, "audio_s": (frames * 100).rounded() / 100])
        current = 0
    }

    func stop(silent: Bool = false) {
        let wasActive = current != 0
        current = 0
        synth.stopSpeaking(at: .immediate)
        player.stop()
        pendingBuffers = 0
        if wasActive && !silent { emit(["t": "stopped"]) }
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        DispatchQueue.main.async {
            self.synthDone = true
            self.synthMs = Int(Date().timeIntervalSince(self.t0) * 1000)
            self.maybeFinished()
        }
    }
}

let speaker = Speaker()

// MARK: - Commands

func readCommands() {
    DispatchQueue.global().async {
        while let line = readLine() {
            guard let d = line.data(using: .utf8), let cmd = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                  let name = cmd["cmd"] as? String else { continue }
            DispatchQueue.main.async {
                switch name {
                case "say":
                    speaker.say(id: cmd["id"] as? Int ?? 1, text: cmd["text"] as? String ?? "", voice: cmd["voice"] as? String)
                case "play":
                    speaker.play(id: cmd["id"] as? Int ?? 1, path: cmd["path"] as? String ?? "")
                case "stop":
                    speaker.stop()
                case "mic":
                    micOn = cmd["on"] as? Bool ?? true
                case "quit":
                    exit(0)
                default:
                    emit(["t": "error", "msg": "unknown command \(name)"])
                }
            }
        }
        exit(0)
    }
}

// MARK: - main

NSApplication.shared.setActivationPolicy(.prohibited)  // AVSpeechSynthesizer needs an AppKit context
engine.attach(player)
engine.connect(player, to: engine.mainMixerNode, format: playFormat)
if wantMic { startMic() }
do {
    engine.prepare()
    try engine.start()
} catch {
    emit(["t": "error", "msg": "audio engine failed to start: \(error.localizedDescription)"])
    exit(1)
}
emit(["t": "ready", "mic": wantMic, "vp": vpEnabled, "mute": mute])
readCommands()
RunLoop.main.run()

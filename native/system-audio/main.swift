// GoodJob 系统音频采集 helper（macOS 14.2+ Core Audio Process Tap）
//
// 契约（stdout 只有音频，stderr 只有日志）：
//   stdout : 原始 PCM，signed 16-bit little-endian，单声道，16000 Hz（连续流，无文件头）
//   stderr : 每行一条日志；第一条是 `{"event":"started",...}` JSON
//   退出码 : 0 正常结束；2 权限被拒；3 创建 tap / aggregate 失败；4 启动 IO 失败；64 参数错误
//
// 抓取整个系统输出（所有进程），静音行为 unmuted——不影响正在播放的声音。
// 按 SIGINT / SIGTERM 停止并清理 tap，不写任何文件。

import AudioToolbox
import CoreAudio
import Foundation

let exitUsage: Int32 = 64
let exitTapFailed: Int32 = 3
let exitStartFailed: Int32 = 4
let exitRuntimeFailed: Int32 = 5

let outputRate: Double = 16_000

func logLine(_ text: String) {
  guard let data = (text + "\n").data(using: .utf8) else { return }
  FileHandle.standardError.write(data)
}

func logEvent(_ event: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: event, options: []),
    let text = String(data: data, encoding: .utf8)
  else { return }
  logLine(text)
}

func fourCC(_ value: OSStatus) -> String {
  let u = UInt32(bitPattern: value)
  let bytes: [UInt8] = [
    UInt8((u >> 24) & 0xff), UInt8((u >> 16) & 0xff),
    UInt8((u >> 8) & 0xff), UInt8(u & 0xff),
  ]
  let printable = bytes.allSatisfy { $0 >= 32 && $0 < 127 }
  if printable {
    return "'" + String(bytes: bytes, encoding: .ascii)! + "'"
  }
  return String(value)
}

func fail(_ code: Int32, _ message: String, extra: [String: Any] = [:]) -> Never {
  var event: [String: Any] = ["event": "fatal", "message": message]
  for (key, value) in extra { event[key] = value }
  logEvent(event)
  exit(code)
}

func parseArguments() -> Double {
  let args = CommandLine.arguments
  var index = 1
  while index < args.count {
    let arg = args[index]
    switch arg {
    case "--help", "-h":
      print("用法: system-audio-tap [--rate 16000]")
      print("stdout 输出 s16le 单声道 PCM；stderr 输出 JSON 行日志。")
      exit(0)
    case "--rate":
      index += 1
      guard index < args.count, let value = Double(args[index]),
        value == outputRate
      else {
        fail(exitUsage, "只支持 --rate 16000（ASR 上行格式固定）")
      }
    default:
      fail(exitUsage, "未知参数：\(arg)")
    }
    index += 1
  }
  return outputRate
}

/// 取 tap 的输出格式（硬件实际采样率 / 声道 / 位深）。
func readTapFormat(_ tapID: AudioObjectID) -> AudioStreamBasicDescription? {
  var address = AudioObjectPropertyAddress(
    mSelector: kAudioTapPropertyFormat,
    mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain
  )
  var format = AudioStreamBasicDescription()
  var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
  let status = AudioObjectGetPropertyData(tapID, &address, 0, nil, &size, &format)
  guard status == noErr else {
    logEvent(["event": "tap-format-error", "status": Int(status), "fourCC": fourCC(status)])
    return nil
  }
  return format
}

func makeOutputFormat() -> AudioStreamBasicDescription {
  AudioStreamBasicDescription(
    mSampleRate: outputRate,
    mFormatID: kAudioFormatLinearPCM,
    mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
    mBytesPerPacket: 2,
    mFramesPerPacket: 1,
    mBytesPerFrame: 2,
    mChannelsPerFrame: 1,
    mBitsPerChannel: 16,
    mReserved: 0
  )
}

/// 把 tap 的 Float32 单声道 PCM 重采样成 16k 单声道 s16le（线性插值，连续流）。
/// 手机 / 会议语音本身带限，线性插值对 ASR 足够；不依赖 AudioConverter，兼容性最好。
final class PCMConverter {
  private let inputRate: Double
  private let step: Double
  private var pending: [Float] = []
  private var position: Double = 0
  private let writeChunk: (Data) -> Void

  init(inputRate: Double, writeChunk: @escaping (Data) -> Void) {
    self.inputRate = inputRate > 0 ? inputRate : 48_000
    self.step = self.inputRate / outputRate
    self.writeChunk = writeChunk
  }

  func handle(mono: [Float]) {
    guard !mono.isEmpty else { return }
    pending.append(contentsOf: mono)
    var produced: [Int16] = []
    produced.reserveCapacity(Int(Double(pending.count) / step) + 8)
    while true {
      let index = Int(floor(position))
      guard index + 1 < pending.count else { break }
      let fraction = position - Double(index)
      let value = pending[index] * Float(1 - fraction) + pending[index + 1] * Float(fraction)
      let clamped = max(-1.0, min(1.0, value))
      produced.append(Int16(clamped * 32767.0))
      position += step
    }
    if !produced.isEmpty {
      writeChunk(produced.withUnsafeBufferPointer { Data(buffer: $0) })
    }
    let drop = Int(floor(position))
    if drop > 0 {
      pending.removeFirst(min(drop, pending.count))
      position -= Double(drop)
    }
  }
}

let argsRate = parseArguments()
_ = argsRate

if #available(macOS 14.2, *) {
  // 全局混音（所有进程；helper 自己不出声），静音行为保持 unmuted。
  let description = CATapDescription(
    monoGlobalTapButExcludeProcesses: [])
  description.name = "GoodJob System Audio"
  description.uuid = UUID()
  description.isPrivate = true
  description.muteBehavior = .unmuted

  var tapID = AudioObjectID(kAudioObjectUnknown)
  let tapStatus = AudioHardwareCreateProcessTap(description, &tapID)
  if tapStatus != noErr {
    fail(
      exitTapFailed, "创建系统音频 tap 失败（检查系统版本与「音频录制」权限）",
      extra: ["status": Int(tapStatus), "fourCC": fourCC(tapStatus)])
  }

  guard let inputFormat = readTapFormat(tapID) else {
    AudioHardwareDestroyProcessTap(tapID)
    fail(exitTapFailed, "读取 tap 音频格式失败")
  }
  if inputFormat.mFormatID != kAudioFormatLinearPCM
    || (inputFormat.mFormatFlags & kAudioFormatFlagIsFloat) == 0
  {
    AudioHardwareDestroyProcessTap(tapID)
    fail(
      exitTapFailed, "不支持的 tap 音频格式",
      extra: [
        "formatID": String(format: "0x%08x", inputFormat.mFormatID),
        "flags": String(format: "0x%08x", inputFormat.mFormatFlags),
      ])
  }

  logEvent([
    "event": "tap",
    "inputRate": inputFormat.mSampleRate,
    "inputChannels": inputFormat.mChannelsPerFrame,
    "inputBits": inputFormat.mBitsPerChannel,
    "outputRate": outputRate,
    "format": "s16le",
  ])

  let aggregateUID = "goodjob-system-audio-\(UUID().uuidString)"
  let aggregateDescription: [String: Any] = [
    kAudioAggregateDeviceNameKey as String: "GoodJob System Audio Tap",
    kAudioAggregateDeviceUIDKey as String: aggregateUID,
    kAudioAggregateDeviceMainSubDeviceKey as String: "",
    kAudioAggregateDeviceIsPrivateKey as String: true,
    kAudioAggregateDeviceIsStackedKey as String: false,
    kAudioAggregateDeviceTapAutoStartKey as String: true,
    kAudioAggregateDeviceSubDeviceListKey as String: [],
    kAudioAggregateDeviceTapListKey as String: [
      [
        kAudioSubTapUIDKey as String: description.uuid.uuidString,
        kAudioSubTapDriftCompensationKey as String: true,
      ]
    ],
  ]

  var aggregateID = AudioObjectID(kAudioObjectUnknown)
  let aggregateStatus = AudioHardwareCreateAggregateDevice(
    aggregateDescription as CFDictionary, &aggregateID)
  if aggregateStatus != noErr {
    AudioHardwareDestroyProcessTap(tapID)
    fail(
      exitTapFailed, "创建 aggregate device 失败",
      extra: ["status": Int(aggregateStatus), "fourCC": fourCC(aggregateStatus)])
  }

  let outputQueue = DispatchQueue(label: "goodjob.system-audio.writer")
  let ioQueue = DispatchQueue(label: "goodjob.system-audio.io")

  func writeStdout(_ data: Data) {
    guard !data.isEmpty else { return }
    outputQueue.sync {
      FileHandle.standardOutput.write(data)
    }
  }

  let converter = PCMConverter(inputRate: inputFormat.mSampleRate) { chunk in
    writeStdout(chunk)
  }

  var ioProcID: AudioDeviceIOProcID?
  let outputChannels = max(1, Int(inputFormat.mChannelsPerFrame))
  let interleaved = (inputFormat.mFormatFlags & kAudioFormatFlagIsNonInterleaved) == 0
  let createProcStatus = AudioDeviceCreateIOProcIDWithBlock(&ioProcID, aggregateID, ioQueue) {
    _, inInputData, _, _, _ in
    let list = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: inInputData))
    guard list.count > 0 else { return }
    var mono: [Float]
    if interleaved && list.count == 1 {
      guard let raw = list[0].mData?.assumingMemoryBound(to: Float.self) else { return }
      let frames = Int(list[0].mDataByteSize) / (MemoryLayout<Float>.size * outputChannels)
      guard frames > 0 else { return }
      mono = [Float](repeating: 0, count: frames)
      for frame in 0..<frames {
        var sum: Float = 0
        for channel in 0..<outputChannels {
          sum += raw[frame * outputChannels + channel]
        }
        mono[frame] = sum / Float(outputChannels)
      }
    } else {
      guard let first = list.first, first.mDataByteSize > 0 else { return }
      let frames = Int(first.mDataByteSize) / MemoryLayout<Float>.size
      guard frames > 0 else { return }
      mono = [Float](repeating: 0, count: frames)
      for channel in 0..<min(outputChannels, list.count) {
        guard let raw = list[channel].mData?.assumingMemoryBound(to: Float.self) else { continue }
        for frame in 0..<frames {
          mono[frame] += raw[frame]
        }
      }
      let divisor = Float(max(1, min(outputChannels, list.count)))
      for frame in 0..<frames {
        mono[frame] /= divisor
      }
    }
    converter.handle(mono: mono)
  }
  if createProcStatus != noErr || ioProcID == nil {
    AudioHardwareDestroyAggregateDevice(aggregateID)
    AudioHardwareDestroyProcessTap(tapID)
    fail(
      exitStartFailed, "创建 IOProc 失败",
      extra: ["status": Int(createProcStatus), "fourCC": fourCC(createProcStatus)])
  }
  let startStatus = AudioDeviceStart(aggregateID, ioProcID)
  if startStatus != noErr {
    AudioDeviceDestroyIOProcID(aggregateID, ioProcID!)
    AudioHardwareDestroyAggregateDevice(aggregateID)
    AudioHardwareDestroyProcessTap(tapID)
    fail(
      exitStartFailed, "启动系统音频采集失败",
      extra: ["status": Int(startStatus), "fourCC": fourCC(startStatus)])
  }

  logEvent(["event": "started", "outputRate": outputRate, "format": "s16le"])

  var cleanupDone = false
  let cleanupLock = NSLock()
  func cleanup() {
    cleanupLock.lock()
    defer { cleanupLock.unlock() }
    if cleanupDone { return }
    cleanupDone = true
    _ = AudioDeviceStop(aggregateID, ioProcID)
    AudioDeviceDestroyIOProcID(aggregateID, ioProcID!)
    AudioHardwareDestroyAggregateDevice(aggregateID)
    AudioHardwareDestroyProcessTap(tapID)
    outputQueue.sync {
      try? FileHandle.standardOutput.synchronize()
    }
  }

  signal(SIGINT, SIG_IGN)
  signal(SIGTERM, SIG_IGN)
  let signalSources = [SIGINT, SIGTERM].map { sig -> DispatchSourceSignal in
    let source = DispatchSource.makeSignalSource(signal: sig, queue: .global())
    source.setEventHandler {
      cleanup()
      logEvent(["event": "stopped", "signal": Int(sig)])
      exit(0)
    }
    source.resume()
    return source
  }
  _ = signalSources

  dispatchMain()
} else {
  fail(exitTapFailed, "系统音频采集需要 macOS 14.2 或更高版本")
}

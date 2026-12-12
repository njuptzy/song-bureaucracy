import Foundation
import Vision
import AppKit

// macOS Apple Vision 本地单页行/字级坐标识别助手。
// 用法: vision_page_ocr <png_path>
// 输出: UTF-8 JSON（归一化 0..1 坐标系，左上角为原点）

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: vision_page_ocr <image_path>\n", stderr)
    exit(2)
}

let imagePath = CommandLine.arguments[1]
let url = URL(fileURLWithPath: imagePath)
guard let data = try? Data(contentsOf: url),
      let nsImage = NSImage(data: data),
      let cgImage = nsImage.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fputs("Failed to decode image: \(imagePath)\n", stderr)
    exit(1)
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hans", "zh-Hant"]
request.usesLanguageCorrection = false

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
    try handler.perform([request])
} catch {
    fputs("Vision OCR failed: \(error)\n", stderr)
    exit(1)
}

func round4(_ v: Double) -> Double {
    return (v * 10000.0).rounded() / 10000.0
}

var linesOut: [[String: Any]] = []
for obs in request.results ?? [] {
    guard let top = obs.topCandidates(1).first else { continue }
    let text = top.string
    if text.isEmpty { continue }
    let lb = obs.boundingBox
    let lx = Double(lb.origin.x)
    let ly = 1.0 - Double(lb.origin.y) - Double(lb.size.height)
    let lw = Double(lb.size.width)
    let lh = Double(lb.size.height)

    var charIntervals: [[Double]] = []
    let chars = Array(text)
    let count = chars.count
    var idx = text.startIndex
    var pos = 0
    while idx < text.endIndex {
        let next = text.index(after: idx)
        var x0: Double
        var x1: Double
        if let rect = try? top.boundingBox(for: idx..<next)?.boundingBox {
            x0 = Double(rect.origin.x)
            x1 = Double(rect.origin.x + rect.size.width)
        } else {
            x0 = lx + lw * Double(pos) / Double(max(1, count))
            x1 = lx + lw * Double(pos + 1) / Double(max(1, count))
        }
        charIntervals.append([round4(x0), round4(x1)])
        idx = next
        pos += 1
    }

    linesOut.append([
        "text": text,
        "bbox": [round4(lx), round4(ly), round4(lw), round4(lh)],
        "chars": charIntervals,
    ])
}

let payload: [String: Any] = [
    "version": 1,
    "width": cgImage.width,
    "height": cgImage.height,
    "lines": linesOut,
]

do {
    let jsonData = try JSONSerialization.data(withJSONObject: payload, options: [])
    if let jsonStr = String(data: jsonData, encoding: .utf8) {
        print(jsonStr)
    }
} catch {
    fputs("JSON serialization failed: \(error)\n", stderr)
    exit(1)
}

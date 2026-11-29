import AgentSafeCore
import AppKit
import SwiftUI

/// The image "Copy scan summary" puts on the clipboard. It takes the counts and nothing
/// else, so it can only draw numbers and the fixed labels in `ScanSummaryCounts.lines`.
struct ScanSummaryCard: View {
    let counts: ScanSummaryCounts

    var body: some View {
        let lines = counts.lines
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                SafeGlyph().frame(width: 40, height: 40)
                Text(ScanSummaryCounts.headline).font(.system(size: 22, weight: .bold)).foregroundStyle(Aqua.ink)
            }
            HStack(alignment: .top, spacing: 22) {
                stat(lines[0])
                stat(lines[1])
                VStack(alignment: .leading, spacing: 2) {
                    stat(lines[2])
                    Text("\(lines[3].value) \(lines[3].label) · \(lines[4].value) \(lines[4].label)")
                        .font(.system(size: 13, weight: .medium)).foregroundStyle(Aqua.inkSoft)
                }
            }
            Text(ScanSummaryCounts.footer).font(.system(size: 12)).foregroundStyle(Aqua.inkSoft)
        }
        .padding(26)
        .frame(width: 600, alignment: .leading)
        .background(LinearGradient(colors: [.white, Aqua.paper], startPoint: .top, endPoint: .bottom))
    }

    private func stat(_ line: ScanSummaryCounts.Line) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("\(line.value)").font(.system(size: 40, weight: .bold).monospacedDigit()).foregroundStyle(line.value > 0 && line.label != "key found" && line.label != "keys found" ? Aqua.danger : Aqua.ink)
            Text(line.label).font(.system(size: 13, weight: .medium)).foregroundStyle(Aqua.inkSoft)
        }
    }

    /// Rendered at 2x, as a PNG-backed image.
    @MainActor
    static func image(_ counts: ScanSummaryCounts) -> NSImage? {
        let renderer = ImageRenderer(content: ScanSummaryCard(counts: counts))
        renderer.scale = 2
        guard let cg = renderer.cgImage else { return nil }
        let rep = NSBitmapImageRep(cgImage: cg)
        guard let png = rep.representation(using: .png, properties: [:]) else { return nil }
        return NSImage(data: png)
    }
}

/// Saves the Team scan report where the user chooses, as Markdown or PDF. The save dialog
/// is what lets the sandboxed app write the file.
enum ReportExporter {
    enum Format { case markdown, pdf }

    @MainActor
    static func save(_ markdown: String, as format: Format) -> String? {
        let panel = NSSavePanel()
        let day = ISO8601DateFormatter.string(from: Date(), timeZone: .current, formatOptions: [.withFullDate])
        panel.nameFieldStringValue = "AgentSafe report \(day).\(format == .pdf ? "pdf" : "md")"
        panel.allowedContentTypes = [format == .pdf ? .pdf : .init(filenameExtension: "md") ?? .plainText]
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        do {
            switch format {
            case .markdown: try Data(markdown.utf8).write(to: url, options: .atomic)
            case .pdf: try writePDF(markdown, to: url)
            }
            return "Report saved: \(url.lastPathComponent)"
        } catch {
            return "Could not save the report: \(error.localizedDescription)"
        }
    }

    /// Lays the report out on A4 pages: headings bold, everything else as written.
    @MainActor
    static func writePDF(_ markdown: String, to url: URL) throws {
        let text = NSMutableAttributedString()
        let body = NSFont.systemFont(ofSize: 10.5)
        let paragraph = NSMutableParagraphStyle()
        paragraph.paragraphSpacing = 3
        for line in markdown.components(separatedBy: "\n") {
            var string = line
            var font = body
            if line.hasPrefix("# ") { string = String(line.dropFirst(2)); font = .boldSystemFont(ofSize: 17) }
            else if line.hasPrefix("## ") { string = String(line.dropFirst(3)); font = .boldSystemFont(ofSize: 12.5) }
            else if line == "---" { string = "" }
            text.append(NSAttributedString(string: string + "\n", attributes: [.font: font, .paragraphStyle: paragraph, .foregroundColor: NSColor.black]))
        }
        let info = NSPrintInfo()
        info.paperSize = NSSize(width: 595, height: 842)
        info.topMargin = 48; info.bottomMargin = 48; info.leftMargin = 54; info.rightMargin = 54
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        let width = info.paperSize.width - info.leftMargin - info.rightMargin
        let view = NSTextView(frame: NSRect(x: 0, y: 0, width: width, height: 10))
        view.textStorage?.setAttributedString(text)
        view.isVerticallyResizable = true
        view.sizeToFit()
        let data = NSMutableData()
        let operation = NSPrintOperation.pdfOperation(with: view, inside: view.bounds, to: data, printInfo: info)
        operation.showsPrintPanel = false
        operation.showsProgressPanel = false
        guard operation.run() else { throw CocoaError(.fileWriteUnknown) }
        try (data as Data).write(to: url, options: .atomic)
    }
}

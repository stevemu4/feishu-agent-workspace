import AppKit
import WebKit

@MainActor class WorkshopFilePanels {
    func open(in window: NSWindow, parameters: WKOpenPanelParameters, completion: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.beginSheetModal(for: window) { result in completion(result == .OK ? panel.urls : nil) }
    }

    func save(in window: NSWindow, suggestedFilename: String, completion: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.title = "保存工作坊导出文件"
        let name = (suggestedFilename as NSString).lastPathComponent.replacingOccurrences(of: ":", with: "-")
        panel.nameFieldStringValue = name.isEmpty || name.hasPrefix(".") ? "工作坊导出" : name
        panel.canCreateDirectories = true
        panel.isExtensionHidden = false
        panel.beginSheetModal(for: window) { result in completion(result == .OK ? panel.url : nil) }
    }
}

// WKDownload requires a new file. Stage on the chosen volume so a failed export
// also leaves an existing user-approved replacement intact.
struct WorkshopExport {
    let destination: URL
    let directory: URL
    let replacesExistingFile: Bool
    var temporaryFile: URL { directory.appendingPathComponent("export") }

    init(destination: URL) throws {
        self.destination = destination
        let files = FileManager.default
        replacesExistingFile = files.fileExists(atPath: destination.path)
        directory = try files.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                  appropriateFor: destination, create: true)
    }

    func finish() throws {
        let files = FileManager.default
        if replacesExistingFile && files.fileExists(atPath: destination.path) {
            _ = try files.replaceItemAt(destination, withItemAt: temporaryFile)
        } else {
            try files.moveItem(at: temporaryFile, to: destination)
        }
    }

    func discardTemporaryFile() { try? FileManager.default.removeItem(at: directory) }
}

@MainActor final class WorkshopDownloads: NSObject, WKDownloadDelegate {
    private let panels: WorkshopFilePanels
    private var exports: [WKDownload: WorkshopExport] = [:]

    init(panels: WorkshopFilePanels) { self.panels = panels }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard let window = download.webView?.window ?? NSApp.keyWindow else { completionHandler(nil); return }
        panels.save(in: window, suggestedFilename: suggestedFilename) { url in
            guard let url else { completionHandler(nil); return }
            do {
                let export = try WorkshopExport(destination: url)
                self.exports[download] = export
                completionHandler(export.temporaryFile)
            } catch {
                completionHandler(nil)
                self.showFailure(error, in: window)
            }
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let export = exports.removeValue(forKey: download) else { return }
        defer { export.discardTemporaryFile() }
        do { try export.finish() }
        catch { showFailure(error, in: download.webView?.window) }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        exports.removeValue(forKey: download)?.discardTemporaryFile()
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
        showFailure(error, in: download.webView?.window)
    }

    private func showFailure(_ error: Error, in window: NSWindow?) {
        let alert = NSAlert()
        alert.messageText = "导出文件未能保存"
        alert.informativeText = error.localizedDescription
        alert.addButton(withTitle: "知道了")
        if let window = window ?? NSApp.keyWindow { alert.beginSheetModal(for: window) }
        else { alert.runModal() }
    }
}

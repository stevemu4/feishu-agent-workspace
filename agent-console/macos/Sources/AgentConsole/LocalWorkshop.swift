import Foundation

@MainActor final class LocalWorkshop {
    static let shared = LocalWorkshop()
    private var process: Process?
    private var starting: Task<Void, Error>?

    func start() async throws {
        if let starting { return try await starting.value }
        if process?.isRunning == true { return }
        let task = Task { try await launch() }
        starting = task
        defer { starting = nil }
        try await task.value
    }

    private func launch() async throws {
        let child = Process()
        let ready = Pipe()
        child.executableURL = resourceURL("demo/bin/node")
        child.arguments = [resourceURL("fixture/preview/server.mjs").path]
        child.environment = ["PREVIEW_APP":"1","WORKSHOP_PREVIEW_PORT":"47961","PATH":"/usr/bin:/bin"]
        child.standardInput = Pipe()
        child.standardOutput = ready
        child.standardError = FileHandle.nullDevice
        try child.run()
        process = child
        let timeout = Task {
            try await Task.sleep(for:.seconds(8))
            if child.isRunning { child.terminate() }
        }
        defer { timeout.cancel() }
        let announced = await Task.detached {
            var line = Data()
            while line.count < 128 {
                guard let byte = try? ready.fileHandleForReading.read(upToCount:1), !byte.isEmpty else { break }
                if byte.first == 10 { break }
                line.append(byte)
            }
            return String(decoding:line,as:UTF8.self)
        }.value
        guard child.isRunning, announced == "http://127.0.0.1:47961" else {
            stop()
            throw ConsoleError.message("本机工作坊未能启动，请检查端口 47961 后重试。")
        }
    }

    func stop() {
        if let process, process.isRunning { process.terminate() }
        process = nil
    }
}

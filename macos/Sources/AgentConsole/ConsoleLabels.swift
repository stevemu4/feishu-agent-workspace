import Foundation

enum AppIdentity {
    static let version = Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? ""
    static let title = ["Agent 操作台",version].filter { !$0.isEmpty }.joined(separator:" ")
}

enum ConsoleLabels {
    static func agent(_ id: String?) -> String {
        guard let id else { return "网关" }
        return AgentInfo.identities.first { $0.0 == id }?.1 ?? id
    }

    static func action(_ raw: String) -> String {
        let name = raw.split(separator:"/").last.map(String.init) ?? raw
        return ["generate":"生成日报", "resend":"重发日报", "summary":"生成项目汇总",
                "pause":"暂停提醒", "resume":"恢复提醒", "review":"审阅合同", "replay":"重新审阅",
                "process":"处理会议", "evaluate":"运行离线评估", "config":"更新配置",
                "restart":"重启服务"][name] ?? raw
    }

    static func phase(_ value: String?) -> String {
        guard let value else { return "" }
        return ["accepted":"已受理","forwarded":"已转发","rejected":"已拒绝",
                "completed":"已完成","failed":"失败"][value] ?? value
    }

    static func source(_ value: String) -> String {
        ["console":"操作台","manual":"手动执行","schedule":"定时触发","event":"事件触发"][value] ?? value
    }

    static func jobState(_ value: String) -> String {
        ["ok":"已完成","done":"已完成","completed":"已完成","run":"进行中","running":"进行中",
         "queued":"排队中","pending":"等待处理","warn":"待核验","failed":"失败",
         "error":"出错","cancelled":"已取消","unknown":"状态未知"][value] ?? value
    }

    static func fieldValue(_ value: String, key: String) -> String {
        switch (key,value) {
        case ("target","self"): return "本人"
        case ("target","original"): return "原接收人"
        case ("projectId","demo-project"): return "示例项目"
        default: return value
        }
    }
}

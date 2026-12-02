import Foundation

enum Value: Codable, Equatable {
 case string(String), number(Double), bool(Bool), object([String:Value]), array([Value]), null
 init(from d: Decoder) throws { let c=try d.singleValueContainer(); if c.decodeNil(){self = .null} else if let v=try? c.decode(Bool.self){self = .bool(v)} else if let v=try? c.decode(Double.self){self = .number(v)} else if let v=try? c.decode(String.self){self = .string(v)} else if let v=try? c.decode([String:Value].self){self = .object(v)} else {self = .array(try c.decode([Value].self))} }
 func encode(to e: Encoder) throws {var c=e.singleValueContainer();switch self {case .string(let v):try c.encode(v);case .number(let v):try c.encode(v);case .bool(let v):try c.encode(v);case .object(let v):try c.encode(v);case .array(let v):try c.encode(v);case .null:try c.encodeNil()}}
 var text:String {switch self {case .string(let s):return s;case .number(let n):return Int(exactly:n).map(String.init) ?? String(n);case .bool(let b):return b ? "true":"false";default:return ""}}
 var object:[String:Value]{if case .object(let o)=self{return o};return [:]}
 var array:[Value]{if case .array(let a)=self{return a};return []}
 var flag:Bool {if case .bool(let b)=self{return b};return false}
 subscript(_ key:String)->Value {object[key] ?? .null}
 static func int(_ n:Int)->Value{.number(Double(n))}
}
struct ListResponse<T:Decodable>:Decodable {let items:[T]}
struct Automation:Decodable,Identifiable {let id:String;let name:String;let trigger:String;let condition:String;let model:String?;let todayCount:Int?;let state:String}
struct AgentInfo:Decodable,Identifiable {
 let id:String;let name:String;let machine:String;let unit:String;let state:String;let headline:String;let detail:String
 let connection:String;let reachable:Bool;let canRestart:Bool;let automations:[Automation]
 let todayCompleted:Int?;let consoleCompletedToday:Int?;let pending:Int?;let model:String?;let uptimeSeconds:Double?;let systemd:[String:String]?
 var completed:Int? {guard let n=todayCompleted else{return nil};let (total,overflow)=max(0,n).addingReportingOverflow(max(0,consoleCompletedToday ?? 0));return overflow ? nil:total}
 var statusLabel:String {switch state{case "run":return "运行中";case "warn":return "需留意";case "off":return "离线";case "ok":return "待命";default:return "待核验"}}
 static let identities:[(String,String,String)]=[("consumer","消费日报","daily"),("project","项目管理","project"),("contract","合同审阅","contract"),("meeting","会议纪要","meeting")]
 static func unavailable(_ i:(String,String,String))->AgentInfo{AgentInfo(id:i.0,name:i.1,machine:i.2,unit:"—",state:"unknown",headline:"—",detail:"连接后显示实时状态",connection:"unknown",reachable:false,canRestart:false,automations:[],todayCompleted:nil,consoleCompletedToday:nil,pending:nil,model:nil,uptimeSeconds:nil,systemd:nil)}
}
struct Overview:Decodable {let version:Int;let demo:Bool;let observedAt:String;let agents:[AgentInfo];let server:Value;let stats:Value}
struct WebSnapshot:Decodable {let version:Int;let observedAt:String;let projects:[WebProject]}
struct WebProject:Decodable,Identifiable {
 let id:String;let name:String;let url:String;let host:String;let state:String;let observedAt:String;let headline:String;let scope:String
 let checks:[WebCheck];let tasks:[WebEvent];let events:[WebEvent]
}
struct WebCheck:Decodable {let name:String;let value:String}
struct WebEvent:Decodable,Identifiable {let id:String;let title:String;let state:String;let at:String?;let detail:String}
struct ActionDefinition:Decodable,Identifiable {var id:String{name};let name:String;let label:String;let preview:Bool;let requiresConfirmation:Bool;let description:String?;let schema:Value;let acceptsFile:Bool?;let available:Bool?;let unavailableReason:String?}
struct Job:Decodable,Identifiable {let id:String;let agentId:String?;let action:String?;let title:String;let source:String;let preview:Bool?;let state:String;let createdAt:String;let finishedAt:String?;let error:String?;let steps:[Step]?}
struct Step:Decodable {let name:String;let detail:String;let state:String}
struct AuditRow:Decodable,Identifiable {var id:String{[at,requestId ?? "",agentId ?? "",action,phase ?? ""].joined(separator:"|")};let at:String;let actor:String?;let agentId:String?;let action:String;let requestId:String?;let phase:String?;let status:Int?}
struct Acceptance:Decodable {let jobId:String;let state:String}
struct LogResponse:Decodable {let text:String;let redacted:Bool}

extension Value {
    static func fieldInput(_ raw: String, schema: Value) -> Value {
        guard schema["type"].text == "integer", let integer = Int(raw),
              let exact = Double(exactly: integer) else { return .string(raw) }
        return .number(exact)
    }

    func isValidField(_ schema: Value) -> Bool {
        if case .array(let choices) = schema["enum"], !choices.contains(self) { return false }
        if schema["type"].text == "integer" {
            guard case .number(let n) = self, Int(exactly: n) != nil else { return false }
            if case .number(let minimum) = schema["minimum"], n < minimum { return false }
            if case .number(let maximum) = schema["maximum"], n > maximum { return false }
        }
        if case .string(let pattern) = schema["pattern"], text.range(of: pattern, options: .regularExpression) == nil { return false }
        return true
    }
}

enum ConsoleDates {
    private static let seconds = ISO8601DateFormatter()
    private static let fractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    static let formats: [String: DateFormatter] = Dictionary(uniqueKeysWithValues:
        ["MM-dd HH:mm:ss", "HH:mm:ss", "MM/dd EEE"].map { pattern in
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "zh_CN")
            formatter.timeZone = TimeZone(identifier: "Asia/Shanghai")
            formatter.dateFormat = pattern
            return (pattern, formatter)
        }
    )

    static func display(_ raw: String) -> String? {
        guard let date = fractional.date(from: raw) ?? seconds.date(from: raw) else { return nil }
        return beijing(date, "MM-dd HH:mm:ss")
    }
}

func beijing(_ date: Date, _ format: String) -> String { ConsoleDates.formats[format]?.string(from: date) ?? "" }
func timeText(_ raw: String) -> String { ConsoleDates.display(raw) ?? raw }

import Foundation
import SwiftUI
import WebKit

private final class NoPublicRedirects:NSObject,URLSessionTaskDelegate,@unchecked Sendable {
 func urlSession(_ session:URLSession,task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,newRequest request:URLRequest,completionHandler:@escaping(URLRequest?)->Void){completionHandler(nil)}
}
@MainActor enum PublicAccess {
 static let origin="https://monitor.example.invalid"
 private static let redirects=NoPublicRedirects()
 private static let session:URLSession={let c=URLSessionConfiguration.ephemeral;c.urlCache=nil;c.httpCookieStorage=nil;c.httpShouldSetCookies=false;c.timeoutIntervalForRequest=12;return URLSession(configuration:c,delegate:redirects,delegateQueue:nil)}()
 static func cookie() async ->HTTPCookie? {
  let cookies=await WKWebsiteDataStore.default().httpCookieStore.allCookies()
  return cookies.first{$0.name=="agent_monitor_session" && $0.domain=="monitor.example.invalid" && $0.isSecure && ($0.expiresDate ?? .distantPast)>Date()}
 }
 static func signOut() async {for c in await WKWebsiteDataStore.default().httpCookieStore.allCookies() where c.domain=="monitor.example.invalid" {await WKWebsiteDataStore.default().httpCookieStore.deleteCookie(c)}}
 static func request(_ route:String) async throws ->(Data,Int){
  guard route.hasPrefix("/"),!route.contains(".."),!route.contains("%"),!route.contains("\\"),let url=URL(string:origin+"/api/console"+route),url.host=="monitor.example.invalid" else{throw ConsoleError.message("不支持的只读请求")}
  guard let c=await cookie() else{throw ConsoleError.http(401,"请登录监控站")}
  var request=URLRequest(url:url);request.cachePolicy = .reloadIgnoringLocalCacheData;request.setValue("agent_monitor_session="+c.value,forHTTPHeaderField:"Cookie")
  let (bytes,response)=try await session.data(for:request)
  guard let response=response as? HTTPURLResponse,bytes.count<=4*1024*1024 else{throw ConsoleError.message("只读服务响应异常")}
  return (bytes,response.statusCode)
 }
}
struct MonitorLogin:View {
 @EnvironmentObject var model:ConsoleModel
 var body:some View {VStack(spacing:12){HStack{Text("登录监控站").font(sans(22,.bold));Spacer();Button("关闭"){model.publicLogin=false}.buttonStyle(InstrumentButton())};Text("使用现有监控站账号。登录状态保留至到期，日常查看无需公司 VPN。").font(sans(13)).foregroundStyle(Palette.muted);MonitorLoginWeb{Task{await model.connectPublic();if model.connected{model.publicLogin=false;model.settings=false}}}}.padding(20).frame(width:720,height:650).background(Palette.body).onChange(of:model.connected){_,connected in if connected && model.publicMode {model.publicLogin=false;model.settings=false}}}
}
private struct MonitorLoginWeb:NSViewRepresentable {
 let signedIn:()->Void
 func makeCoordinator()->Coordinator{Coordinator(signedIn)}
 func makeNSView(context:Context)->WKWebView{let config=WKWebViewConfiguration();config.websiteDataStore = .default();let web=WKWebView(frame:.zero,configuration:config);web.navigationDelegate=context.coordinator;web.load(URLRequest(url:URL(string:PublicAccess.origin+"/login")!));return web}
 func updateNSView(_ view:WKWebView,context:Context){}
 final class Coordinator:NSObject,WKNavigationDelegate {
  let signedIn:()->Void
  init(_ action:@escaping()->Void){signedIn=action}
  func webView(_ webView:WKWebView,decidePolicyFor navigationAction:WKNavigationAction,decisionHandler:@escaping(WKNavigationActionPolicy)->Void){let u=navigationAction.request.url;decisionHandler(u?.scheme=="https" && u?.host=="monitor.example.invalid" ? .allow:.cancel)}
  func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!){if let url=webView.url,url.host=="monitor.example.invalid",!url.path.hasPrefix("/login"){signedIn()}}
 }
}

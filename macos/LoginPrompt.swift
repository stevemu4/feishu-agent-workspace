import AppKit
final class LoginDelegate: NSObject, NSApplicationDelegate, NSTextFieldDelegate {
 var submitButton: NSButton?
 func controlTextDidChange(_ notification: Notification) {
  submitButton?.isEnabled = !((notification.object as? NSTextField)?.stringValue ?? "").isEmpty
 }
 func applicationDidFinishLaunching(_ notification: Notification) {
  DispatchQueue.main.async {
   let alert = NSAlert()
   alert.messageText = "JumpServer 身份验证"
   let prompt = CommandLine.arguments.dropFirst().joined(separator: " ").prefix(500)
   alert.informativeText = "请输入对应密码或验证码，仅用于本次连接，不保存。\n\n" + prompt
   let input = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 360, height: 24))
   alert.accessoryView = input
   alert.addButton(withTitle: "连接")
   alert.addButton(withTitle: "取消")
   self.submitButton = alert.buttons[0]
   self.submitButton?.isEnabled = false
   input.delegate = self
   alert.window.initialFirstResponder = input
   let parent = getppid()
   let started = Date()
   let timer = Timer(timeInterval: 1, repeats: true) { _ in
    if getppid() != parent || Date().timeIntervalSince(started) > 170 { NSApp.abortModal() }
   }
   RunLoop.main.add(timer, forMode: .modalPanel)
   NSApp.activate(ignoringOtherApps: true)
   alert.window.makeKeyAndOrderFront(nil)
   alert.window.makeFirstResponder(input)
   let result = alert.runModal()
   timer.invalidate()
   if result == .alertFirstButtonReturn {
    FileHandle.standardOutput.write(Data((input.stringValue + "\n").utf8))
    exit(0)
   }
   exit(1)
  }
 }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let menu = NSMenu()
let editItem = NSMenuItem(title: "编辑", action: nil, keyEquivalent: "")
let editMenu = NSMenu(title: "编辑")
editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
editItem.submenu = editMenu
menu.addItem(editItem)
app.mainMenu = menu
let delegate = LoginDelegate()
app.delegate = delegate
app.run()

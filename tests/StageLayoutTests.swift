import Foundation
import CoreGraphics
@main struct StageLayoutTests {
 @MainActor static func main() throws {
  let suite="cn.linlee.stage-test."+UUID().uuidString
  let defaults=UserDefaults(suiteName:suite)!
  defer{defaults.removePersistentDomain(forName:suite)}
  func check(_ yes:Bool,_ message:String) throws {if !yes{throw NSError(domain:message,code:1)}}
  let layout=StageLayout(defaults:defaults)
  try check(StageCard.all.count==10,"all Agent, automation, and website cards included")
  let original=layout.position("agent-consumer")
  layout.move("agent-consumer",to:CGPoint(x:800,y:160));layout.save()
  let reloaded=StageLayout(defaults:defaults)
  try check(reloaded.position("agent-consumer")==CGPoint(x:800,y:160),"position persists after relaunch")
  try check(reloaded.position("web-workshop")==StageCard.spec("web-workshop").origin,"moving one card leaves others unchanged")
  layout.move("web-auspex",to:CGPoint(x:-500,y:3000))
  let bounded=layout.frame("web-auspex")
  try check(bounded.minX>=12 && bounded.maxY<=952,"off-canvas drops stay retrievable")
  layout.locked=true
  layout.move("agent-consumer",to:CGPoint(x:100,y:200))
  try check(layout.position("agent-consumer")==CGPoint(x:800,y:160),"locked layout does not move")
  try check(StageLayout(defaults:defaults).locked,"lock persists")
  layout.raise("web-auspex")
  try check(layout.depth("web-auspex")>layout.depth("agent-consumer"),"dragged card comes to front")
  layout.save();let stacked=StageLayout(defaults:defaults)
  try check(stacked.depth("web-auspex")>stacked.depth("agent-consumer"),"stacking order persists")
  layout.reset()
  try check(StageLayout(defaults:defaults).position("agent-consumer")==original,"reset persists defaults")
  defaults.set(Data("not json".utf8),forKey:"console.stage.positions.v1")
  try check(StageLayout(defaults:defaults).position("agent-consumer")==original,"corrupt storage falls back safely")
  print("PASS: 10 cards, persisted positions, isolated movement, bounds, locked movement, lock persistence, stacking, reset, corrupt storage")
 }
}

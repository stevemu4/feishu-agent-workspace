import Foundation
import CoreGraphics
import Combine

struct StageCard: Identifiable {
 let id:String
 let origin:CGPoint
 let size:CGSize
 static let agents=["consumer","project","contract","meeting"]
 static let all:[StageCard] = agents.enumerated().flatMap { i,id in
  [StageCard(id:"trigger-"+id,origin:CGPoint(x:40,y:[120.0,284,476,612][i]),size:CGSize(width:540,height:[150.0,178,122,122][i])),
   StageCard(id:"agent-"+id,origin:CGPoint(x:1104,y:Double(88+214*i)),size:CGSize(width:456,height:202))]
 } + [StageCard(id:"web-auspex",origin:CGPoint(x:40,y:756),size:CGSize(width:512,height:188)),StageCard(id:"web-workshop",origin:CGPoint(x:572,y:756),size:CGSize(width:512,height:188))]
 static func spec(_ id:String)->StageCard {all.first{$0.id==id}!}
}

@MainActor final class StageLayout:ObservableObject {
 private struct Point:Codable {let x:Double;let y:Double}
 private let defaults:UserDefaults
 private let key="console.stage.positions.v1"
 @Published private(set) var positions:[String:CGPoint]=[:]
 @Published private(set) var order:[String]=StageCard.all.map(\.id)
 @Published var locked:Bool {didSet{defaults.set(locked,forKey:"console.stage.locked")}}
 init(defaults:UserDefaults = .standard){
  self.defaults=defaults;locked=defaults.bool(forKey:"console.stage.locked")
  if let savedOrder=defaults.stringArray(forKey:"console.stage.order.v1"),savedOrder.count==StageCard.all.count,Set(savedOrder)==Set(StageCard.all.map(\.id)){order=savedOrder}
  if let bytes=defaults.data(forKey:key),let saved=try? JSONDecoder().decode([String:Point].self,from:bytes){
   for card in StageCard.all {if let p=saved[card.id],p.x.isFinite,p.y.isFinite{positions[card.id]=Self.clamp(CGPoint(x:p.x,y:p.y),card)}}
  }
 }
 func position(_ id:String)->CGPoint {positions[id] ?? StageCard.spec(id).origin}
 func frame(_ id:String)->CGRect {CGRect(origin:position(id),size:StageCard.spec(id).size)}
 func raise(_ id:String){guard order.last != id else{return};order.removeAll{$0==id};order.append(id);defaults.set(order,forKey:"console.stage.order.v1")}
 func depth(_ id:String)->Double {Double(order.firstIndex(of:id) ?? 0)+10}
 func move(_ id:String,to point:CGPoint){guard !locked,point.x.isFinite,point.y.isFinite else{return};positions[id]=Self.clamp(point,StageCard.spec(id))}
 func save(){defaults.set(order,forKey:"console.stage.order.v1");let values=positions.mapValues{Point(x:$0.x,y:$0.y)};if let data=try? JSONEncoder().encode(values){defaults.set(data,forKey:key)}}
 func reset(){positions=[:];order=StageCard.all.map(\.id);defaults.removeObject(forKey:key);defaults.removeObject(forKey:"console.stage.order.v1")}
 private static func clamp(_ p:CGPoint,_ card:StageCard)->CGPoint {CGPoint(x:min(max(12,p.x),1588-card.size.width),y:min(max(88,p.y),952-card.size.height))}
}

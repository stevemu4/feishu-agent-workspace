import { test } from "node:test";
import assert from "node:assert/strict";
import { openBitableEditPermission } from "../src/feishu/bitableTemplate.ts";

function mockDrive(options: {publicAt?:number; grantCode?: number; wrongGroup?:boolean; inherited?:"external"|"other"|"target"; unavailable?:boolean}={}) {
  const calls:string[]=[];
  let checks=0;
  const drive:NonNullable<Parameters<typeof openBitableEditPermission>[2]>={
    permissionPublic:{async get(){
      calls.push("policy");
      if(options.unavailable)throw new Error("offline");
      return {code:0,data:{permission_public:{
        link_share_entity: ++checks===options.publicAt?"anyone_editable":"closed",
        external_access:false,invite_external:false
      }}};
    }},
    permissionMember:{
      async create(req){
        calls.push("grant");
        assert.deepEqual(req?.data,{member_type:"openchat", member_id:"oc_target", perm:"edit",type:"chat"});
        return {code:options.grantCode??0};
      },
      async list(){
        if (!calls.includes("grant")) {
          calls.push("inheritance");
          const kind = options.inherited;
          return {code:0,data:{items:kind ? [{
            member_type:"openchat",member_id:kind==="other"?"oc_else":"oc_target",
            perm:"edit",external_label:kind==="external"
          }] : []}};
        }
        calls.push("verify");
        return {code:0,data:{items:[{member_type:"openchat", member_id:options.wrongGroup?"oc_other":"oc_target",perm:"edit"}]}};
      }
    }
  };
  return {drive,calls};
}
test("a copied table grants only the current chat, then checks effective permissions",async()=>{
  const {drive,calls}=mockDrive();
  assert.equal((await openBitableEditPermission("copy","oc_target",drive)).ok,true);
  assert.deepEqual(calls,["policy","inheritance","grant","verify","policy"]);
});
test("no grant on inherited broad links, unknown access or missing chat",async()=>{
  for(const options of [{publicAt:1},{unavailable:true}]){
    const {drive,calls}=mockDrive(options);
    assert.equal((await openBitableEditPermission("copy","oc_target",drive)).ok,false);
    assert.equal((await openBitableEditPermission("copy",undefined,drive)).ok,false);
    assert.deepEqual(calls,["policy"]);
  }
});
test("grant rejection, collaborator mismatch and changed public access are not reported as success",async()=>{
  for(const options of [{grantCode:100},{wrongGroup:true},{publicAt:2}]){
    const {drive}=mockDrive(options);
    const result=await openBitableEditPermission("copy","oc_target",drive);
    assert.equal(result.ok,false);assert.ok(result.warning);
  }
});
test("unapproved inherited collaborators block grants and an exact existing grant is not repeated", async () => {
  for (const inherited of ["external","other","target"] as const) {
    const {drive,calls} = mockDrive({inherited});
    const result = await openBitableEditPermission("copy","oc_target",drive);
    assert.equal(result.ok, inherited==="target");
    assert.deepEqual(calls, inherited==="target" ? ["policy","inheritance","policy"] : ["policy","inheritance"]);
  }
});

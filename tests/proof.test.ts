import assert from "node:assert/strict";
import { test } from "node:test";
import { policy } from "../src/corpus/records.js";
import { canonical } from "../src/review/archive.js";
import { audit, checkValue, confirm, prove, readGrant, readProof, readScope } from "../src/review/proof.js";
import { sha } from "../src/stream/sequence.js";
import { cite, fold, original, retire, rule, work } from "./sample.js";

const period = {first:2020,last:2024};

function corpus() {
  return [
    original("east",fold("East","P1",10,[
      work("Alpha","Sky"),work("Side","Math"),
      cite("AM1","Alpha","Mid1"),cite("AM1b","Alpha","Mid1"),
      cite("AS","Alpha","Side"),cite("SO","Side","Omega"),
    ])),
    original("west",fold("West","P2",12,[
      work("Mid1","Math",{affiliations:["West"]}),work("Omega","Math",{affiliations:["West"]}),
      cite("M1M2","Mid1","Mid2"),cite("M1O","Mid1","Omega"),
    ])),
    original("north",fold("North","P3",14,[
      work("Mid2","Sky",{affiliations:["North"]}),cite("M2O","Mid2","Omega"),
    ])),
  ];
}

const grantDoc = {
  panel:"Panel",issue:"G1",fields:["Sky","Math"],open:0,close:40,
  from:"Alpha",to:"Omega",depth:3,segments:["AM1","M1M2","M2O"],
};
const scopeDoc = {fields:["Sky","Math"],open:0,close:40,from:"Alpha",to:"Omega",depth:3};
const RESTRICTED = ["Mid1","Mid2","Side","AM1","AM1b","AS","SO","M1M2","M1O","M2O",
  "West","North","affiliations","title","研究"];

function issued(overrides: Record<string,unknown> = {}, files = corpus(), cutoff = 25) {
  const outcome = prove(rule,files,period,cutoff,{...grantDoc,...overrides});
  assert.equal(outcome.decision,"issued");
  assert.ok(outcome.proof);
  return outcome;
}

test("grant acceptance validates the declared scope, window and segments", ()=>{
  const check = checkValue(readGrant(grantDoc),policy(rule));
  assert.match(check,/^[a-f0-9]{64}$/);
  const reordered = {...grantDoc,fields:["Math","Sky"],segments:["M2O","AM1","M1M2"]};
  assert.equal(checkValue(readGrant(reordered),policy(rule)),check);
  assert.notEqual(checkValue(readGrant({...grantDoc,depth:2}),policy(rule)),check);
  assert.notEqual(checkValue(readGrant({...grantDoc,segments:["AM1"]}),policy(rule)),check);
  assert.throws(()=>readGrant({...grantDoc,to:"Alpha"}),/endpoints must differ/);
  assert.throws(()=>readGrant({...grantDoc,depth:0}),/outside the supported range/);
  assert.throws(()=>readGrant({...grantDoc,depth:13}),/outside the supported range/);
  assert.throws(()=>readGrant({...grantDoc,open:9,close:8}),/outside the supported range/);
  assert.throws(()=>readGrant({...grantDoc,fields:["Sky","Sky"]}),/duplicate/);
  assert.throws(()=>readGrant({...grantDoc,segments:["AM1","AM1"]}),/duplicate/);
  assert.throws(()=>readGrant({...grantDoc,extra:1}),/does not recognize/);
  assert.throws(()=>checkValue(readGrant({...grantDoc,fields:["Nope"]}),policy(rule)),/outside the policy/);
});

test("a bounded proof attests the chain without exposing restricted nodes", ()=>{
  const {check,proof} = issued();
  assert.equal(proof!.body.depth,3);
  assert.equal(proof!.body.limit,3);
  assert.equal(proof!.body.chain.length,3);
  assert.deepEqual(proof!.body.fields,["Math","Sky"]);
  assert.deepEqual(proof!.body.from,{id:"Alpha",version:1,field:"Sky"});
  assert.deepEqual(proof!.body.to,{id:"Omega",version:1,field:"Math"});
  assert.equal(proof!.body.minute,25);
  assert.equal(proof!.body.check,check);
  const text = JSON.stringify(proof);
  for (const banned of RESTRICTED) assert.ok(!text.includes(banned),"leaked "+banned);
  assert.deepEqual(confirm(proof,check,scopeDoc),{valid:true});
});

test("path selection is the deterministic shortest among authorized segments", ()=>{
  const first = issued();
  const again = issued({},corpus().reverse());
  assert.equal(again.proof!.seal,first.proof!.seal);
  const direct = issued({segments:["AM1","M1M2","M2O","M1O"]});
  assert.equal(direct.proof!.body.depth,2);
  const viaMirror = issued({segments:["AM1b","M1M2","M2O"]});
  assert.equal(viaMirror.proof!.body.depth,3);
  assert.equal(viaMirror.proof!.body.chain.length,first.proof!.body.chain.length);
  assert.notEqual(viaMirror.check,first.check);
});

test("unprovable outcomes stay generic and never name restricted nodes", ()=>{
  const cases = [
    {...grantDoc,depth:2},
    {...grantDoc,segments:["AM1"]},
    {...grantDoc,fields:["Sky"]},
    {...grantDoc,to:"Gone"},
    {...grantDoc,close:12},
  ];
  for (const doc of cases) {
    const outcome = prove(rule,corpus(),period,25,doc);
    assert.equal(outcome.decision,"unprovable");
    assert.equal(outcome.proof,undefined);
    const text = JSON.stringify(outcome);
    for (const banned of RESTRICTED) assert.ok(!text.includes(banned),"leaked "+banned);
  }
  assert.throws(()=>prove(rule,corpus(),period,5,{...grantDoc,open:10}),/opens after/);
});

test("a retired intermediate forces renewal through a legal alternative or withdrawal", ()=>{
  const broad = {...grantDoc,segments:["AM1","M1O","AS","SO"]};
  const first = prove(rule,corpus(),period,25,broad);
  assert.equal(first.decision,"issued");
  assert.equal(first.proof!.body.depth,2);
  const retired = [...corpus(),original("late",fold("West","R1",30,[retire("Mid1","work",2)]))];
  const renewed = prove(rule,retired,period,35,broad,first.proof);
  assert.equal(renewed.decision,"renewed");
  assert.equal(renewed.proof!.body.depth,2);
  assert.equal(renewed.check,first.check);
  assert.notEqual(renewed.proof!.seal,first.proof!.seal);
  assert.equal(audit(rule,retired,broad,renewed.proof).verified,true);
  assert.deepEqual(confirm(renewed.proof,first.check,scopeDoc),{valid:true});
  const narrow = {...grantDoc,segments:["AM1","M1O"]};
  const before = prove(rule,corpus(),period,25,narrow);
  assert.equal(before.decision,"issued");
  const withdrawn = prove(rule,retired,period,35,narrow,before.proof);
  assert.equal(withdrawn.decision,"withdrawn");
  assert.equal(withdrawn.proof,undefined);
  const text = JSON.stringify(withdrawn);
  for (const banned of RESTRICTED) assert.ok(!text.includes(banned),"leaked "+banned);
  assert.equal(audit(rule,retired,narrow,before.proof).verified,true);
});

test("endpoint versions bind each proof while older issues still verify", ()=>{
  const revised = [...corpus(),original("rev",fold("East","V2",20,[
    work("Alpha","Sky",{version:2,title:"Alpha 修订版"}),
  ]))];
  const before = prove(rule,revised,period,15,grantDoc);
  assert.equal(before.proof!.body.from.version,1);
  const after = prove(rule,revised,period,25,grantDoc,before.proof);
  assert.equal(after.decision,"renewed");
  assert.equal(after.proof!.body.from.version,2);
  assert.notEqual(after.proof!.seal,before.proof!.seal);
  assert.equal(audit(rule,revised,grantDoc,before.proof).verified,true);
  assert.equal(audit(rule,revised,grantDoc,after.proof).verified,true);
  const pinned = {...scopeDoc,fromVersion:2};
  assert.deepEqual(confirm(after.proof,after.check,pinned),{valid:true});
  assert.deepEqual(confirm(before.proof,before.check,pinned),{valid:false,reason:"version"});
  const reaffirmed = prove(rule,corpus(),period,25,grantDoc,issued().proof);
  assert.equal(reaffirmed.decision,"reaffirmed");
  const foreign = issued({issue:"G2",segments:["AM1","M1M2","M2O","M1O"]});
  assert.throws(()=>prove(rule,corpus(),period,25,grantDoc,foreign.proof),/different grant/);
});

test("audit replays the recorded minute and flags swapped or stale evidence", ()=>{
  const {check,proof} = issued();
  assert.deepEqual(audit(rule,corpus(),grantDoc,proof),{
    verified:true,difference:null,expected:proof!.seal,actual:proof!.seal,
  });
  const broken = structuredClone(proof!);
  broken.body.chain[0] = broken.body.chain[1];
  assert.equal(audit(rule,corpus(),grantDoc,broken).difference,"seal");
  const other = {...grantDoc,issue:"G2"};
  const mismatched = audit(rule,corpus(),other,proof);
  assert.equal(mismatched.verified,false);
  assert.equal(mismatched.difference,"check");
  assert.equal(mismatched.expected,checkValue(readGrant(other),policy(rule)));
  assert.equal(mismatched.actual,check);
  const late = {...grantDoc,close:20};
  assert.equal(audit(rule,corpus(),late,proof).difference,"check");
  const shifted = structuredClone(proof!);
  shifted.body.minute = 41;
  shifted.seal = sha(canonical(shifted.body));
  assert.equal(audit(rule,corpus(),grantDoc,shifted).difference,"window");
  const resealed = structuredClone(proof!);
  resealed.body.minute = 24;
  assert.equal(audit(rule,corpus(),grantDoc,resealed).difference,"seal");
});

test("the receiver detects another scope or another endpoint version", ()=>{
  const {check,proof} = issued();
  assert.deepEqual(confirm(proof,"0".repeat(64),scopeDoc),{valid:false,reason:"check"});
  assert.deepEqual(confirm(proof,check,{...scopeDoc,fields:["Math"]}),
    {valid:false,reason:"fields"});
  assert.deepEqual(confirm(proof,check,{...scopeDoc,depth:2}),
    {valid:false,reason:"depth"});
  assert.deepEqual(confirm(proof,check,{...scopeDoc,to:"Side"}),
    {valid:false,reason:"endpoints"});
  assert.deepEqual(confirm(proof,check,{...scopeDoc,close:20}),
    {valid:false,reason:"window"});
  const forged = structuredClone(proof!);
  forged.body.depth = 2;
  assert.deepEqual(confirm(forged,check,scopeDoc),{valid:false,reason:"seal"});
  const other = issued({issue:"G2",segments:["AM1","M1M2","M2O","M1O"]});
  assert.deepEqual(confirm(other.proof,check,scopeDoc),{valid:false,reason:"check"});
  assert.throws(()=>confirm(proof,"not-a-hash",scopeDoc),/invalid SHA-256/);
  assert.throws(()=>readScope({...scopeDoc,from:"Side",to:"Side"}),/endpoints must differ/);
});

test("proof documents are structurally validated before any check runs", ()=>{
  const {proof} = issued();
  assert.throws(()=>readProof({body:{...proof!.body,schema:2},seal:proof!.seal}),/schema 1/);
  assert.throws(()=>readProof({body:proof!.body,seal:"f".repeat(64)}),/seal differs/);
  assert.throws(()=>readProof({body:{...proof!.body,extra:1},seal:proof!.seal}),/does not recognize/);
  const shallow = structuredClone(proof!);
  shallow.body.chain = shallow.body.chain.slice(1);
  assert.throws(()=>readProof(shallow),/does not match its depth/);
  assert.deepEqual(readProof(JSON.parse(JSON.stringify(proof))).body,proof!.body);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { parse, type FileResult } from "../src/stream/folds.js";
import { replay } from "../src/corpus/replay.js";
import { chunk, fold, rule } from "./sample.js";
import { readGrant, type Grant } from "../src/review/grant.js";
import { attestView,checkProof,commit,findPath,issueAttestation,reapply } from "../src/review/attest.js";
import { buildTimeline } from "../src/corpus/timeline.js";
import { canonical } from "../src/review/archive.js";
import { sha } from "../src/stream/sequence.js";
import type { Policy } from "../src/corpus/records.js";

function w(id:string,field:string,_minute:number,extra:Record<string,unknown>={}) {
  return {kind:"work",id,field,year:2024,version:1,
    title:"受限稿件 "+id+" 内部题名",affiliations:["West","North"],...extra};
}
function c(id:string,from:string,to:string) {
  return {kind:"cite",id,from,to,version:1,evidence:"内部合作证据 "+id};
}
function r(id:string,target:"work"|"cite",version=2) {
  return {kind:"retire",id,target,version,note:"撤回 "+id};
}

function corpusBuffers(extra:Buffer[]=[]): Buffer[] {
  const east=fold("East","Genesis",10,[
    w("P","Math",10,{affiliations:["East"],title:"公开端点 P"}),
    w("Q","Math",10,{affiliations:["East"],title:"公开端点 Q"}),
  ]);
  const west=fold("West","Restricted",10,[
    w("N1","Sky",10),w("N2","Sky",10),
  ]);
  const eastLinks=fold("East","Links",12,[
    c("cP1","P","N1"),c("cP2","P","N2"),
  ]);
  const westLinks=fold("West","Links",13,[
    c("c12","N1","N2"),c("c2Q","N2","Q"),
  ]);
  const late=fold("West","Late",40,[
    w("N3","Math",40),c("c13","N1","N3"),c("c3Q","N3","Q"),
  ]);
  return [east,west,eastLinks,westLinks,...extra,late];
}

function corpus(extra:Buffer[]=[]): FileResult[] {
  return corpusBuffers(extra).map((bytes,index)=>parse("src"+index,chunk(bytes,7)));
}

const twoHop:Grant=readGrant({
  id:"G1",ledger:"Synthetic",cutoff:60,validFrom:10,validTo:30,
  from:"P",to:"Q",maxHops:2,declassify:[],
  hops:[
    {fields:["Sky"],from:10,through:20},
    {fields:["Math","Sky"],from:20,through:30},
  ],
});

test("a restricted multi-hop path is sealed without exposing intermediate identifiers", ()=>{
  const files=corpus();
  const view=attestView(rule,files,60);
  const found=findPath(view,twoHop);
  assert.ok(found);
  assert.deepEqual(found!.chain,["P","N2","Q"]);
  const envelope=issueAttestation(view,twoHop,"ProofOne");
  assert.equal(envelope.body.decision,"granted");
  if (envelope.body.decision!=="granted") throw new Error("expected a granted proof");
  const text=canonical(envelope.body);
  for (const secret of ["N1","N2","N3","cP1","c12","c2Q","cP2","West","North",
    "西岸研究所","北侧工作组","内部题名","内部合作证据"]) {
    assert.ok(!text.includes(secret),"proof leaks "+secret);
  }
  assert.deepEqual(envelope.body.hops.map(h=>[h.field,h.minute]),[["Sky",12],["Math",20]]);
  assert.equal(envelope.body.hops[0].source,"P");
  assert.equal(envelope.body.hops[1].target,"Q");
  assert.match(envelope.body.hops[0].target,/^[0-9a-f]{64}$/);
  assert.equal(envelope.checksum,sha(canonical(envelope.body)));
  const verdict=checkProof(envelope,view,twoHop,envelope.checksum);
  assert.equal(verdict.valid,true);
  assert.equal(verdict.matched,true);
  assert.equal(verdict.length,2);
  assert.deepEqual(verdict.problems,[]);
});

test("declassification only reveals works explicitly named in the grant", ()=>{
  const grant=readGrant({...twoHop,id:"G2",declassify:["N2"]});
  const view=attestView(rule,corpus(),60);
  const envelope=issueAttestation(view,grant,"ProofTwo");
  if (envelope.body.decision!=="granted") throw new Error("expected a granted proof");
  assert.deepEqual(envelope.body.declassify,["N2"]);
  const text=canonical(envelope.body);
  assert.ok(text.includes("N2"));
  for (const secret of ["N1","N3","cP2","West","North"]) assert.ok(!text.includes(secret));
  assert.equal(checkProof(envelope,view,grant,null).valid,true);
});

test("field and length limits refuse paths that leave the authorized domain", ()=>{
  const files=corpus();
  const narrow=readGrant({...twoHop,id:"G3",hops:[
    {fields:["Math"],from:10,through:20},{fields:["Math"],from:20,through:30},
  ]});
  const blocked=issueAttestation(attestView(rule,files,60),narrow,"Blocked");
  assert.equal(blocked.body.decision,"unavailable");
  assert.deepEqual(Object.keys(blocked.body).sort(),
    ["schema","kind","decision","proofId","grantId","ledger","cutoff","validFrom","validTo"].sort());
  assert.ok(!("hops" in blocked.body));
  const oneHop=readGrant({...twoHop,id:"G4",maxHops:1,hops:[{fields:["Sky"],from:10,through:30}]});
  assert.equal(issueAttestation(attestView(rule,files,60),oneHop,"Short").body.decision,"unavailable");
});

test("a segment must have been valid inside its own window at the time", ()=>{
  const files=corpus();
  const beforeLinks=readGrant({...twoHop,id:"G5",hops:[
    {fields:["Sky"],from:10,through:11},{fields:["Math"],from:10,through:11},
  ]});
  assert.equal(issueAttestation(attestView(rule,files,60),beforeLinks,"Early").body.decision,"unavailable");
  const afterLate=readGrant({...twoHop,id:"G6",validFrom:42,validTo:60,maxHops:3,hops:[
    {fields:["Sky","Math"],from:42,through:50},
    {fields:["Sky","Math"],from:42,through:50},
    {fields:["Math"],from:42,through:50},
  ]});
  const view=attestView(rule,files,60);
  const alternate=issueAttestation(view,afterLate,"Later");
  assert.equal(alternate.body.decision,"granted");
  if (alternate.body.decision!=="granted") throw new Error("expected the late path");
  assert.deepEqual(alternate.body.hops.map(h=>[h.field,h.minute]),
    [["Sky",42],["Sky",42],["Math",42]]);
});

test("retiring an intermediate work revokes an earlier proof and a legal alternative renews separately", ()=>{
  const files=corpus();
  const view=attestView(rule,files,60);
  const first=issueAttestation(view,twoHop,"First");
  const retireN2=fold("West","Retire",50,[r("N2","work")]);
  const view2=attestView(rule,corpus([retireN2]),60);
  const gone=reapply(view2,twoHop,"Second",first);
  assert.equal(gone.decision,"revoked");
  assert.equal(gone.envelope.body.decision,"unavailable");
  assert.equal(checkProof(first,view2,twoHop,first.checksum).valid,true);
  const throughN3=readGrant({...twoHop,validTo:60,maxHops:3,hops:[
    {fields:["Sky"],from:10,through:55},
    {fields:["Sky","Math"],from:10,through:55},
    {fields:["Math"],from:10,through:55},
  ]});
  const alt=reapply(view2,throughN3,"Third",first);
  assert.equal(alt.decision,"alternative");
  if (alt.envelope.body.decision!=="granted") throw new Error("expected an alternative proof");
  assert.deepEqual(alt.envelope.body.hops.map(h=>h.field),["Sky","Math","Math"]);
  const same=reapply(view,twoHop,"Again",first);
  assert.equal(same.decision,"renewed");
});

test("retiring an edge citation removes only that segment and leaves other evidence usable", ()=>{
  const files=corpus();
  const cut=fold("East","Cut",50,[r("cP2","cite")]);
  const view=attestView(rule,corpus([cut]),60);
  const threeHop=readGrant({...twoHop,id:"G9",validTo:60,maxHops:3,hops:[
    {fields:["Sky"],from:10,through:55},
    {fields:["Sky"],from:10,through:55},
    {fields:["Math"],from:10,through:55},
  ]});
  const envelope=issueAttestation(view,threeHop,"LongWay");
  assert.equal(envelope.body.decision,"granted");
  if (envelope.body.decision!=="granted") throw new Error("expected the surviving long path");
  assert.equal(envelope.body.hops.length,3);
});

test("the recipient detects a swapped scope, a swapped version and a tampered checksum", ()=>{
  const view=attestView(rule,corpus(),60);
  const envelope=issueAttestation(view,twoHop,"Original");
  const otherScope=readGrant({...twoHop,id:"Foreign"});
  const scopeMismatch=checkProof(envelope,view,otherScope,envelope.checksum);
  assert.equal(scopeMismatch.valid,false);
  assert.ok(scopeMismatch.problems.some(p=>p.includes("grant does not match")));
  const tampered=structuredClone(envelope);
  tampered.body.cutoff=59;
  const broken=checkProof(tampered,view,twoHop,null);
  assert.equal(broken.valid,false);
  assert.ok(broken.problems.some(p=>p.includes("checksum differs")));
  tampered.checksum=sha(canonical(tampered.body));
  const stale=checkProof(tampered,view,twoHop,envelope.checksum);
  assert.equal(stale.valid,false);
  assert.ok(stale.problems.some(p=>p.includes("validity window")));
  assert.equal(stale.matched,false);
  const fakeChecksum=checkProof(envelope,view,twoHop,"0".repeat(64));
  assert.equal(fakeChecksum.matched,false);
  assert.equal(fakeChecksum.valid,false);
});

test("a proof with a raw identifier planted in a sealed slot is rejected and stays leak-free", ()=>{
  const view=attestView(rule,corpus(),60);
  const envelope=issueAttestation(view,twoHop,"Sealed");
  const tampered=structuredClone(envelope);
  if (tampered.body.decision!=="granted") throw new Error("fixture");
  tampered.body.hops[0].target="N2";
  tampered.checksum=sha(canonical(tampered.body));
  const verdict=checkProof(tampered,view,twoHop,envelope.checksum);
  assert.equal(verdict.valid,false);
  assert.ok(verdict.problems.some(p=>p.includes("identifier") || p.includes("visible set")));
  const planted=structuredClone(envelope);
  if (planted.body.decision!=="granted") throw new Error("fixture");
  planted.body.hops[1].edge=commit("cite","cite/cP2",null).replace(/^.{3}/,"abc");
  planted.checksum=sha(canonical(planted.body));
  const swapped=checkProof(planted,view,twoHop,envelope.checksum);
  assert.equal(swapped.valid,false);
  assert.equal(swapped.matched,false);
  assert.ok(swapped.problems.some(p=>p.includes("pre-recognized")));
});

test("timeline reconstructs historical activity and ignores rejected or unregistered history", ()=>{
  const files=corpus();
  const corpusState=replay(rule as Policy,files,60);
  const timeline=buildTimeline(corpusState,files);
  assert.equal(timeline.workAt("work/N2",12)?.id,"N2");
  assert.equal(timeline.citeAt("cite/cP2",12)?.from,"P");
  assert.equal(timeline.overlap("cite/cP2",10,11),null);
  assert.equal(timeline.overlap("cite/cP2",12,30),12);
});

test("an unavailable decision never reveals the restricted node that blocked the path", ()=>{
  const files=corpus();
  const narrow=readGrant({...twoHop,id:"G3",hops:[
    {fields:["Math"],from:10,through:20},{fields:["Math"],from:20,through:30},
  ]});
  const blocked=issueAttestation(attestView(rule,files,60),narrow,"Blocked");
  const text=canonical(blocked.body);
  for (const secret of ["N1","N2","N3","cP1","c12","c2Q","cP2","West","North","内部题名"]) {
    assert.ok(!text.includes(secret),"unavailable proof leaks "+secret);
  }
  assert.ok(!("hops" in blocked.body));
  const retireN2=fold("West","Retire",50,[r("N2","work")]);
  const revoked=issueAttestation(attestView(rule,corpus([retireN2]),60),narrow,"Gone");
  assert.equal(revoked.body.decision,"unavailable");
  assert.ok(!canonical(revoked.body).includes("N2"));
});

test("the CLI issues a sealed proof and a recipient check accepts only the recognized checksum", async ()=>{
  const { execFileSync, spawnSync } = await import("node:child_process");
  const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const folder=await mkdtemp(join(tmpdir(),"attest-ledger-"));
  const cli=new URL("../src/cli.js",import.meta.url).pathname;
  try {
    const buffers=corpusBuffers();
    const manifest={sources:buffers.map((b,i)=>({label:"s"+i,file:"s"+i+".jsons"}))};
    await Promise.all([
      writeFile(join(folder,"policy.json"),JSON.stringify(rule)),
      writeFile(join(folder,"sources.json"),JSON.stringify(manifest)),
      ...buffers.map((b,i)=>writeFile(join(folder,"s"+i+".jsons"),b)),
      writeFile(join(folder,"grant.json"),JSON.stringify({
        id:"CLI1",ledger:"Synthetic",cutoff:60,validFrom:10,validTo:30,
        from:"P",to:"Q",maxHops:2,declassify:[],
        hops:[{fields:["Sky"],from:10,through:20},{fields:["Math","Sky"],from:20,through:30}],
      })),
    ]);
    const base=["--manifest",join(folder,"sources.json"),"--policy",join(folder,"policy.json"),
      "--grant",join(folder,"grant.json")];
    const run=(op:string,...args:string[])=>JSON.parse(execFileSync(process.execPath,
      [cli,op,...base,...args],{encoding:"utf8"}));
    const issued=run("attest","--name","CliProof","--out",join(folder,"proof.json"));
    assert.match(issued.checksum,/^[0-9a-f]{64}$/);
    const raw=await readFile(join(folder,"proof.json"),"utf8");
    for (const secret of ["N1","N2","cP2","West","North","内部题名"]) {
      assert.ok(!raw.includes(secret),"issued file leaks "+secret);
    }
    const ok=run("check","--archive",join(folder,"proof.json"),"--expect",issued.checksum);
    assert.equal(ok.valid,true);
    assert.equal(ok.matched,true);
    const rejected=spawnSync(process.execPath,
      [cli,"check",...base,"--archive",join(folder,"proof.json"),"--expect","0".repeat(64)],
      {encoding:"utf8"});
    assert.equal(rejected.status,3);
    assert.equal(JSON.parse(rejected.stdout).valid,false);
  } finally {
    await rm(folder,{recursive:true,force:true});
  }
});

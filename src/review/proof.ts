import { allowed, array, compare, count, hash, key, object, unique } from "../corpus/fields.js";
import type { Link } from "../corpus/graph.js";
import { policy, type Current, type Policy, type Work } from "../corpus/records.js";
import type { FileResult } from "../stream/folds.js";
import { sha } from "../stream/sequence.js";
import { canonical } from "./archive.js";
import { inspect, type Inspection } from "./report.js";

/**
 * 可分段授权:评审组声明范围(学科)、期限(交接分钟)、两端公开作品、限定长度,
 * 以及逐段授权可用于新证明的引文编号。授权本身不进入证明,只派生签发核对值。
 */
export interface Grant {
  panel: string;
  issue: string;
  fields: string[];
  open: number;
  close: number;
  from: string;
  to: string;
  depth: number;
  segments: string[];
}

export function readGrant(raw: unknown): Grant {
  const row = object(raw,"grant");
  allowed(row,["panel","issue","fields","open","close","from","to","depth","segments"],"grant");
  const fields = array(row.fields,"granted fields",1,50,value=>key(value,"granted field"));
  unique(fields,"granted field");
  const open = count(row.open,"grant opening");
  const from = key(row.from,"starting work");
  const to = key(row.to,"closing work");
  if (from===to) throw new Error("grant endpoints must differ");
  const segments = array(row.segments,"granted segments",0,200,value=>key(value,"granted segment"));
  unique(segments,"granted segment");
  return {
    panel:key(row.panel,"review panel"),
    issue:key(row.issue,"grant issue"),
    fields:fields.sort(compare),
    open,
    close:count(row.close,"grant closing",open),
    from,
    to,
    depth:count(row.depth,"grant depth",1,12),
    segments:segments.sort(compare),
  };
}

/** 签发核对值:绑定授权全文、账本标识与策略内容,预先认可后交给接收方。 */
export function checkValue(grant: Grant, rules: Policy) {
  const known = new Set(rules.subjects.map(row=>row.id));
  if (!grant.fields.every(field=>known.has(field))) throw new Error("granted field is outside the policy");
  return sha(canonical({grant,ledger:rules.ledger,policy:sha(canonical(rules))}));
}

/** 接收方的授权范围,用于核对一份证明是否落在所批范围与版本之内。 */
export interface Scope {
  fields: string[];
  open: number;
  close: number;
  from: string;
  to: string;
  depth: number;
  fromVersion: number | null;
  toVersion: number | null;
}

export function readScope(raw: unknown): Scope {
  const row = object(raw,"scope");
  allowed(row,["fields","open","close","from","to","depth","fromVersion","toVersion"],"scope");
  const fields = array(row.fields,"scope fields",1,50,value=>key(value,"scope field"));
  unique(fields,"scope field");
  const open = count(row.open,"scope opening");
  const from = key(row.from,"starting work");
  const to = key(row.to,"closing work");
  if (from===to) throw new Error("scope endpoints must differ");
  return {
    fields:fields.sort(compare),
    open,
    close:count(row.close,"scope closing",open),
    from,
    to,
    depth:count(row.depth,"scope depth",1,12),
    fromVersion:row.fromVersion===undefined ? null : count(row.fromVersion,"starting version",1,99999),
    toVersion:row.toVersion===undefined ? null : count(row.toVersion,"closing version",1,99999),
  };
}

export interface Endpoint {
  id: string;
  version: number;
  field: string;
}

export interface ProofBody {
  schema: 1;
  grant: string;
  check: string;
  ledger: string;
  period: {first:number;last:number};
  minute: number;
  from: Endpoint;
  to: Endpoint;
  depth: number;
  limit: number;
  fields: string[];
  chain: string[];
}

export interface Proof {
  body: ProofBody;
  seal: string;
}

function endpoint(raw: unknown, name: string): Endpoint {
  const row = object(raw,name);
  allowed(row,["id","version","field"],name);
  return {
    id:key(row.id,name+" id"),
    version:count(row.version,name+" version",1,99999),
    field:key(row.field,name+" field"),
  };
}

export function readProof(raw: unknown): Proof {
  const row = object(raw,"proof");
  allowed(row,["body","seal"],"proof");
  const body = object(row.body,"proof body");
  allowed(body,["schema","grant","check","ledger","period","minute","from","to","depth","limit","fields","chain"],
    "proof body");
  if (body.schema!==1) throw new Error("proof requires schema 1");
  const period = object(body.period,"proof period");
  allowed(period,["first","last"],"proof period");
  const first = count(period.first,"first year",1900,2300);
  const parsed: ProofBody = {
    schema:1,
    grant:key(body.grant,"grant issue"),
    check:hash(body.check),
    ledger:key(body.ledger,"ledger"),
    period:{first,last:count(period.last,"last year",first,2300)},
    minute:count(body.minute,"proof minute"),
    from:endpoint(body.from,"proof start"),
    to:endpoint(body.to,"proof end"),
    depth:count(body.depth,"proof depth",1,12),
    limit:count(body.limit,"proof limit",1,12),
    fields:array(body.fields,"proof fields",1,50,value=>key(value,"proof field")),
    chain:array(body.chain,"proof chain",1,12,entry=>hash(entry)),
  };
  if (parsed.depth>parsed.limit) throw new Error("proof depth exceeds its limit");
  if (parsed.chain.length!==parsed.depth) throw new Error("proof chain does not match its depth");
  const seal = hash(row.seal);
  if (sha(canonical(parsed))!==seal) throw new Error("proof seal differs");
  return {body:parsed,seal};
}

/**
 * 在授权约束下寻找确定性的最短有向链:每一段都在授权窗口内有效、
 * 经过分段授权,且每一环的学科都落在声明范围内。找不到时不透露任何节点。
 */
function search(view: Inspection, grant: Grant): {works:Current<Work>[];links:Link[]} | null {
  const start = view.corpus.works.get(grant.from);
  const finish = view.corpus.works.get(grant.to);
  if (!start || !finish) return null;
  const scope = new Set(grant.fields);
  if (!scope.has(start.field) || !scope.has(finish.field)) return null;
  const segments = new Set(grant.segments);
  const next = new Map<string,Link[]>();
  for (const link of view.network.links) {
    if (!scope.has(link.from.field) || !scope.has(link.to.field)) continue;
    if (!segments.has(link.proof.id) && !link.mirrors.some(row=>segments.has(row.id))) continue;
    const rows = next.get(link.from.id) ?? [];
    rows.push(link);
    next.set(link.from.id,rows);
  }
  for (const rows of next.values()) rows.sort((a,b)=>compare(a.to.id,b.to.id) || compare(a.proof.id,b.proof.id));
  const seen = new Set([start.id]);
  const queue: {works:Current<Work>[];links:Link[]}[] = [{works:[start],links:[]}];
  for (let index=0;index<queue.length;index++) {
    const current = queue[index];
    if (current.links.length===grant.depth) continue;
    const head = current.works[current.works.length-1];
    for (const link of next.get(head.id) ?? []) {
      if (seen.has(link.to.id)) continue;
      seen.add(link.to.id);
      const step = {works:[...current.works,link.to],links:[...current.links,link]};
      if (link.to.id===finish.id) return step;
      queue.push(step);
      if (queue.length>20000) throw new Error("proof search exceeds its limit");
    }
  }
  return null;
}

function nodeCommit(work: Current<Work>) {
  return sha(canonical(["work",work.id,work.version,work.location.hash]));
}

function edgeCommit(link: Link) {
  const mirrors = link.mirrors
    .map(row=>[row.id,row.version,row.location.hash] as [string,number,string])
    .sort((a,b)=>compare(a[0],b[0]));
  return sha(canonical(["cite",link.proof.id,link.proof.version,link.proof.location.hash,mirrors]));
}

function build(check: string, grant: Grant, view: Inspection, minute: number,
    path: {works:Current<Work>[];links:Link[]}): Proof {
  const chain = path.links.map((link,index)=>sha(canonical([
    check,index+1,nodeCommit(path.works[index]),edgeCommit(link),nodeCommit(path.works[index+1]),
  ])));
  const point = (work: Current<Work>): Endpoint => ({id:work.id,version:work.version,field:work.field});
  const body: ProofBody = {
    schema:1,
    grant:grant.issue,
    check,
    ledger:view.settings.ledger,
    period:{first:view.requested.first,last:view.requested.last},
    minute,
    from:point(path.works[0]),
    to:point(path.works[path.works.length-1]),
    depth:path.links.length,
    limit:grant.depth,
    fields:[...new Set(path.works.map(work=>work.field))].sort(compare),
    chain,
  };
  return {body,seal:sha(canonical(body))};
}

export type Decision = "issued" | "reaffirmed" | "renewed" | "withdrawn" | "unprovable";

export interface Outcome {
  decision: Decision;
  check: string;
  proof?: Proof;
}

function samePath(a: Proof, b: Proof) {
  return a.body.chain.length===b.body.chain.length &&
    a.body.chain.every((entry,index)=>entry===b.body.chain[index]) &&
    a.body.from.version===b.body.from.version &&
    a.body.to.version===b.body.to.version;
}

/**
 * 出具限定证明。每一环必须在授权窗口内仍然有效且经分段授权;被撤回或
 * 未授权的旧稿只参与核验,不进入新证明。无可证明路径时只给通用决定。
 */
export function prove(rules: unknown, files: FileResult[], period: {first:number;last:number},
    cutoff: number, rawGrant: unknown, rawPrior?: unknown): Outcome {
  const settings = policy(rules);
  const grant = readGrant(rawGrant);
  const check = checkValue(grant,settings);
  const prior = rawPrior===undefined ? null : readProof(rawPrior);
  if (prior && prior.body.check!==check) throw new Error("prior proof belongs to a different grant");
  if (cutoff<grant.open) throw new Error("the granted window opens after the knowledge cutoff");
  const minute = Math.min(grant.close,cutoff);
  const view = inspect(settings,files,{first:period.first,last:period.last,cutoff:minute});
  const path = search(view,grant);
  if (!path) return {decision:prior ? "withdrawn" : "unprovable",check};
  const proof = build(check,grant,view,minute,path);
  if (!prior) return {decision:"issued",check,proof};
  return {decision:samePath(prior,proof) ? "reaffirmed" : "renewed",check,proof};
}

export interface Audit {
  verified: boolean;
  difference: "seal" | "check" | "window" | "path" | "body" | null;
  expected: string | null;
  actual: string | null;
}

/** 按证明所记时点重放并复算,核对先前发出的证明在当时的前提下成立。 */
export function audit(rules: unknown, files: FileResult[], rawGrant: unknown, rawProof: unknown): Audit {
  const settings = policy(rules);
  const grant = readGrant(rawGrant);
  const check = checkValue(grant,settings);
  let proof: Proof;
  try {
    proof = readProof(rawProof);
  } catch {
    return {verified:false,difference:"seal",expected:null,actual:null};
  }
  if (proof.body.check!==check || proof.body.grant!==grant.issue || proof.body.ledger!==settings.ledger) {
    return {verified:false,difference:"check",expected:check,actual:proof.body.check};
  }
  if (proof.body.minute<grant.open || proof.body.minute>grant.close) {
    return {verified:false,difference:"window",expected:check,actual:proof.body.check};
  }
  const view = inspect(settings,files,{first:proof.body.period.first,last:proof.body.period.last,
    cutoff:proof.body.minute});
  const path = search(view,grant);
  if (!path) return {verified:false,difference:"path",expected:proof.seal,actual:null};
  const rebuilt = build(check,grant,view,proof.body.minute,path);
  const verified = rebuilt.seal===proof.seal;
  return {verified,difference:verified ? null : "body",expected:proof.seal,actual:rebuilt.seal};
}

export type Rejection = "seal" | "check" | "endpoints" | "version" | "fields" | "depth" | "window";

/**
 * 接收方仅凭授权范围、预先认可的签发核对值与证明本身进行核对:
 * 另一范围或另一版同端点的证据都会在此现形,且无需接触任何中间稿。
 */
export function confirm(rawProof: unknown, expected: unknown, rawScope: unknown):
    {valid:true} | {valid:false;reason:Rejection} {
  const scope = readScope(rawScope);
  const wanted = hash(expected);
  let proof: Proof;
  try {
    proof = readProof(rawProof);
  } catch {
    return {valid:false,reason:"seal"};
  }
  if (proof.body.check!==wanted) return {valid:false,reason:"check"};
  if (proof.body.from.id!==scope.from || proof.body.to.id!==scope.to) {
    return {valid:false,reason:"endpoints"};
  }
  if ((scope.fromVersion!==null && proof.body.from.version!==scope.fromVersion) ||
      (scope.toVersion!==null && proof.body.to.version!==scope.toVersion)) {
    return {valid:false,reason:"version"};
  }
  if (!proof.body.fields.every(field=>scope.fields.includes(field))) return {valid:false,reason:"fields"};
  if (proof.body.depth>scope.depth) return {valid:false,reason:"depth"};
  if (proof.body.minute<scope.open || proof.body.minute>scope.close) return {valid:false,reason:"window"};
  return {valid:true};
}

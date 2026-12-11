import { createHash } from "node:crypto";
import { allowed, compare, hash, key, object } from "../corpus/fields.js";
import type { Citation, Policy } from "../corpus/records.js";
import { buildTimeline, Timeline, type TimelineEvent } from "../corpus/timeline.js";
import type { Corpus } from "../corpus/replay.js";
import type { FileResult } from "../stream/folds.js";
import { replay } from "../corpus/replay.js";
import { policy } from "../corpus/records.js";
import { canonical } from "./archive.js";
import { sha } from "../stream/sequence.js";
import type { Grant, GrantHop } from "./grant.js";

export interface AttestView {
  settings: Policy;
  cutoff: number;
  corpus: Corpus;
  timeline: Timeline;
}

export function attestView(rules: unknown, files: FileResult[], cutoff: number): AttestView {
  const settings = policy(rules);
  const corpus = replay(settings,files,cutoff);
  return { settings, cutoff, corpus, timeline:buildTimeline(corpus,files) };
}

export function commit(domain: string, reference: string, event: TimelineEvent | null): string {
  const digest = createHash("sha256");
  digest.update(domain);
  digest.update(Buffer.from([0]));
  digest.update(reference);
  digest.update(Buffer.from([0]));
  digest.update(event ? event.hash:"");
  return digest.digest("hex");
}

const WORK_REF = (id: string) => "work/"+id;
const HEX64 = /^[0-9a-f]{64}$/;

interface CandidateEdge {
  citation: string;
  pair: string;
  from: string;
  to: string;
}

function candidateEdges(timeline: Timeline): CandidateEdge[] {
  const edges: CandidateEdge[] = [];
  for (const reference of timeline.references()) {
    if (!reference.startsWith("cite/")) continue;
    const head = timeline.activeAt(reference,Number.MAX_SAFE_INTEGER);
    if (!head || head.record?.kind!=="cite") continue;
    const record = head.record as Citation;
    edges.push({citation:reference,pair:"work/"+record.from+"/work/"+record.to,
      from:record.from,to:record.to});
  }
  return edges.sort((a,b)=>compare(a.pair,b.pair)||compare(a.citation,b.citation));
}

export interface FoundSegment {
  edge: CandidateEdge;
  minute: number;
}

export interface FoundPath {
  segments: FoundSegment[];
  chain: string[];
}

const MAX_SEARCH = 20000;

function searchHop(timeline: Timeline, hop: GrantHop, source: string, cutoff: number,
  edges: ReadonlyMap<string,CandidateEdge[]>): FoundSegment[] {
  const found: FoundSegment[] = [];
  for (const edge of edges.get(source) ?? []) {
    const citeMinute = timeline.overlap(edge.citation,hop.from,hop.through);
    if (citeMinute===null) continue;
    const fromMinute = timeline.overlap(WORK_REF(edge.from),hop.from,hop.through);
    if (fromMinute===null) continue;
    const toMinute = timeline.overlap(WORK_REF(edge.to),hop.from,hop.through);
    if (toMinute===null) continue;
    const minute = Math.max(citeMinute,fromMinute,toMinute);
    if (minute>hop.through) continue;
    if (!timeline.workAt(WORK_REF(edge.to),cutoff) || !timeline.citeAt(edge.citation,cutoff)) {
      continue;
    }
    const target = timeline.workAt(WORK_REF(edge.to),minute);
    if (!target || !hop.fields.includes(target.field)) continue;
    found.push({edge,minute});
  }
  return found.sort((a,b)=>compare(a.edge.pair,b.edge.pair) ||
    compare(a.edge.citation,b.edge.citation) || a.minute-b.minute);
}

export function findPath(view: AttestView, grant: Grant): FoundPath | null {
  const { timeline } = view;
  const outgoing = new Map<string,CandidateEdge[]>();
  for (const edge of candidateEdges(timeline)) {
    const rows = outgoing.get(edge.from) ?? [];
    rows.push(edge);
    outgoing.set(edge.from,rows);
  }
  for (const rows of outgoing.values()) {
    rows.sort((a,b)=>compare(a.pair,b.pair)||compare(a.citation,b.citation));
  }
  let visits = 0;
  const walk = (source: string, hopIndex: number, nodes: string[],
    segments: FoundSegment[]): FoundPath | null => {
    if (hopIndex===grant.hops.length) {
      return source===grant.to ? {segments:[...segments],chain:nodes}:null;
    }
    if (hopIndex>=grant.maxHops) return null;
    const hop = grant.hops[hopIndex];
    for (const segment of searchHop(timeline,hop,source,grant.cutoff,outgoing)) {
      if (++visits>MAX_SEARCH) throw new Error("attestation search exceeds its limit");
      const next = segment.edge.to;
      if (nodes.includes(next)) continue;
      const deeper = walk(next,hopIndex+1,[...nodes,next],[...segments,segment]);
      if (deeper) return deeper;
    }
    return null;
  };
  const start = timeline.workAt(WORK_REF(grant.from),grant.cutoff);
  if (!start) return null;
  return walk(grant.from,0,[grant.from],[]);
}

export interface SealedWork {
  ref: string;
  version: number;
  field: string;
  commit: string;
}

export interface SealedHop {
  index: number;
  field: string;
  from: number;
  through: number;
  minute: number;
  source: string;
  target: string;
  record: string;
  edge: string;
}

export interface PublicAnchor {
  id: string;
  version: number;
  field: string;
  commit: string;
}

export interface ProofBody {
  schema: 1;
  kind: "restricted-path";
  decision: "granted";
  proofId: string;
  grantId: string;
  ledger: string;
  cutoff: number;
  validFrom: number;
  validTo: number;
  endpoints: { from:PublicAnchor; to:PublicAnchor };
  declassify: string[];
  hops: SealedHop[];
}

export interface UnavailableBody {
  schema: 1;
  kind: "restricted-path";
  decision: "unavailable";
  proofId: string;
  grantId: string;
  ledger: string;
  cutoff: number;
  validFrom: number;
  validTo: number;
}

export type EnvelopeBody = ProofBody | UnavailableBody;

export interface Envelope {
  body: EnvelopeBody;
  checksum: string;
}

function sealedWork(timeline: Timeline, id: string, minute: number): SealedWork | null {
  const reference = WORK_REF(id);
  const event = timeline.activeAt(reference,minute);
  if (!event || event.record?.kind!=="work") return null;
  return { ref:commit("work",reference,event), version:event.version,
    field:event.record.field, commit:commit("record",reference,event) };
}

function anchor(timeline: Timeline, id: string, cutoff: number): PublicAnchor | null {
  const reference = WORK_REF(id);
  const event = timeline.activeAt(reference,cutoff);
  if (!event || event.record?.kind!=="work") return null;
  return { id, version:event.version, field:event.record.field,
    commit:commit("record",reference,event) };
}

export function issueAttestation(view: AttestView, grant: Grant, proofId: unknown): Envelope {
  const name = key(proofId,"proof id");
  const found = findPath(view,grant);
  if (!found) {
    const body: UnavailableBody = {
      schema:1,kind:"restricted-path",proofId:name,grantId:grant.id,ledger:grant.ledger,
      cutoff:grant.cutoff,validFrom:grant.validFrom,validTo:grant.validTo,decision:"unavailable",
    };
    return {body,checksum:sha(canonical(body))};
  }
  const { timeline } = view;
  const declassify = grant.declassify.filter(id=>found.chain.includes(id));
  const open = new Set([grant.from,grant.to,...declassify]);
  const hops: SealedHop[] = found.segments.map((segment,index)=>{
    const hop = grant.hops[index];
    const { edge, minute } = segment;
    const source = sealedWork(timeline,edge.from,minute)!;
    const target = sealedWork(timeline,edge.to,minute)!;
    const citeEvent = timeline.activeAt(edge.citation,minute)!;
    return {
      index,
      field:target.field,
      from:hop.from,
      through:hop.through,
      minute,
      source:open.has(edge.from) ? edge.from:source.ref,
      target:open.has(edge.to) ? edge.to:target.ref,
      record:target.commit,
      edge:commit("cite",edge.citation,citeEvent),
    };
  });
  const from = anchor(timeline,grant.from,grant.cutoff);
  const to = anchor(timeline,grant.to,grant.cutoff);
  if (!from || !to) throw new Error("public endpoint disappeared while sealing the proof");
  const body: ProofBody = {
    schema:1,kind:"restricted-path",decision:"granted",proofId:name,grantId:grant.id,ledger:grant.ledger,
    cutoff:grant.cutoff,validFrom:grant.validFrom,validTo:grant.validTo,
    endpoints:{from,to},declassify,
    hops,
  };
  return {body,checksum:sha(canonical(body))};
}

const DECISIONS = ["unavailable","granted","renewed","alternative","revoked"] as const;
export type ReapplyDecision = (typeof DECISIONS)[number];

export interface ReapplyResult {
  decision: ReapplyDecision;
  envelope: Envelope;
}

export function reapply(view: AttestView, grant: Grant, proofId: unknown,
  previous: Envelope): ReapplyResult {
  if (previous.body.grantId!==grant.id || previous.body.ledger!==grant.ledger) {
    throw new Error("the earlier proof belongs to a different authorization scope");
  }
  const envelope = issueAttestation(view,grant,proofId);
  const before = previous.body;
  const after = envelope.body;
  if (after.decision==="unavailable") {
    return before.decision==="unavailable" ? {decision:"unavailable",envelope}:
      {decision:"revoked",envelope};
  }
  if (before.decision==="unavailable") return {decision:"granted",envelope};
  const signature = (hops: SealedHop[]) => hops.map(hop=>[hop.source,hop.target,hop.edge]);
  const sameChain = canonical(signature(before.hops))===canonical(signature(after.hops));
  return {decision:sameChain ? "renewed":"alternative",envelope};
}

function readEnvelope(raw: unknown): Envelope {
  const outer = object(raw,"proof");
  allowed(outer,["body","checksum"],"proof");
  const body = object(outer.body,"proof body");
  if (body.schema!==1 || body.kind!=="restricted-path" ||
      (body.decision!=="granted" && body.decision!=="unavailable")) {
    throw new Error("unrecognized proof schema");
  }
  const checksum = hash(outer.checksum);
  if (sha(canonical(body))!==checksum) throw new Error("proof checksum differs");
  return {body:body as unknown as EnvelopeBody,checksum};
}

export interface CheckResult {
  valid: boolean;
  proofId: string;
  grantId: string;
  ledger: string;
  decision: "granted" | "unavailable";
  length: number | null;
  problems: string[];
  checksum: string;
  matched: boolean | null;
}

function restrictedStrings(view: AttestView, grant: Grant): Set<string> {
  const hidden = new Set<string>();
  const visible = new Set([grant.from,grant.to,...grant.declassify]);
  for (const reference of view.timeline.references()) {
    if (reference.startsWith("cite/")) {
      hidden.add(reference.slice("cite/".length));
      continue;
    }
    if (!reference.startsWith("work/")) continue;
    const id = reference.slice("work/".length);
    if (visible.has(id)) continue;
    hidden.add(id);
    for (const event of view.timeline.events(reference)) {
      const record = event.record;
      if (record?.kind==="work") {
        hidden.add(record.title);
        for (const institution of record.affiliations) hidden.add(institution);
      }
    }
  }
  for (const institution of view.settings.institutions) hidden.add(institution.name);
  return hidden;
}

export function checkProof(raw: unknown, view: AttestView, grant: Grant,
  expected: string | null): CheckResult {
  let envelope: Envelope;
  try {
    envelope = readEnvelope(raw);
  } catch (reason) {
    if (!(reason instanceof Error)) throw reason;
    return {valid:false,proofId:"",grantId:"",ledger:"",decision:"unavailable",length:null,
      problems:[reason.message],checksum:"",matched:null};
  }
  const { body, checksum } = envelope;
  const problems: string[] = [];
  if (body.grantId!==grant.id) problems.push("proof grant does not match the presented authorization");
  if (body.ledger!==grant.ledger) problems.push("proof ledger does not match the authorization");
  if (body.cutoff!==grant.cutoff || body.validFrom!==grant.validFrom ||
      body.validTo!==grant.validTo) {
    problems.push("proof validity window does not match the authorization");
  }
  const matched = expected===null ? null:checksum===expected;
  if (expected!==null && !matched) problems.push("proof checksum is not the pre-recognized value");
  const base = { proofId:body.proofId, grantId:body.grantId, ledger:body.ledger, checksum, matched };
  if (body.decision==="unavailable") {
    return {...base,valid:problems.length===0,decision:"unavailable",length:null,problems};
  }
  if (body.endpoints.from.id!==grant.from || body.endpoints.to.id!==grant.to) {
    problems.push("proof endpoints do not match the authorization");
  }
  if (!HEX64.test(body.endpoints.from.commit) || !HEX64.test(body.endpoints.to.commit)) {
    problems.push("a public endpoint anchor is not a valid commitment");
  }
  if (body.hops.length<1 || body.hops.length>grant.maxHops ||
      body.hops.length!==grant.hops.length) {
    problems.push("proof length does not fit the authorized segments");
  }
  const open = new Set([grant.from,grant.to,...grant.declassify]);
  let previousTarget: string | null = null;
  for (const [index,hop] of body.hops.entries()) {
    const scope = grant.hops[index];
    if (!scope) { problems.push("proof carries an unauthorized extra segment"); continue; }
    if (hop.from!==scope.from || hop.through!==scope.through || hop.minute<hop.from ||
        hop.minute>hop.through) {
      problems.push("segment "+index+" is not inside its authorized window");
    }
    if (!scope.fields.includes(hop.field)) {
      problems.push("segment "+index+" crosses a field outside its authorization");
    }
    const sealedOrOpen = (value: string) => HEX64.test(value) || open.has(value);
    if (!sealedOrOpen(hop.source) || !sealedOrOpen(hop.target) ||
        !HEX64.test(hop.record) || !HEX64.test(hop.edge)) {
      problems.push("segment "+index+" exposes an identifier instead of a sealed commitment");
    }
    if (HEX64.test(hop.source)===false && !open.has(hop.source)) {
      problems.push("segment "+index+" names a work outside the authorized visible set");
    }
    if (index===0) {
      if (hop.source!==grant.from) problems.push("first segment does not leave the declared public endpoint");
    } else if (hop.source!==previousTarget) {
      problems.push("segment "+index+" is not chained to the preceding work commitment");
    }
    previousTarget = hop.target;
  }
  const last = body.hops[body.hops.length-1];
  if (last && last.target!==grant.to) {
    problems.push("last segment does not reach the declared public endpoint");
  }
  for (const id of body.declassify) {
    if (!grant.declassify.includes(id)) {
      problems.push("proof declassifies an unauthorized work "+id);
    }
    if (!open.has(id)) problems.push("proof reveals a work outside the endpoint set");
  }
  const text = canonical(body);
  for (const secret of restrictedStrings(view,grant)) {
    if (text.includes(secret)) problems.push("proof output leaks a restricted catalogue value");
  }
  return {...base,valid:problems.length===0,decision:"granted",length:body.hops.length,problems};
}

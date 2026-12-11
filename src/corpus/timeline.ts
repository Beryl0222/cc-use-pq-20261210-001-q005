import { compare } from "./fields.js";
import type { Corpus } from "./replay.js";
import type { Citation, Entry, Work } from "./records.js";
import type { FileResult } from "../stream/folds.js";

export interface TimelineEvent {
  minute: number;
  version: number;
  active: boolean;
  record: Entry | null;
  hash: string;
}

export class Timeline {
  private readonly entries = new Map<string, TimelineEvent[]>();

  add(reference: string, event: TimelineEvent) {
    const rows = this.entries.get(reference) ?? [];
    rows.push(event);
    this.entries.set(reference,rows);
  }

  /** The entry that was in force at an integer minute, or null when retired/unknown. */
  activeAt(reference: string, minute: number): TimelineEvent | null {
    const rows = this.entries.get(reference);
    if (!rows) return null;
    let chosen: TimelineEvent | null = null;
    for (const row of rows) {
      if (row.minute>minute) break;
      chosen=row;
    }
    if (!chosen || !chosen.active || !chosen.record) return null;
    return chosen;
  }

  workAt(reference: string, minute: number): Work | null {
    const event = this.activeAt(reference,minute);
    return event?.record?.kind==="work" ? event.record : null;
  }

  citeAt(reference: string, minute: number): Citation | null {
    const event = this.activeAt(reference,minute);
    return event?.record?.kind==="cite" ? event.record : null;
  }

  /** Earliest minute inside [from, through] while the entry was in force. */
  overlap(reference: string, from: number, through: number): number | null {
    const rows = this.entries.get(reference);
    if (!rows) return null;
    let best: number | null = null;
    let current: TimelineEvent | null = null;
    let cursor = 0;
    for (const row of rows) {
      if (current?.active && current.record) {
        const start = Math.max(from,cursor);
        const end = Math.min(through,row.minute-1);
        if (start<=end && (best===null || start<best)) best=start;
      }
      current=row;
      cursor=row.minute;
    }
    if (current?.active && current.record) {
      const start = Math.max(from,cursor);
      if (start<=through && (best===null || start<best)) best=start;
    }
    return best;
  }

  references() {
    return [...this.entries.keys()].sort(compare);
  }

  events(reference: string): readonly TimelineEvent[] {
    return this.entries.get(reference) ?? [];
  }
}

const stateful = new Set(["applied","revised","retired"]);

export function buildTimeline(corpus: Corpus, files: FileResult[]): Timeline {
  const located = new Map<string,{row:unknown;hash:string}>();
  for (const file of files) {
    for (const fold of file.folds) {
      if (!fold.accepted) continue;
      for (const reading of fold.entries) {
        located.set(reading.location.file+"/"+reading.location.start,
          {row:reading.row,hash:reading.location.hash});
      }
    }
  }
  const timeline = new Timeline();
  for (const decision of corpus.outcomes) {
    if (decision.reference===null || !stateful.has(decision.state)) continue;
    const hit = located.get(decision.location.file+"/"+decision.location.start);
    if (!hit) continue;
    const entry = hit.row as Entry;
    timeline.add(decision.reference,{
      minute:decision.minute,
      version:decision.version ?? entry.version,
      active:decision.state!=="retired",
      record:decision.state==="retired" ? null:entry,
      hash:hit.hash,
    });
  }
  return timeline;
}

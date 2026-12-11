import { allowed, array, compare, count, key, object, unique } from "../corpus/fields.js";

export interface GrantHop {
  index: number;
  fields: string[];
  from: number;
  through: number;
}

export interface Grant {
  id: string;
  ledger: string;
  cutoff: number;
  validFrom: number;
  validTo: number;
  from: string;
  to: string;
  maxHops: number;
  declassify: string[];
  hops: GrantHop[];
}

function windowPart(row: Record<string,unknown>, first: string, second: string, low: number, high: number) {
  const start = count(row[first], first, low, high);
  const end = count(row[second], second, low, high);
  if (start>end) throw new Error("grant window ends before it starts");
  return [start,end] as const;
}

export function readGrant(raw: unknown): Grant {
  const row = object(raw,"grant");
  allowed(row,["id","ledger","cutoff","validFrom","validTo","from","to","maxHops","declassify","hops"],"grant");
  const id = key(row.id,"grant id");
  const ledger = key(row.ledger,"ledger");
  const cutoff = count(row.cutoff,"knowledge cutoff",0);
  const [validFrom,validTo] = windowPart(row,"validFrom","validTo",0,cutoff);
  const from = key(row.from,"starting work");
  const to = key(row.to,"ending work");
  if (from===to) throw new Error("a grant needs two distinct public endpoints");
  const declassify = array(row.declassify,"declassify",0,500,item=>key(item,"declassified work"))
    .sort(compare);
  unique(declassify,"declassified work");
  if (declassify.includes(from) || declassify.includes(to)) {
    throw new Error("public endpoints must not be listed as declassified intermediates");
  }
  const hops = array(row.hops,"grant hops",1,12,item=>{
    const cell = object(item,"grant hop");
    allowed(cell,["index","fields","from","through"],"grant hop");
    const fields = array(cell.fields,"hop fields",1,50,value=>key(value,"field")).sort(compare);
    unique(fields,"hop field");
    const [from,through] = windowPart(cell,"from","through",validFrom,validTo);
    return { fields, from, through } satisfies Omit<GrantHop,"index">;
  }).map((hop,index):GrantHop=>({index,...hop}));
  for (const hop of hops) {
    if (hop.through>cutoff) throw new Error("a grant hop reaches past the knowledge cutoff");
  }
  const maxHops = count(row.maxHops,"maximum hops",1,12);
  if (maxHops<hops.length) throw new Error("maximum hops is shorter than the declared segments");
  return { id,ledger,cutoff,validFrom,validTo,from,to,maxHops,declassify,hops };
}

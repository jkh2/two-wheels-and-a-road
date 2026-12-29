export type Pt = [number, number, number];

export type RoadEdge = {
  id: string;
  ref: string | null;
  name: string | null;
  half: number;
  pts: Pt[];
};

export type Place = { id: string; name: string; x: number; y: number; z: number };

export type RoadGraph = {
  version: string;
  attribution: string;
  origin: { lat: number; lon: number; elev: number };
  miles: number;
  places: Place[];
  edges: RoadEdge[];
};

export type Seg = {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  len: number;
  tx: number;
  tz: number;
  edgeId: string;
  ref: string | null;
  name: string | null;
  half: number;
  along: number;
};

export type RoadIndex = {
  graph: RoadGraph;
  segs: Seg[];
  edgeLen: Map<string, number>;
  total: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
};

export type RoadHit = {
  x: number;
  y: number;
  z: number;
  lateral: number;
  along: number;
  edgeId: string;
  ref: string | null;
  name: string | null;
  half: number;
  tx: number;
  tz: number;
};

export async function loadGraph(): Promise<RoadGraph> {
  const res = await fetch("/roads/antonito.json");
  if (!res.ok) throw new Error("Could not load the road.");
  return (await res.json()) as RoadGraph;
}

export function indexGraph(graph: RoadGraph): RoadIndex {
  const segs: Seg[] = [];
  const edgeLen = new Map<string, number>();
  let along = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const edge of graph.edges) {
    let length = 0;
    for (let i = 0; i < edge.pts.length - 1; i++) {
      const a = edge.pts[i]!;
      const b = edge.pts[i + 1]!;
      const dx = b[0] - a[0];
      const dz = b[2] - a[2];
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      segs.push({
        ax: a[0],
        ay: a[1],
        az: a[2],
        bx: b[0],
        by: b[1],
        bz: b[2],
        len,
        tx: dx / len,
        tz: dz / len,
        edgeId: edge.id,
        ref: edge.ref,
        name: edge.name,
        half: edge.half,
        along,
      });
      along += len;
      length += len;
      minX = Math.min(minX, a[0], b[0]);
      maxX = Math.max(maxX, a[0], b[0]);
      minZ = Math.min(minZ, a[2], b[2]);
      maxZ = Math.max(maxZ, a[2], b[2]);
    }
    edgeLen.set(edge.id, length);
  }
  return { graph, segs, edgeLen, total: along, bounds: { minX, maxX, minZ, maxZ } };
}

export function nearest(index: RoadIndex, x: number, z: number): RoadHit {
  let bestD = Infinity;
  let hit: RoadHit | null = null;
  const segs = index.segs;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!;
    const tMeters = (x - s.ax) * s.tx + (z - s.az) * s.tz;
    const tc = tMeters < 0 ? 0 : tMeters > s.len ? s.len : tMeters;
    const px = s.ax + s.tx * tc;
    const pz = s.az + s.tz * tc;
    const dx = x - px;
    const dz = z - pz;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD) {
      bestD = d2;
      const u = tc / s.len;
      hit = {
        x: px,
        y: s.ay + (s.by - s.ay) * u,
        z: pz,
        lateral: dx * -s.tz + dz * s.tx,
        along: s.along + tc,
        edgeId: s.edgeId,
        ref: s.ref,
        name: s.name,
        half: s.half,
        tx: s.tx,
        tz: s.tz,
      };
    }
  }
  if (!hit) {
    return {
      x: 0, y: 0, z: 0, lateral: 0, along: 0, edgeId: "",
      ref: null, name: null, half: 5, tx: 0, tz: -1,
    };
  }
  return hit;
}

export function spawnPose(index: RoadIndex) {
  const s = index.segs[0];
  if (!s) return { x: 0, y: 0, z: 0, yaw: 0 };
  return { x: s.ax, y: s.ay, z: s.az, yaw: Math.atan2(-s.tx, -s.tz) };
}

import { KIND_BY_INDEX, KIND_INDEX } from './vehicles';
import type { Dir, LevelDef, ObstacleDef, PackedLevel } from './types';

const OBSTACLE_KINDS: ObstacleDef['kind'][] = ['planter', 'bollard', 'barrier'];
const q4 = (v: number) => Math.round(v * 4);

/** Positions are stored as quarter-unit integers; generators must place on that grid. */
export function packLevel(l: LevelDef): PackedLevel {
  const p: PackedLevel = {
    id: l.id,
    w: l.lotW,
    h: l.lotH,
    b: l.bays,
    lb: l.lockedBays,
    c: l.colors,
    v: l.vehicles.map((v) => [KIND_INDEX[v.kind], v.color, q4(v.x), q4(v.y), v.dir, v.mystery ? 1 : 0, v.clamp ?? 0]),
    q: l.queue.map((c) => c.toString(36)).join(''),
  };
  if (l.obstacles?.length) p.o = l.obstacles.map((o) => [OBSTACLE_KINDS.indexOf(o.kind), q4(o.x), q4(o.y), q4(o.w), q4(o.h)]);
  if (l.specials) p.sp = l.specials;
  if (l.variants?.length) p.va = l.variants.map((va) => [va.colors.map((c) => c.toString(36)).join(''), va.queue.map((c) => c.toString(36)).join(''), va.solution.slice()]);
  if (l.meta) p.m = l.meta;
  return p;
}

export function unpackLevel(p: PackedLevel): LevelDef {
  const l: LevelDef = {
    id: p.id,
    lotW: p.w,
    lotH: p.h,
    bays: p.b,
    lockedBays: p.lb,
    colors: p.c,
    vehicles: p.v.map((a, i) => {
      const v: LevelDef['vehicles'][number] = {
        id: i,
        kind: KIND_BY_INDEX[a[0]],
        color: a[1],
        x: a[2] / 4,
        y: a[3] / 4,
        dir: a[4] as Dir,
      };
      if (a[5] & 1) v.mystery = true;
      if (a[6]) v.clamp = a[6];
      return v;
    }),
    queue: Array.from(p.q, (ch) => parseInt(ch, 36)),
  };
  if (p.o?.length) l.obstacles = p.o.map((a) => ({ kind: OBSTACLE_KINDS[a[0]], x: a[1] / 4, y: a[2] / 4, w: a[3] / 4, h: a[4] / 4 }));
  if (p.sp) l.specials = p.sp;
  if (p.va?.length) {
    l.variants = p.va.map(([cs, qs, sol]) => ({
      colors: Array.from(cs, (ch) => parseInt(ch, 36)),
      queue: Array.from(qs, (ch) => parseInt(ch, 36)),
      solution: sol.slice(),
    }));
  }
  if (p.m) l.meta = p.m;
  return l;
}

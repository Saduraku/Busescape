import { KIND_BY_INDEX, KIND_INDEX } from './vehicles';
import type { Dir, LevelDef, ObstacleDef, PackedLevel } from './types';

const OBSTACLE_KINDS: ObstacleDef['kind'][] = ['planter', 'bollard', 'barrier'];
const q4 = (v: number) => Math.round(v * 4);
const str = (a: readonly number[]) => a.map((c) => c.toString(36)).join('');
const arr = (s: string) => Array.from(s, (ch) => parseInt(ch, 36));

/** Positions are stored as quarter-unit integers; generators must place on that grid. */
export function packLevel(l: LevelDef): PackedLevel {
  const p: PackedLevel = {
    id: l.id,
    w: l.lotW,
    h: l.lotH,
    b: l.bays,
    lb: l.lockedBays,
    c: l.colors,
    v: l.vehicles.map((v) => {
      const a = [KIND_INDEX[v.kind], v.color, q4(v.x), q4(v.y), v.dir, v.mystery ? 1 : 0, v.clamp ?? 0, v.key ?? -1, v.lock ?? -1, v.park ?? -1];
      while (a.length > 7 && a[a.length - 1] === -1) a.pop();
      return a;
    }),
    q: l.queue.map((c) => c.toString(36)).join(''),
  };
  if (l.obstacles?.length) p.o = l.obstacles.map((o) => [OBSTACLE_KINDS.indexOf(o.kind), q4(o.x), q4(o.y), q4(o.w), q4(o.h)]);
  if (l.carParks?.length) p.cp = l.carParks.map((c) => [q4(c.x), q4(c.y), q4(c.w), q4(c.h), c.dir, ...c.slots]);
  if (l.lines) p.ln = [l.lines.mode === 'lights' ? 1 : 0, l.lines.switchEvery, ...(l.lines.queues.map(str) as [string, string, string])];
  if (l.specials) p.sp = l.specials;
  if (l.variants?.length) {
    p.va = l.variants.map((va) =>
      va.lines ? [str(va.colors), str(va.queue), va.solution.slice(), va.lines.map(str)] : [str(va.colors), str(va.queue), va.solution.slice()],
    );
  }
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
      if (a.length > 7 && a[7] >= 0) v.key = a[7];
      if (a.length > 8 && a[8] >= 0) v.lock = a[8];
      if (a.length > 9 && a[9] >= 0) v.park = a[9];
      return v;
    }),
    queue: Array.from(p.q, (ch) => parseInt(ch, 36)),
  };
  if (p.o?.length) l.obstacles = p.o.map((a) => ({ kind: OBSTACLE_KINDS[a[0]], x: a[1] / 4, y: a[2] / 4, w: a[3] / 4, h: a[4] / 4 }));
  if (p.cp?.length) l.carParks = p.cp.map((a) => ({ x: a[0] / 4, y: a[1] / 4, w: a[2] / 4, h: a[3] / 4, dir: a[4] as Dir, slots: a.slice(5) }));
  if (p.ln) l.lines = { mode: p.ln[0] === 1 ? 'lights' : 'free', switchEvery: p.ln[1], queues: p.ln.slice(2).map((q) => arr(q as string)) };
  if (p.sp) l.specials = p.sp;
  if (p.va?.length) {
    l.variants = p.va.map((e) => {
      const va: NonNullable<LevelDef['variants']>[number] = { colors: arr(e[0]), queue: arr(e[1]), solution: e[2].slice() };
      if (e.length > 3 && e[3]) va.lines = (e[3] as string[]).map(arr);
      return va;
    });
  }
  if (p.m) l.meta = p.m;
  return l;
}

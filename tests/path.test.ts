import { describe, expect, it } from 'vitest';
import { DIR_VECS } from '../src/core/geometry';
import { computeLayout, parkY, slotPos } from '../src/render/layout';
import { dispatchPath, departPath, roundCorners, Path, bodyPose } from '../src/render/path';

const L = computeLayout(9, 10, 7);

describe('layout', () => {
  it('stacks regions top to bottom without overlap', () => {
    expect(L.platformTop).toBeLessThan(L.platformBottom);
    expect(L.platformBottom).toBeCloseTo(L.laneTop);
    expect(L.laneBottom).toBeCloseTo(L.bayTop);
    expect(L.bayBottom).toBeLessThan(0);
    expect(L.minY).toBeLessThan(L.platformTop);
  });
  it('keeps bays inside the ring road span', () => {
    for (const x of L.bayX) {
      expect(x - L.bayW / 2).toBeGreaterThanOrEqual(L.ring.x0 - 1e-9);
      expect(x + L.bayW / 2).toBeLessThanOrEqual(L.ring.x1 + 1e-9);
    }
  });
  it('lays out passenger slots on the platform', () => {
    for (const s of L.slots) {
      expect(s.y).toBeGreaterThan(L.platformTop);
      expect(s.y).toBeLessThan(L.platformBottom);
      expect(s.x).toBeGreaterThan(L.minX);
      expect(s.x).toBeLessThan(L.maxX);
    }
    // fractional slots interpolate between neighbours
    const a = slotPos(L, 2);
    const b = slotPos(L, 3);
    const m = slotPos(L, 2.5);
    expect(m.x).toBeCloseTo((a.x + b.x) / 2);
  });
});

describe('dispatchPath', () => {
  const starts = [
    { x: 4.5, y: 5 },
    { x: 0.6, y: 0.6 },
    { x: 8.4, y: 9.4 },
    { x: 2.5, y: 8 },
  ];
  for (let d = 0; d < 8; d++) {
    it(`heading ${d} reaches every bay`, () => {
      for (const st of starts) {
        for (let b = 0; b < L.totalBays; b++) {
          const p = dispatchPath(L, st, DIR_VECS[d], b, 2.45);
          const first = p.at(0);
          expect(first.x).toBeCloseTo(st.x, 6);
          expect(first.y).toBeCloseTo(st.y, 6);
          const end = p.at(p.length);
          expect(end.x).toBeCloseTo(L.bayX[b], 6);
          expect(end.y).toBeCloseTo(parkY(L, 2.45), 6);
          // nose up when parked
          expect(Math.abs(end.angle)).toBeLessThan(1e-6);
          // initial heading matches the bus's facing
          const a0 = p.at(0.01).angle;
          expect(Math.abs(Math.atan2(Math.sin(a0 - (d * Math.PI) / 4), Math.cos(a0 - (d * Math.PI) / 4)))).toBeLessThan(1e-3);
          expect(p.marks.hold).toBeGreaterThan(0);
          expect(p.marks.hold).toBeLessThan(p.length);
          expect(p.marks.exit).toBeLessThanOrEqual(p.marks.hold + 1);
          // never wanders far outside the world
          for (const pt of p.pts) {
            expect(pt.x).toBeGreaterThan(L.minX - 0.5);
            expect(pt.x).toBeLessThan(L.maxX + 0.5);
            expect(pt.y).toBeLessThan(L.maxY + 0.5);
          }
        }
      }
    });
  }
});

describe('departPath', () => {
  it('leaves sideways off screen', () => {
    for (let b = 0; b < L.totalBays; b++) {
      const p = departPath(L, b, 3.2);
      const end = p.at(p.length);
      expect(end.x < L.minX || end.x > L.maxX).toBe(true);
      expect(end.y).toBeCloseTo(L.laneY);
      expect(p.marks.clear).toBeGreaterThan(0);
      expect(p.marks.clear).toBeLessThanOrEqual(p.length);
    }
  });
});

describe('Path', () => {
  it('rounds corners and keeps endpoints', () => {
    const pts = roundCorners([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], 1);
    const p = new Path(pts);
    expect(p.at(0)).toMatchObject({ x: 0, y: 0 });
    const e = p.at(p.length);
    expect(e.x).toBeCloseTo(5);
    expect(e.y).toBeCloseTo(5);
    expect(p.length).toBeLessThan(10);
    expect(p.length).toBeGreaterThan(9);
  });
});

describe('top-edge exits near the bay', () => {
  it('change lanes gently instead of spinning sideways', () => {
    for (let b = 0; b < L.totalBays; b++) {
      for (let x = 0.5; x < L.lotW; x += 0.25) {
        if (Math.abs(L.bayX[b] - x) >= 1.6) continue;
        const p = dispatchPath(L, { x, y: 3 }, DIR_VECS[0], b, 3.2);
        for (let s = 0; s <= p.length; s += 0.05) {
          const a = Math.abs(Math.atan2(Math.sin(p.at(s).angle), Math.cos(p.at(s).angle)));
          expect(a).toBeLessThan((60 * Math.PI) / 180);
        }
        // waiting nose stays out of the bay (bodies ride the path: nose at s + length/2)
        expect(p.at(p.marks.hold + 1.6).y).toBeGreaterThanOrEqual(L.bayBottom);
        // body pose starts exactly at the parking spot and ends parked nose-up
        const b0 = bodyPose(p, 0, 3.2);
        expect(b0.x).toBeCloseTo(x, 2);
        expect(b0.y).toBeCloseTo(3, 2);
        const b1 = bodyPose(p, p.length, 3.2);
        expect(Math.abs(b1.x - L.bayX[b])).toBeLessThan(0.02);
        expect(Math.abs(b1.angle)).toBeLessThan(0.02);
      }
    }
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import { Generator } from "../js/views/pmvgen.js";

const noop = () => {};
const clips = n => Array.from({length: n}, () => ({kind: "image", key: Symbol(), w: 640, h: 360}));

// Drive the real beat, clip selection and packing code without a browser or media decoder.
function show(layouts, maxScreens = 16) {
  const beats = Array.from({length: 64}, (_, k) => k / 2);
  return Object.assign(Object.create(Generator.prototype), {
    S: {maxScreens, fx: {}, cut: "auto"}, layouts, layout: layouts[0],
    song: {beats, bpm: 120, energy: beats.map(() => 1)},
    bars: {downbeat: beats.map((_, k) => k % 4 === 0), phrase: [], pos: beats.map((_, k) => k % 4)},
    W: 1280, H: 720, groups: clips(1), ready: [], leave: {}, slots: [{g: 0, w: 1280, h: 720}],
    st: {}, log: [], events: [], cutT: [0], cutK: [0], cuts: 0, nextGroup: 0,
    tileCount: 1, layoutStep: 0, layoutBeat: 0, layoutHold: 8, lastDrop: 0, lastCut: 0,
    comp: new Proxy({}, {get: () => noop}), pulseFor: noop, fillPool: noop,
    syncVoices: noop, release: noop, remember: noop, varietyPenalty: () => 0,
  });
}

for (const wall of ["mosaic", "smm"]) {
  test(wall + " grows from three to sixteen as clips arrive", () => {
    const g = show(["tri", wall]);
    g.groups = clips(3);
    g.S.minBeats = 16;
    g.song.energy.fill(0, 0, 16);
    g.onBeat(16, 8);
    assert.equal(g.layout, wall);
    assert.equal(g.groups.length, 3);
    const first = g.groups[0];
    for (let k = 17; k <= 29; k++) {
      g.ready.push(...clips(1));
      g.onBeat(k, k / 2);
      assert.equal(g.groups[0], first);
      assert.equal(g.slots.length, k - 13);
    }
    assert.equal(new Set(g.groups).size, 16);
    assert.deepEqual(g.slots.map(s => s.g), Array.from({length: 16}, (_, i) => i));
    assert.ok(g.slots.every(s => s.w > 1 && s.h > 1 && s.x >= 0 && s.y >= 0));
  });

  test(wall + " respects every slider value and shrinks on quiet phrases", () => {
    for (let n = 1; n <= 16; n++) {
      const g = show([wall], n);
      g.ready = clips(16);
      g.song.energy.fill(0, 0, 8);
      g.lastDrop = -99;
      g.bars.phrase[8] = true;
      g.onBeat(8, 4);
      assert.equal(g.groups.length, n);
      g.song.energy[16] = 0;
      g.bars.phrase[16] = true;
      g.onBeat(16, 8);
      assert.equal(g.groups.length, 1);
    }
  });
}

test("a drop keeps its target as the next beats settle", () => {
  const g = show(["full", "mosaic", "smm"]);
  g.song.energy.fill(0);
  g.song.energy.fill(0.7, 16);
  g.ready = clips(2);
  g.onBeat(16, 8);
  g.ready = clips(13);
  g.onBeat(17, 8.5);
  assert.equal(g.slots.length, 16);
});

test("templates and fixed layouts keep their own screen counts", () => {
  for (const tpl of [true, false]) {
    const g = show(tpl ? ["tri", "mosaic"] : ["tri"]);
    g.tpl = tpl;
    g.groups = clips(3);
    g.ready = clips(16);
    g.onBeat(8, 4);
    assert.equal(g.layout, "tri");
    assert.equal(g.groups.length, 3);
  }
});

test("rendering waits for the drop even if four clips are already ready", async () => {
  const g = show(["full", "mosaic"]);
  g.song.energy.fill(0);
  g.song.energy[16] = 0.7;
  Object.assign(g, {bi: 16, rpos: 8, ready: clips(4), preparing: 1, rendering: true});
  setTimeout(() => { g.ready.push(...clips(11)); g.preparing = 0; }, 5);
  await g.waitSupply();
  g.onBeat(16, 8);
  assert.equal(g.slots.length, 16);
});

test("the queue can preload sixteen clips without raising concurrent decoder use", async () => {
  const g = show(["full", "smm"]);
  delete g.fillPool;
  g.preparing = 0;
  let peak = 0;
  g.prepareOne = async () => {
    peak = Math.max(peak, g.preparing);
    return clips(1)[0];
  };
  g.fillPool();
  for (let i = 0; i < 100 && g.ready.length < 16; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(g.ready.length, 16);
  assert.equal(peak, 3);
});

function playBars(energy, pace, layouts = ["full", "duo", "tri", "trim", "kaleido", "quad", "mosaic", "smm"]) {
  const g = show(layouts);
  g.lastDrop = -99;
  g.song.energy = energy;
  g.song.pace = pace;
  const counts = [];
  for (let k = 0; k < energy.length; k++) {
    g.ready = clips(16);
    g.onBeat(k, k / 2);
    if (k % 4 === 0) counts.push(g.slots.length);
  }
  return counts;
}

test("sustained loud music alternates small and large layouts without a peak", () => {
  for (const layouts of [undefined, ["mosaic"], ["smm", "full"]]) {
    const counts = playBars(Array(64).fill(1), undefined, layouts);
    for (const n of [1, 2, 3, 5, 6]) assert.ok(counts.includes(n), counts);
    assert.ok(Math.max(...counts) >= 10 && Math.max(...counts) < 16, counts);
  }
});

test("a big drop peaks for one bar and a breakdown returns to fullscreen", () => {
  const energy = Array(64).fill(0.1);
  energy.fill(0.95, 16, 36);
  const counts = playBars(energy);
  assert.deepEqual(counts.slice(0, 4), [1, 1, 1, 1]);
  assert.equal(counts[4], 16);
  assert.ok(counts[5] < 16);
  assert.ok(counts.slice(9).every(n => n === 1), counts);
});

test("slower rhythm uses fewer screens even at the same volume", () => {
  const energy = Array(64).fill(0.8);
  const slow = playBars(energy, Array(64).fill(0));
  const fast = playBars(energy, Array(64).fill(1));
  assert.ok(Math.max(...slow) < Math.max(...fast));
});

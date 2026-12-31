// Ultiplay layout math for UltiPMV.
// Mosaic is the aspect-aware packer from Ultiplay's Ratio Mode
// (_pack_ratio_layout and the strip helpers). Screen Maximize is the
// designed rectangle presets from _arrange_players_in_smm, scaled to
// the canvas. Both return rectangles; the generator draws them.

const clampAspect = (a) => {
  const n = Number(a);
  return Number.isFinite(n) && n > 0.05 ? n : 16 / 9;
};

function bestContiguousPartition(weights, k) {
  const n = weights.length;
  if (k < 1 || k > n) return null;
  if (k === 1) return [[0, n]];
  if (k === n) return weights.map((_, i) => [i, i + 1]);

  const total = weights.reduce((a, b) => a + b, 0);
  const maxW = Math.max(...weights);
  let lo = Math.max(maxW, total / k);
  let hi = total;

  const greedyPack = (threshold) => {
    let strips = 1;
    let cur = 0;
    for (const w of weights) {
      if (w > threshold + 1e-9) return null;
      if (cur + w > threshold + 1e-9) {
        strips += 1;
        cur = w;
      } else cur += w;
    }
    return strips;
  };

  for (let i = 0; i < 60 && hi - lo > 1e-6; i++) {
    const mid = (lo + hi) / 2;
    const r = greedyPack(mid);
    if (r != null && r <= k) hi = mid;
    else lo = mid;
  }

  const threshold = hi;
  const strips = [];
  let start = 0;
  let cur = 0;
  weights.forEach((w, i) => {
    if (cur + w > threshold + 1e-9 && i > start) {
      strips.push([start, i]);
      start = i;
      cur = w;
    } else cur += w;
  });
  strips.push([start, n]);

  while (strips.length < k) {
    let biggestI = -1;
    let biggestSum = -1;
    strips.forEach(([s, e], i) => {
      if (e - s > 1) {
        const sm = weights.slice(s, e).reduce((a, b) => a + b, 0);
        if (sm > biggestSum) {
          biggestSum = sm;
          biggestI = i;
        }
      }
    });
    if (biggestI < 0) break;
    const [s, e] = strips[biggestI];
    let bestSplit = s + 1;
    let bestDiff = Infinity;
    let running = 0;
    for (let j = s; j < e - 1; j++) {
      running += weights[j];
      const diff = Math.abs(running - (biggestSum - running));
      if (diff < bestDiff) {
        bestDiff = diff;
        bestSplit = j + 1;
      }
    }
    strips.splice(biggestI, 1, [s, bestSplit], [bestSplit, e]);
  }

  while (strips.length > k) {
    let smallestI = 0;
    let smallestPair = Infinity;
    for (let i = 0; i < strips.length - 1; i++) {
      const pair = weights.slice(strips[i][0], strips[i + 1][1]).reduce((a, b) => a + b, 0);
      if (pair < smallestPair) {
        smallestPair = pair;
        smallestI = i;
      }
    }
    const s1 = strips[smallestI][0];
    const e2 = strips[smallestI + 1][1];
    strips.splice(smallestI, 2, [s1, e2]);
  }
  return strips;
}

function layOutRowStrips(canvasW, canvasH, aspects, strips) {
  const n = aspects.length;
  const rows = strips.map(([s, e]) => {
    const row = [];
    for (let i = s; i < e; i++) row.push(i);
    return row;
  });
  const rowSums = rows.map((row) => row.reduce((a, i) => a + aspects[i], 0));
  if (rowSums.some((s) => s <= 0.01)) return null;
  const rawH = rowSums.map((s) => canvasW / s);
  const totalRaw = rawH.reduce((a, b) => a + b, 0);
  let rowHeights;
  let y;
  if (totalRaw >= canvasH) {
    const scale = canvasH / totalRaw;
    rowHeights = rawH.map((h) => h * scale);
    y = 0;
  } else {
    rowHeights = rawH.slice();
    y = (canvasH - totalRaw) / 2;
  }
  const positions = new Array(n);
  rows.forEach((row, r) => {
    const rowH = rowHeights[r];
    const widths = row.map((i) => rowH * aspects[i]);
    const rowW = widths.reduce((a, b) => a + b, 0);
    let x = (canvasW - rowW) / 2;
    row.forEach((i, k) => {
      const w = widths[k];
      positions[i] = { x, y, w, h: rowH };
      x += w;
    });
    y += rowH;
  });
  return positions;
}

function layOutColStrips(canvasW, canvasH, aspects, strips) {
  const n = aspects.length;
  const cols = strips.map(([s, e]) => {
    const col = [];
    for (let i = s; i < e; i++) col.push(i);
    return col;
  });
  const recip = cols.map((col) => col.reduce((a, i) => a + 1 / aspects[i], 0));
  if (recip.some((s) => s <= 0.01)) return null;
  const rawW = recip.map((s) => canvasH / s);
  const totalRaw = rawW.reduce((a, b) => a + b, 0);
  let colWidths;
  let x;
  if (totalRaw >= canvasW) {
    const scale = canvasW / totalRaw;
    colWidths = rawW.map((w) => w * scale);
    x = 0;
  } else {
    colWidths = rawW.slice();
    x = (canvasW - totalRaw) / 2;
  }
  const positions = new Array(n);
  cols.forEach((col, c) => {
    const colW = colWidths[c];
    const heights = col.map((i) => colW / aspects[i]);
    const colH = heights.reduce((a, b) => a + b, 0);
    let y = (canvasH - colH) / 2;
    col.forEach((i, k) => {
      const h = heights[k];
      positions[i] = { x, y, w: colW, h };
      y += h;
    });
    x += colW;
  });
  return positions;
}

function packStrips(canvasW, canvasH, aspects, numStrips, orientation) {
  const n = aspects.length;
  if (numStrips < 1 || numStrips > n) return null;
  if (aspects.some((a) => a <= 0.01)) return null;
  const weights = orientation === "rows" ? aspects.slice() : orientation === "cols" ? aspects.map((a) => 1 / a) : null;
  if (!weights) return null;
  const strips = bestContiguousPartition(weights, numStrips);
  if (!strips || strips.length !== numStrips) return null;
  return orientation === "rows"
    ? layOutRowStrips(canvasW, canvasH, aspects, strips)
    : layOutColStrips(canvasW, canvasH, aspects, strips);
}

function packScore(positions, canvasW, canvasH) {
  if (!positions || !positions.length) return 0;
  const areas = positions.map((p) => p.w * p.h);
  const total = areas.reduce((a, b) => a + b, 0);
  const fill = Math.min(1, total / Math.max(1, canvasW * canvasH));
  const mn = Math.min(...areas);
  const mx = Math.max(...areas);
  const balance = mx > 0 ? mn / mx : 0;
  let bonus = 0;
  if (fill >= 0.95) bonus = 1;
  else if (fill > 0.8) bonus = (fill - 0.8) / 0.15;
  return fill * 0.7 + bonus * 0.2 + balance * 0.1;
}

/** Aspect-aware mosaic. `aspects` stay in order. Rects may letterbox. */
export function packMosaic(canvasW, canvasH, aspects) {
  const W = canvasW;
  const H = canvasH;
  const list = (aspects || []).map(clampAspect);
  const n = list.length;
  if (!n || W < 10 || H < 10) return [];
  if (n === 1) {
    const ar = list[0];
    const canvasAr = W / Math.max(1, H);
    if (canvasAr > ar) {
      const h = H;
      const w = h * ar;
      return [{ x: (W - w) / 2, y: 0, w, h }];
    }
    const w = W;
    const h = w / ar;
    return [{ x: 0, y: (H - h) / 2, w, h }];
  }

  let stripCounts;
  if (n <= 40) stripCounts = Array.from({ length: n }, (_, i) => i + 1);
  else {
    const base = Math.round(Math.sqrt(n));
    const cand = new Set();
    for (let i = 1; i <= Math.min(n, 14); i++) cand.add(i);
    for (let i = Math.max(1, base - 3); i <= Math.min(n, base + 6); i++) cand.add(i);
    const step = Math.max(1, Math.floor(n / 20));
    for (let i = 1; i <= n; i += step) cand.add(i);
    cand.add(n);
    stripCounts = [...cand].sort((a, b) => a - b);
  }

  let best = null;
  let bestScore = -1;
  for (const num of stripCounts) {
    for (const orientation of ["rows", "cols"]) {
      const positions = packStrips(W, H, list, num, orientation);
      if (!positions) continue;
      const score = packScore(positions, W, H);
      if (score > bestScore) {
        bestScore = score;
        best = positions;
      }
    }
  }
  return best || packStrips(W, H, list, 1, "rows") || [];
}

function scaleRects(layouts, refW, refH, W, H) {
  const sx = W / refW;
  const sy = H / refH;
  return layouts.map(([x, y, w, h]) => ({ x: x * sx, y: y * sy, w: w * sx, h: h * sy }));
}

/** Quad core plus mini overlays, used when Ultiplay has no hand-tuned count. */
function smmGenerated(n, refW, refH) {
  const miniW = Math.floor(refW / 6);
  const miniH = Math.floor(refH / 6);
  const hw = Math.floor(refW / 2);
  const hh = Math.floor(refH / 2);
  const core = [
    [0, 0, hw, hh],
    [hw, 0, refW - hw, hh],
    [0, hh, hw, refH - hh],
    [hw, hh, refW - hw, refH - hh],
  ];
  const spots = [
    [hw - miniW, 0, miniW, miniH],
    [hw, 0, miniW, miniH],
    [hw - miniW, refH - miniH, miniW, miniH],
    [hw, refH - miniH, miniW, miniH],
    [0, hh - miniH, miniW, miniH],
    [0, hh, miniW, miniH],
    [refW - miniW, hh - miniH, miniW, miniH],
    [refW - miniW, hh, miniW, miniH],
    [0, 0, miniW, miniH],
    [refW - miniW, 0, miniW, miniH],
    [0, refH - miniH, miniW, miniH],
    [refW - miniW, refH - miniH, miniW, miniH],
    [(refW - miniW) / 2, (refH - miniH) / 2, miniW, miniH],
  ];
  let extra = 0;
  while (core.length + spots.length < n && extra < 80) {
    const col = extra % 5;
    const row = 1 + Math.floor(extra / 5);
    spots.push([Math.min(refW - miniW, col * miniW), Math.min(refH - miniH, row * miniH), miniW, miniH]);
    extra++;
  }
  return core.concat(spots).slice(0, n);
}

/**
 * Screen Maximize rectangles for `n` screens, in Ultiplay's preset order
 * (large frames first, overlays after so they paint on top).
 */
export function smmRects(n, canvasW, canvasH) {
  const count = Math.max(1, n | 0);
  const W = Math.max(10, canvasW);
  const H = Math.max(10, canvasH);
  const RW = 1920;
  const RH = 1200;
  const hw = RW / 2;
  const hh = RH / 2;
  const miniW = RW / 6;
  const miniH = RH / 6;
  const cx = (RW - miniW) / 2;
  const cy = (RH - miniH) / 2;

  if (count === 1) return scaleRects([[0, 0, RW, RH]], RW, RH, W, H);
  if (count === 2) return scaleRects([[0, 0, RW, hh], [0, hh, RW, hh]], RW, RH, W, H);
  if (count === 3) {
    const top = Math.round(RH * 0.6);
    return scaleRects([[0, 0, RW, top], [0, top, hw, RH - top], [hw, top, hw, RH - top]], RW, RH, W, H);
  }
  if (count === 4) {
    return scaleRects(
      [[0, 0, hw, hh], [hw, 0, hw, hh], [0, hh, hw, hh], [hw, hh, hw, hh]],
      RW, RH, W, H,
    );
  }
  if (count === 5) {
    const halfH = Math.min(RH / 2, 600);
    const sw = RW / 6;
    const sh = RH / 6;
    return scaleRects([
      [0, 0, hw, halfH],
      [hw, 0, hw, halfH],
      [0, halfH, hw, halfH],
      [hw, halfH, hw, halfH],
      [(RW - sw) / 2, (RH - sh) / 2, sw, sh],
    ], RW, RH, W, H);
  }
  if (count === 6) {
    const sideY = (RH - miniH) / 2;
    return scaleRects([
      [0, 0, hw, hh],
      [hw, 0, hw, hh],
      [0, hh, hw, hh],
      [hw, hh, hw, hh],
      [0, sideY, miniW, miniH],
      [RW - miniW, sideY, miniW, miniH],
    ], RW, RH, W, H);
  }
  if (count === 7) {
    const sideW = 319;
    const sideH = 179;
    const centerW = 380;
    const centerH = 213;
    const refW = 1920;
    const refH = 1080;
    return scaleRects([
      [0, 0, 960, 540],
      [960, 0, 960, 540],
      [0, 540, 960, 540],
      [960, 540, 960, 540],
      [(refW - centerW) / 2, (refH - centerH) / 2, centerW, centerH],
      [0, (refH - sideH) / 2, sideW, sideH],
      [refW - sideW, (refH - sideH) / 2, sideW, sideH],
    ], refW, refH, W, H);
  }
  if (count === 8) {
    const refW = 1920;
    const refH = 1080;
    const ow = 307;
    const oh = 157;
    return scaleRects([
      [0, 0, 960, 540],
      [960, 0, 960, 540],
      [0, 540, 960, 540],
      [960, 540, 960, 540],
      [refW - ow, refH - oh, ow, oh],
      [0, refH - oh, ow, oh],
      [0, 0, ow, oh],
      [refW - ow, 0, ow, oh],
    ], refW, refH, W, H);
  }
  if (count === 9) {
    return scaleRects([
      [0, 0, hw, hh],
      [hw, 0, hw, hh],
      [0, hh, hw, hh],
      [hw, hh, hw, hh],
      [0, 0, miniW, miniH],
      [RW - miniW, 0, miniW, miniH],
      [0, RH - miniH, miniW, miniH],
      [RW - miniW, RH - miniH, miniW, miniH],
      [cx, cy, miniW, miniH],
    ], RW, RH, W, H);
  }
  if (count === 10) {
    const sideY = (RH - miniH) / 2;
    return scaleRects([
      [0, 0, hw, hh],
      [hw, 0, hw, hh],
      [0, hh, hw, hh],
      [hw, hh, hw, hh],
      [0, 0, miniW, miniH],
      [RW - miniW, 0, miniW, miniH],
      [0, RH - miniH, miniW, miniH],
      [RW - miniW, RH - miniH, miniW, miniH],
      [0, sideY, miniW, miniH],
      [RW - miniW, sideY, miniW, miniH],
    ], RW, RH, W, H);
  }
  if (count === 11) {
    const midY = (RH - miniH) / 2;
    return scaleRects([
      [0, 0, hw, hh],
      [hw, 0, hw, hh],
      [0, hh, hw, hh],
      [hw, hh, hw, hh],
      [0, 0, miniW, miniH],
      [RW - miniW, 0, miniW, miniH],
      [0, RH - miniH, miniW, miniH],
      [RW - miniW, RH - miniH, miniW, miniH],
      [cx, midY, miniW, miniH],
      [0, midY, miniW, miniH],
      [RW - miniW, midY, miniW, miniH],
    ], RW, RH, W, H);
  }
  if (count === 13) {
    const topLeftX = hw - miniW;
    const topRightX = hw;
    return scaleRects([
      [0, 0, hw, hh],
      [hw, 0, hw, hh],
      [0, hh, hw, hh],
      [hw, hh, hw, hh],
      [topLeftX, 0, miniW, miniH],
      [topRightX, 0, miniW, miniH],
      [topLeftX, RH - miniH, miniW, miniH],
      [topRightX, RH - miniH, miniW, miniH],
      [0, RH - miniH, miniW, miniH],
      [cx, cy, miniW, miniH],
      [RW - miniW, RH - miniH, miniW, miniH],
      [RW - miniW, 0, miniW, miniH],
      [0, 0, miniW, miniH],
    ], RW, RH, W, H);
  }
  return scaleRects(smmGenerated(count, RW, RH), RW, RH, W, H);
}

// Alternate close-ups and wider layouts. Scale the accents to the current
// musical intensity, keeping headroom for a drop even on sustained loud tracks.
const accents = [0.1, 0.45, 0.2, 0.9, 0.4, 0, 0.3, 0.7];

export function tileCountFor(energy, drop, maxScreens, step = 0, pace = energy) {
  const max = Math.max(1, Math.min(16, maxScreens | 0 || 8));
  if (drop) return max;
  const intensity = Math.max(0, Math.min(1, 0.7 * energy + 0.3 * pace));
  if (intensity < 0.2 || max === 1) return 1;
  const ceiling = Math.min(max - 1, 1 + Math.round((max - 1) * 0.7 * intensity ** 1.5));
  return 1 + Math.round((ceiling - 1) * accents[step % accents.length]);
}

export function rectsOverlap(slots) {
  for (let i = 0; i < slots.length; i++) {
    const a = slots[i];
    for (let j = i + 1; j < slots.length; j++) {
      const b = slots[j];
      const overlap = a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
      if (overlap) return true;
    }
  }
  return false;
}

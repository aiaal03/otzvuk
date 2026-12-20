globalThis.WallFit = (() => {
  "use strict";

  const rad = Math.PI / 180;
  const minRadius = 0.25;
  const maxRadius = 0.70;
  const matchWindow = 0.11;

  function bearings(raw) {
    const points = [];
    if (!Array.isArray(raw)) return points;
    for (const p of raw.slice(-72).reverse()) {
      if (!Number.isFinite(p?.yaw) || !Array.isArray(p.peaks) || p.peaks.length > 16) continue;
      const x = Math.sin(p.yaw);
      const y = Math.cos(p.yaw);
      if (points.some(q => q.x * x + q.y * y > Math.cos(8 * rad))) continue;
      const peaks = p.peaks.filter(peak =>
        Number.isFinite(peak?.distance) && peak.distance >= 0.5 && peak.distance <= 6
        && Number.isFinite(peak.strength) && peak.strength > 0 && peak.strength <= 1
      );
      if (peaks.length) points.push({ x, y, yaw: Math.atan2(x, y), peaks });
    }
    return points.sort((a, b) => a.yaw - b.yaw);
  }

  function coverage(points) {
    let gap = points[0].yaw + 2 * Math.PI - points[points.length - 1].yaw;
    for (let i = 1; i < points.length; i++) {
      gap = Math.max(gap, points[i].yaw - points[i - 1].yaw);
    }
    return 2 * Math.PI - gap;
  }

  function nearest(p, distance, window) {
    let closest;
    for (const peak of p.peaks) {
      const error = Math.abs(peak.distance - distance);
      if (error < window) {
        window = error;
        closest = peak;
      }
    }
    return closest;
  }

  function seeds(points, minimum, local) {
    const bin = 0.04;
    const votes = new Float32Array(172);
    const candidates = [];
    for (let i = -11; i <= 11; i++) {
      const ax = i * 0.065;
      for (let j = -11; j <= 11; j++) {
        const ay = j * 0.065;
        const radius = Math.hypot(ax, ay);
        if (radius < minRadius - 0.04 || radius > maxRadius + 0.04) continue;
        votes.fill(0);
        for (const p of points) {
          const shift = ax * p.x + ay * p.y;
          if (local && shift < 0) continue;
          for (const peak of p.peaks) {
            const offset = shift + peak.distance;
            const index = Math.round(offset / bin);
            for (let k = Math.max(0, index - 2); k <= index + 2; k++) {
              votes[k] += (1 - ((bin * k - offset) / matchWindow) ** 2) ** 2;
            }
          }
        }
        for (let k = Math.ceil(radius / bin); k < votes.length - 1; k++) {
          const score = votes[k];
          if (score >= 0.72 * minimum && score >= votes[k - 1] && score > votes[k + 1]) {
            candidates.push({ ax, ay, d: k * bin, score, local });
          }
        }
      }
    }
    const distinct = [];
    for (const c of candidates.sort((a, b) => b.score - a.score)) {
      if (distinct.some(q => Math.abs(q.d - c.d) < 0.08
          && Math.abs(q.ax - c.ax) < 0.08 && Math.abs(q.ay - c.ay) < 0.08)) continue;
      distinct.push(c);
      if (distinct.length === 96) break;
    }
    return distinct;
  }

  function refine(points, { ax, ay, d, local }) {
    for (let k = 0; k < 6; k++) {
      let sum = 0, x = 0, y = 0, r = 0;
      let xx = 0, yy = 0, xy = 0, xr = 0, yr = 0;
      for (const p of points) {
        if (local && ax * p.x + ay * p.y < 0) continue;
        const expected = d - ax * p.x - ay * p.y;
        const peak = nearest(p, expected, local && k > 1 ? 0.07 : matchWindow);
        if (!peak) continue;
        const weight = 0.035 / Math.max(0.035, Math.abs(peak.distance - expected));
        sum += weight;
        x += p.x * weight;
        y += p.y * weight;
        r += peak.distance * weight;
        xx += p.x * p.x * weight;
        yy += p.y * p.y * weight;
        xy += p.x * p.y * weight;
        xr += p.x * peak.distance * weight;
        yr += p.y * peak.distance * weight;
      }
      if (sum < 4) return;
      xx -= x * x / sum;
      yy -= y * y / sum;
      xy -= x * y / sum;
      xr -= x * r / sum;
      yr -= y * r / sum;
      const variance = (xx + yy - Math.hypot(xx - yy, 2 * xy)) / (2 * sum);
      if (variance < (local ? 0.028 : 0.07)) return;
      const determinant = xx * yy - xy * xy;
      ax = (xy * yr - yy * xr) / determinant;
      ay = (xy * xr - xx * yr) / determinant;
      d = (r + ax * x + ay * y) / sum;
    }
    const radius = Math.hypot(ax, ay);
    if (radius < minRadius - 0.015 || radius > maxRadius + 0.015 || d <= radius) return;
    return { nx: ax / radius, ny: ay / radius, d, radius, local };
  }

  function tracksRotation(points, matches, local) {
    const ranges = matches.map(m => m.peak.distance).sort((a, b) => a - b);
    if (ranges[ranges.length - 2] - ranges[1] < (local ? 0.18 : 0.23)) return false;
    let persistence = 0;
    for (const range of ranges) {
      let shifted = 0, unchanged = 0;
      for (const p of points) {
        if (Math.abs(p.expected - range) < (local ? 0.105 : 0.15)) continue;
        shifted++;
        if (nearest(p, range, local ? 0.065 : 0.075)) unchanged++;
      }
      persistence += shifted ? unchanged / shifted : 1;
    }
    return persistence < matches.length * (local ? 0.38 : 0.46);
  }

  function bracketsClosest(matches, radius) {
    const angles = matches.map(m => Math.atan2(m.tangent, m.projection * radius)).sort((a, b) => a - b);
    const first = angles[0];
    const last = angles[angles.length - 1];
    if (first > -54 * rad || last < 54 * rad || last - first < 132 * rad) return false;
    if (angles[1] > -38 * rad || angles[angles.length - 2] < 38 * rad) return false;
    if (!angles.some(a => Math.abs(a) < 17 * rad)) return false;
    return angles.every((a, i) => !i || a - angles[i - 1] < 42 * rad);
  }

  function hasSharedDrift(matches) {
    const counts = new Map();
    for (const { peak, varying } of matches) {
      const bins = new Set();
      for (const q of varying) {
        const gap = Math.abs(q.distance - peak.distance);
        if (gap < 0.12) continue;
        const bin = Math.floor(gap / 0.045);
        bins.add(bin);
        bins.add(bin + 1);
      }
      for (const bin of bins) {
        const count = (counts.get(bin) ?? 0) + 1;
        if (count >= 0.65 * matches.length) return true;
        counts.set(bin, count);
      }
    }
    return false;
  }

  function evaluate(points, plane, minimum) {
    if (!plane) return;
    const { nx, ny, d, radius, local } = plane;
    const matches = [];
    let squaredError = 0;
    let density = 0;
    let total = 0;
    for (const p of points) {
      const projection = nx * p.x + ny * p.y;
      p.expected = d - radius * projection;
      if (local && projection < 0) continue;
      total++;
      const peak = nearest(p, p.expected, local ? 0.07 : matchWindow);
      const nearby = p.peaks.filter(q => q !== peak && Math.abs(q.distance - p.expected) < 0.75).length;
      const close = p.peaks.filter(q => q !== peak && Math.abs(q.distance - p.expected) < 0.32).length;
      density += Math.max(0.67, close / 0.75, nearby / 1.5, p.peaks.length / 5.5);
      if (!peak) continue;
      const delta = peak.distance - p.expected;
      squaredError += delta * delta;
      matches.push({ peak, varying: p.varying, delta, projection, yaw: p.yaw, tangent: radius * (nx * p.y - ny * p.x) });
    }
    const support = matches.length;
    if (local) {
      if (support < 10 || support < 0.7 * total || !bracketsClosest(matches, radius)
          || squaredError > support * 0.028 ** 2) return;
    } else if (support < minimum || coverage(matches) < 180 * rad - 1e-6
               || squaredError > support * 0.045 ** 2) return;
    const sigma = Math.max(0.015, Math.sqrt(squaredError / (support - 3)));
    const contrast = total / (density * sigma * Math.sqrt(2 * Math.PI));
    let score = (total - support) * Math.log(0.30);
    for (const { delta } of matches) {
      score += Math.log(0.30 + 0.70 * contrast * Math.exp(-0.5 * (delta / sigma) ** 2));
    }
    if (score < (local ? 21 : 17) || !tracksRotation(points, matches, local) || hasSharedDrift(matches)) return;
    const tangents = matches.map(m => m.tangent);
    const contact = t => [d * nx - t * ny, d * ny + t * nx];
    return {
      nx, ny, d, radius, support, score, matches, local,
      start: contact(Math.min(...tangents)), end: contact(Math.max(...tangents))
    };
  }

  function independent(planes) {
    const selected = [];
    const used = new Set();
    for (const p of planes.sort((a, b) => b.score - a.score)) {
      if (selected.some(q => p.nx * q.nx + p.ny * q.ny > 0.96 && Math.abs(q.d - p.d) < 0.20)) continue;
      if (p.matches.filter(m => used.has(m.peak)).length > p.support / 2) continue;
      selected.push(p);
      for (const m of p.matches) used.add(m.peak);
    }
    return selected;
  }

  function solve(raw) {
    const points = bearings(raw);
    if (points.length < 10 || coverage(points) < 132 * rad - 1e-6) return [];
    for (const p of points) {
      p.varying = p.peaks.filter(q =>
        points.filter(other => nearest(other, q.distance, 0.036)).length < 0.78 * points.length
      );
    }
    const minimum = Math.max(10, Math.ceil(0.6 * points.length));
    const candidates = seeds(points, 10, true);
    if (points.length >= 12 && coverage(points) >= 210 * rad - 1e-6) {
      candidates.push(...seeds(points, minimum, false));
    }
    const planes = independent(candidates
      .map(seed => evaluate(points, refine(points, seed), minimum)).filter(Boolean));
    if (!planes.length) return [];
    const radii = planes.map(p => p.radius).sort((a, b) => a - b);
    const median = (radii[Math.floor((radii.length - 1) / 2)] + radii[Math.floor(radii.length / 2)]) / 2;
    const radius = Math.max(minRadius, Math.min(maxRadius, median));
    const agreed = [];
    for (const p of planes) {
      if (Math.abs(p.radius - radius) > 0.045) continue;
      const mean = p.matches.reduce((sum, m) => sum + m.projection, 0) / p.support;
      const d = p.d + (radius - p.radius) * mean;
      const fit = evaluate(points, { nx: p.nx, ny: p.ny, d, radius, local: p.local }, minimum);
      if (fit) agreed.push(fit);
    }
    if (agreed.length <= planes.length / 2) return [];
    return agreed.filter(p => !agreed.some(q =>
      q !== p && [p.start, p.end].every(([x, y]) => q.nx * x + q.ny * y > q.d + 0.08)
    )).map(({ nx, ny, d, start, end, support }) => ({ nx, ny, d, radius, start, end, support }));
  }

  return Object.freeze({ solve });
})();

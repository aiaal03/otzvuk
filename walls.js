globalThis.WallFit = (() => {
  "use strict";

  const minPositions = 6;
  const matchRadius = 0.12;

  function positions(raw) {
    const points = [];
    if (!Array.isArray(raw) || raw.length > 32) return points;
    for (const point of raw) {
      if (!Number.isFinite(point?.x) || !Number.isFinite(point.y)
          || Math.abs(point.x) > 100 || Math.abs(point.y) > 100
          || !Array.isArray(point.peaks) || point.peaks.length > 16) continue;
      if (points.some(p => Math.hypot(p.x - point.x, p.y - point.y) < 0.12)) continue;
      const peaks = point.peaks.filter(peak =>
        Number.isFinite(peak?.distance) && peak.distance >= 0.5 && peak.distance <= 6
        && Number.isFinite(peak.strength) && peak.strength > 0 && peak.strength <= 1
      ).map(peak => ({ distance: peak.distance }));
      points.push({ x: point.x, y: point.y, peaks });
    }
    return points;
  }

  function nearest(point, distance, radius) {
    let closest;
    for (const peak of point.peaks) {
      const error = Math.abs(peak.distance - distance);
      if (error < radius) {
        closest = peak;
        radius = error;
      }
    }
    return closest;
  }

  function centroid(points) {
    let x = 0;
    let y = 0;
    for (const p of points) {
      x += p.x;
      y += p.y;
    }
    return { x: x / points.length, y: y / points.length };
  }

  function minorVariance(points) {
    const center = centroid(points);
    let xx = 0;
    let xy = 0;
    let yy = 0;
    for (const point of points) {
      const x = point.x - center.x;
      const y = point.y - center.y;
      xx += x * x;
      xy += x * y;
      yy += y * y;
    }
    return (xx + yy - Math.hypot(xx - yy, 2 * xy)) / (2 * points.length);
  }

  function seeds(points, minimum) {
    const radius = Math.max(...points.map(p => Math.hypot(p.x, p.y)));
    const steps = Math.min(720, Math.max(180, Math.ceil(150 * radius)));
    const candidates = [];
    for (let i = 0; i < steps; i++) {
      const angle = i * 2 * Math.PI / steps;
      const nx = Math.cos(angle);
      const ny = Math.sin(angle);
      const offsets = new Set();
      let boundary = 0;
      for (const p of points) {
        p.projection = nx * p.x + ny * p.y;
        boundary = Math.max(boundary, p.projection);
        for (const peak of p.peaks) {
          offsets.add(Math.round((p.projection + peak.distance) / 0.04) * 0.04);
        }
      }
      for (const d of offsets) {
        if (d <= boundary) continue;
        let support = 0;
        let score = 0;
        for (const p of points) {
          const predicted = d - p.projection;
          const peak = nearest(p, predicted, matchRadius);
          if (!peak) continue;
          support++;
          score += (1 - ((peak.distance - predicted) / matchRadius) ** 2) ** 2;
        }
        if (support >= minimum && score >= 0.72 * minimum) {
          candidates.push({ angle, nx, ny, d, score });
        }
      }
    }
    const distinct = [];
    const angleLimit = Math.cos(6 * Math.PI / steps);
    for (const c of candidates.sort((a, b) => b.score - a.score)) {
      if (distinct.some(q => Math.abs(c.d - q.d) < 0.065
          && c.nx * q.nx + c.ny * q.ny > angleLimit)) continue;
      distinct.push(c);
      if (distinct.length === 128) break;
    }
    return distinct;
  }

  function refine(points, candidate) {
    let { angle, d } = candidate;
    for (let k = 0; k < 7; k++) {
      const nx = Math.cos(angle);
      const ny = Math.sin(angle);
      let total = 0;
      let sumT = 0;
      let sumT2 = 0;
      let sumE = 0;
      let sumTE = 0;
      for (const p of points) {
        const predicted = d - nx * p.x - ny * p.y;
        const peak = nearest(p, predicted, matchRadius);
        if (!peak) continue;
        const e = peak.distance - predicted;
        const t = nx * p.y - ny * p.x;
        const weight = 0.04 / Math.max(0.04, Math.abs(e));
        total += weight;
        sumT += weight * t;
        sumT2 += weight * t * t;
        sumE += weight * e;
        sumTE += weight * t * e;
      }
      const determinant = total * sumT2 - sumT * sumT;
      if (determinant < 0.01) break;
      const turn = (sumT * sumE - total * sumTE) / determinant;
      const shift = (sumE + sumT * turn) / total;
      angle += turn;
      d += shift;
      if (Math.abs(turn) + Math.abs(shift) < 1e-6) break;
    }
    return { nx: Math.cos(angle), ny: Math.sin(angle), d };
  }

  function tracksMovement(points, matches, { nx, ny, d }) {
    const distances = matches.map(m => m.peak.distance);
    if (Math.max(...distances) - Math.min(...distances) < 0.42) return false;
    let persistence = 0;
    for (const distance of distances) {
      let shifted = 0;
      let unchanged = 0;
      for (const p of points) {
        const predicted = d - nx * p.x - ny * p.y;
        if (Math.abs(predicted - distance) < 0.18) continue;
        shifted++;
        if (nearest(p, distance, 0.09)) unchanged++;
      }
      persistence += shifted ? unchanged / shifted : 1;
    }
    return persistence < matches.length / 2;
  }

  function evaluate(points, plane, minimum) {
    const { nx, ny, d } = plane;
    const matches = [];
    let squaredError = 0;
    let density = 0;
    for (const p of points) {
      const predicted = d - nx * p.x - ny * p.y;
      if (predicted <= 0) return;
      const peak = nearest(p, predicted, matchRadius);
      const nearby = p.peaks.filter(q => q !== peak && Math.abs(q.distance - predicted) < 1).length;
      density += Math.max(nearby / 2, p.peaks.length / 5.5);
      if (!peak) continue;
      const delta = peak.distance - predicted;
      squaredError += delta * delta;
      matches.push({ point: p, peak, delta, tangent: nx * p.y - ny * p.x });
    }
    const support = matches.length;
    if (support < minimum || minorVariance(matches.map(m => m.point)) < 0.02) return;
    const error = Math.sqrt(squaredError / support);
    if (error > 0.045) return;

    const sigma = Math.max(0.015, Math.sqrt(squaredError / (support - 2)));
    const contrast = points.length / (density * sigma * Math.sqrt(2 * Math.PI));
    let score = (points.length - support) * Math.log(0.25);
    for (const { delta } of matches) {
      score += Math.log(0.25 + 0.75 * contrast * Math.exp(-0.5 * (delta / sigma) ** 2));
    }
    if (score < 13.5 || !tracksMovement(points, matches, plane)) return;

    const tangents = matches.map(m => m.tangent);
    const contact = t => [d * nx - t * ny, d * ny + t * nx];
    return {
      nx, ny, d, support, error, score, matches,
      start: contact(Math.min(...tangents)), end: contact(Math.max(...tangents))
    };
  }

  function compatibleWalls(planes) {
    const selected = [];
    const usedPeaks = new Set();
    for (const p of planes.sort((a, b) => b.score - a.score)) {
      const overlap = p.matches.filter(m => usedPeaks.has(m.peak)).length;
      if (overlap > 0.6 * p.support) continue;
      if (selected.some(q => p.nx * q.nx + p.ny * q.ny > 0.97
          && Math.abs(q.d - p.d) < 0.2)) continue;
      selected.push(p);
      for (const m of p.matches) usedPeaks.add(m.peak);
    }
    return selected.filter(p => !selected.some(q =>
      q !== p && [p.start, p.end].every(([x, y]) => q.nx * x + q.ny * y > q.d + 0.08)
    ));
  }

  function solve(raw) {
    const points = positions(raw);
    const empty = reason => ({ walls: [], reason });
    if (points.length < minPositions) return empty("Нужны замеры хотя бы в шести разных точках.");
    if (minorVariance(points) < 0.025) {
      return empty("Распредели точки по ширине и глубине квадрата 1 × 1 м.");
    }
    const center = centroid(points);
    for (const p of points) {
      p.x -= center.x;
      p.y -= center.y;
    }
    const minimum = Math.max(minPositions, Math.ceil(points.length * 0.65));
    if (points.filter(p => p.peaks.length).length < minimum) {
      return empty("Мало точек с эхом. Попробуй провести замеры ближе к стене.");
    }
    const planes = seeds(points, minimum)
      .map(c => evaluate(points, refine(points, c), minimum))
      .filter(Boolean);
    const move = ([x, y]) => [x + center.x, y + center.y];
    const walls = compatibleWalls(planes).map(({ nx, ny, d, support, error, start, end }) => ({
      nx, ny, d: d + nx * center.x + ny * center.y, support, error,
      start: move(start), end: move(end)
    }));
    if (!walls.length) {
      return empty("Эхо не удалось связать со стенами. Проверь расстояния между точками и держи телефон на одной высоте.");
    }
    return { walls, reason: "" };
  }

  return Object.freeze({ solve });
})();

"use strict";

function createView(canvas, plan) {
  const turn = Math.PI * 2;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

  function layer(element) {
    const w = element.clientWidth;
    const h = element.clientHeight;
    if (!w || !h) return;
    const scale = Math.min(devicePixelRatio, 2.5);
    const px = Math.round(w * scale);
    const py = Math.round(h * scale);
    if (element.width !== px) element.width = px;
    if (element.height !== py) element.height = py;
    const g = element.getContext("2d");
    g.setTransform(px / w, 0, 0, py / h, px / 2, py / 2);
    g.clearRect(-w / 2, -h / 2, w, h);
    g.strokeStyle = g.fillStyle = "#fff";
    g.lineCap = "round";
    g.globalAlpha = 1;
    g.setLineDash([]);
    return {g, w, h};
  }

  function stroke(g, width, alpha) {
    g.lineWidth = width;
    g.globalAlpha = alpha;
    g.stroke();
  }

  function circle(g, radius) {
    g.beginPath();
    g.arc(0, 0, radius, 0, turn);
  }

  function glow(g, radius, strength) {
    circle(g, radius);
    stroke(g, 14, 0.042 * strength);
    stroke(g, 5, 0.16 * strength);
    stroke(g, 1.6, strength);
  }

  function radiate(g, duration, reach) {
    for (const onset of EchoDSP.pulseTimes) {
      const time = duration - onset;
      if (time <= 0 || time > 1.13) continue;
      const progress = time / 1.13;
      const radius = reduceMotion.matches ? 8 + onset * 20 : reach * progress;
      circle(g, radius);
      stroke(g, 1.1, 0.54 * (1 - progress));
    }
  }

  function echoes(g, peaks, duration, size, mapped) {
    if (duration < 0 || duration > 1.8) return;
    const grow = reduceMotion.matches ? 1 : 1 - Math.exp(-2.3 * duration);
    const fade = Math.min(1, (1.8 - duration) / 0.45) * (mapped ? 0.24 : 0.9);
    for (const peak of peaks) {
      const radius = size * grow * (0.075 + peak.distance / 8);
      const light = (0.27 + 0.73 * Math.sqrt(peak.strength)) * fade;
      circle(g, radius);
      stroke(g, 7, light * 0.1);
      stroke(g, 1.2, light);
      if (radius < 8 || mapped) continue;
      circle(g, radius - 4);
      stroke(g, 0.8, 0.37 * light);
      circle(g, radius - 7);
      g.setLineDash([0.4, 4]);
      stroke(g, 1, 0.42 * light);
      g.setLineDash([]);
    }
  }

  function confidence(wall, now) {
    return wall.seen ? Math.exp(-Math.max(0, now - wall.seen) / 4800) : 0;
  }

  function drawPlan(pose, s, now) {
    const area = layer(plan);
    if (!area) return;
    const {g, w} = area;
    const rim = w / 2 - 4;
    circle(g, rim);
    stroke(g, 1, 0.3);
    for (const point of s.points) {
      const a = point.yaw - Math.PI / 2;
      g.beginPath();
      g.arc(0, 0, rim, a - 0.038, a + 0.038);
      stroke(g, 2.2, 0.68);
    }
    const extent = Math.max(1.6, ...s.walls.map(wall => Math.hypot(wall.radius, wall.d)));
    const unit = (rim - 9) / extent;
    g.setLineDash([2.9, 3.8]);
    for (const wall of s.walls) {
      g.beginPath();
      g.moveTo(unit * wall.start[0], -unit * wall.start[1]);
      g.lineTo(unit * wall.end[0], -unit * wall.end[1]);
      stroke(g, 3, 0.52 + 0.48 * confidence(wall, now));
    }
    g.setLineDash([]);
    g.save();
    g.rotate(pose.yaw);
    g.beginPath();
    g.moveTo(0, -9);
    g.lineTo(5, 5);
    g.lineTo(0, 2.5);
    g.lineTo(-5, 5);
    g.closePath();
    g.globalAlpha = 1;
    g.fill();
    g.restore();
  }

  function surface(area, pose, wall, now) {
    const {g, w, h} = area;
    const focal = Math.max(w, h) * 0.69;
    const eyeX = wall.radius * Math.sin(pose.yaw);
    const eyeY = wall.radius * Math.cos(pose.yaw);
    function project(point, z) {
      const x = point[0] - eyeX;
      const y = point[1] - eyeY;
      const along = axis => axis[0] * x + axis[1] * y + axis[2] * z;
      const depth = along(pose.forward);
      if (depth < 0.10) return;
      return [focal * along(pose.right) / depth, -focal * along(pose.up) / depth];
    }

    const half = 0.42;
    const corners = [
      project(wall.start, half), project(wall.end, half),
      project(wall.end, -half), project(wall.start, -half)
    ];
    if (corners.some(p => !p)) return;
    if (corners.every(p => p[0] < -w / 2) || corners.every(p => p[0] > w / 2)) return;
    const light = 0.42 + 0.58 * confidence(wall, now);
    g.save();
    g.beginPath();
    g.moveTo(...corners[0]);
    for (const p of corners.slice(1)) g.lineTo(...p);
    g.closePath();
    g.clip();
    const rows = Math.max(8, Math.min(60, Math.round(
      Math.hypot(corners[0][0] - corners[3][0], corners[0][1] - corners[3][1]) / 11
    )));
    for (let j = -rows; j <= rows; j++) {
      const t = j / rows;
      const a = project(wall.start, half * t);
      const b = project(wall.end, half * t);
      g.beginPath();
      g.moveTo(...a);
      g.lineTo(...b);
      const density = Math.max(4, Math.hypot(a[0] - b[0], a[1] - b[1]) / 70);
      g.setLineDash([]);
      stroke(g, 5, 0.065 * light * (1 - t * t));
      g.setLineDash(j ? [0.6, density] : [5, 6]);
      g.lineDashOffset = j % 2 ? density * 0.5 : 0;
      stroke(g, j ? 1.6 : 2.5, light * (j ? 0.83 * (1 - t * t) : 1));
    }
    g.setLineDash([]);
    const age = (now - wall.seen) / 1000;
    if (wall.strength && age >= 0 && age < 1.8) {
      const reach = Math.hypot(w, h) / 2;
      for (const onset of EchoDSP.pulseTimes) {
        const radius = reach * (reduceMotion.matches ? 0.3 + onset : age - onset);
        if (radius <= 0 || radius > reach) continue;
        glow(g, radius, light);
      }
    }
    g.restore();
  }

  return function draw(pose, s, now) {
    const area = layer(canvas);
    if (!area) return;
    const {g, w, h} = area;
    if (pose.tracked) {
      drawPlan(pose, s, now);
      for (const wall of s.walls) surface(area, pose, wall, now);
    }
    radiate(g, (now - s.sent) / 1000, Math.hypot(w, h) / 2);
    echoes(g, s.peaks, (now - s.received) / 1000, Math.min(w, h), pose.tracked && s.walls.length);
    glow(g, 3, 1);
    g.fill();
  };
}

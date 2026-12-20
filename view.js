"use strict";

function createView(canvas, plan) {
  const turn = Math.PI * 2;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const arc = Array.from({length: 97}, (_, i) => {
    const angle = Math.PI * (i / 96 - 0.5);
    return [Math.sin(angle), Math.cos(angle)];
  });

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

  function confidence(wall, now) {
    return wall.seen ? Math.exp(-Math.max(0, now - wall.seen) / 4800) : 0;
  }

  function drawPlan(pose, s, now, fade) {
    const area = layer(plan);
    if (!area) return;
    const {g, w} = area;
    const rim = w / 2 - 4;
    circle(g, rim);
    stroke(g, 1, 0.3);
    for (const point of pose.tracked ? s.points : []) {
      const a = point.yaw - Math.PI / 2;
      g.beginPath();
      g.arc(0, 0, rim, a - 0.038, a + 0.038);
      stroke(g, 2.2, 0.68);
    }
    const walls = pose.tracked ? s.walls : [];
    if (!walls.length && fade) {
      for (const peak of s.peaks) {
        circle(g, (rim - 4) * peak.distance / 6);
        stroke(g, 1, fade * (0.14 + 0.38 * Math.sqrt(peak.strength)));
      }
    }
    const extent = Math.max(1.6, ...walls.map(wall => Math.hypot(wall.radius, wall.d)));
    const unit = (rim - 9) / extent;
    g.setLineDash([2.9, 3.8]);
    for (const wall of walls) {
      g.beginPath();
      g.moveTo(unit * wall.start[0], -unit * wall.start[1]);
      g.lineTo(unit * wall.end[0], -unit * wall.end[1]);
      stroke(g, 3, 0.32 + 0.68 * confidence(wall, now));
    }
    g.setLineDash([]);
    if (!pose.tracked) {
      circle(g, 3);
      g.globalAlpha = 1;
      g.fill();
      return;
    }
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

  function floorRing({g, focal, horizon, w, h}, radius) {
    g.beginPath();
    const limit = w / 2 + 14;
    for (const [x, y] of arc) {
      const depth = 1 + radius * y;
      const px = focal * radius * x / depth;
      const py = horizon + (h / 2 - horizon) / depth;
      if (px < -limit) g.moveTo(px, py);
      else g.lineTo(px, py);
      if (px > limit) break;
    }
  }

  function glow(g, strength) {
    stroke(g, 17, 0.04 * strength);
    stroke(g, 6, 0.15 * strength);
    stroke(g, 1.7, strength);
  }

  function fronts(elapsed) {
    const radii = [];
    for (const onset of EchoDSP.pulseTimes) {
      const age = elapsed - onset;
      if (age < 0 || age > 1.15) continue;
      radii.push(reduceMotion.matches ? 0.3 + onset : age * (1.6 + 4.7 * age));
    }
    return radii;
  }

  function floor(area, radii, peaks, fade) {
    const {g} = area;
    for (const radius of radii) {
      floorRing(area, radius);
      const power = Math.max(0, 1 - radius / 8);
      glow(g, power * 0.78);
      for (let i = 1; i <= 4; i++) {
        floorRing(area, radius * (1 - 0.019 * i));
        g.setLineDash([0.5, 5 + i]);
        stroke(g, 1, power * (0.38 - i * 0.05));
      }
      g.setLineDash([]);
    }
    if (!fade) return;
    for (const peak of peaks) {
      const touched = radii.some(r => Math.abs(r - peak.distance) < 0.25);
      const light = fade * (0.24 + 0.76 * Math.sqrt(peak.strength));
      floorRing(area, peak.distance);
      glow(g, (touched ? 1 : 0.7) * light);
      g.setLineDash([0.7, 4.2]);
      for (let i = 1; i <= 6; i++) {
        floorRing(area, peak.distance * (1 - i * 0.028));
        g.lineDashOffset = i * 1.8;
        stroke(g, 1.4, (0.72 - i * 0.093) * light);
      }
      g.setLineDash([]);
    }
  }

  function surface({g, w, h, focal, horizon}, yaw, wall, radii, now) {
    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    const project = (x, y) => {
      const depth = x * sin + y * cos - wall.radius;
      const offset = x * cos - y * sin;
      return {
        x: focal * offset / (1 + depth),
        y: horizon + (h / 2 - horizon) / (1 + depth),
        scale: focal / (1 + depth),
        distance: Math.hypot(depth, offset),
        depth
      };
    };
    const a = project(...wall.start);
    const b = project(...wall.end);
    if (Math.min(a.depth, b.depth) < 0.05 || Math.max(a.x, b.x) < -w / 2 || Math.min(a.x, b.x) > w / 2) return;
    const light = confidence(wall, now);
    if (light < 0.025) return;
    const height = 1.55;
    g.save();
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.lineTo(b.x, b.y - height * b.scale);
    g.lineTo(a.x, a.y - height * a.scale);
    g.closePath();
    g.clip();
    g.fillStyle = "#000";
    g.globalAlpha = light * 0.92;
    g.fill();

    const rows = Math.min(135, Math.ceil(height * Math.max(a.scale, b.scale) / 5));
    for (let j = 0; j < rows; j++) {
      const z = j * height / rows;
      g.beginPath();
      g.moveTo(a.x, a.y - z * a.scale);
      g.lineTo(b.x, b.y - z * b.scale);
      g.setLineDash(j ? [0.6, 4.3] : [5, 5]);
      g.lineDashOffset = j % 2 ? 2.45 : 0;
      stroke(g, j ? 1.55 : 4, light * (1 - (j / rows) ** 2) * (j ? 0.76 : 1));
    }
    g.setLineDash([]);
    for (const radius of radii) {
      if (radius > Math.max(a.distance, b.distance) + height) continue;
      g.beginPath();
      for (let i = 0; i <= 24; i++) {
        const t = i / 24;
        const x = wall.start[0] + (wall.end[0] - wall.start[0]) * t;
        const y = wall.start[1] + (wall.end[1] - wall.start[1]) * t;
        const p = project(x, y);
        g.lineTo(p.x, p.y - (radius - p.distance) * p.scale);
      }
      glow(g, light * (0.5 + 0.5 * Math.sqrt(wall.strength)));
    }
    g.restore();
  }

  return function draw(pose, s, now) {
    const area = layer(canvas);
    if (!area) return;
    const {g, w, h} = area;
    const pitch = pose.tracked ? pose.pitch : 0;
    area.horizon = h * (-0.19 + Math.max(-0.13, Math.min(0.24, pitch * 0.42)));
    area.focal = Math.max(h * 0.70, w * 0.56);
    const age = (now - s.received) / 1000;
    const fade = Math.min(1, Math.max(0, 1.6 - age / 2));
    const radii = fronts((now - s.sent) / 1000);
    drawPlan(pose, s, now, fade);
    floor(area, radii, s.peaks, fade);
    if (pose.tracked) {
      for (const wall of s.walls) surface(area, pose.yaw, wall, radii, now);
    }
    g.beginPath();
    g.arc(0, h / 2, 5, 0, turn);
    glow(g, 1);
    g.fill();
  };
}

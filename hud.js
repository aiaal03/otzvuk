globalThis.HUD = (() => {
  "use strict";

  const pearl = "#d1e4f6";
  const white = "#f3f4f6";
  const dark = "#090c10";
  const degrees = 180 / Math.PI;
  const byId = id => document.getElementById(id);
  const metres = value => "≈ " + value.toFixed(1).replace(".", ",") + " м";
  let marksVisible = false;

  function surface(canvas, maxRatio = 3) {
    if (!canvas?.isConnected || canvas.hidden) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(window.devicePixelRatio || 1, maxRatio);
    const width = Math.round(w * ratio);
    const height = Math.round(h * ratio);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const g = canvas.getContext("2d");
    if (!g) return;
    g.setTransform(width / w, 0, 0, height / h, 0, 0);
    g.clearRect(0, 0, w, h);
    g.lineCap = "round";
    g.lineJoin = "round";
    g.textAlign = "center";
    g.textBaseline = "middle";
    return { g, w, h };
  }

  function stroke(g, from, to, color, width) {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    g.moveTo(...from);
    g.lineTo(...to);
    g.stroke();
  }

  function dot(g, x, y, radius, color) {
    g.fillStyle = color;
    g.beginPath();
    g.arc(x, y, radius, 0, 2 * Math.PI);
    g.fill();
  }

  function diamond(g, x, y, size, color) {
    g.beginPath();
    g.moveTo(x, y - size);
    g.lineTo(x + size, y);
    g.lineTo(x, y + size);
    g.lineTo(x - size, y);
    g.closePath();
    g.fillStyle = color;
    g.fill();
  }

  function compass(pose, walls) {
    const canvas = surface(byId("compass"));
    if (!canvas || !pose) return;
    const { g, w, h } = canvas;
    const yaw = pose.yaw * degrees;
    const center = w / 2;
    const tickY = h - 10;
    const heading = value => ((Math.round(value) + 360) % 360) + "°";
    g.font = "500 11px system-ui";
    const first = 5 * Math.ceil((yaw - 50) / 5);
    for (let angle = first; angle < yaw + 50; angle += 5) {
      const x = center + (angle - yaw) * w / 100;
      const major = angle % 30 === 0;
      const length = major ? 10 : angle % 10 === 0 ? 7 : 4;
      const fade = Math.min(1, (50 - Math.abs(angle - yaw)) / 15);
      g.globalAlpha = fade * (major ? 0.8 : 0.55);
      stroke(g, [x, tickY - length], [x, tickY], pearl, 1);
      if (major && Math.abs(center - x) > 35 && x > 14 && x < w - 14) {
        g.fillStyle = pearl;
        g.fillText(heading(angle), x, 9);
      }
    }
    g.globalAlpha = 1;
    for (const wall of walls) {
      const bearing = Math.atan2(wall.nx, wall.ny) * degrees;
      const delta = (bearing - yaw + 540) % 360 - 180;
      if (Math.abs(delta) <= 47) diamond(g, center + delta * w / 100, h - 4, 3, "#d1e4f6a6");
    }
    stroke(g, [center, 18], [center, tickY], white, 2);
    g.fillStyle = white;
    g.font = "600 14px system-ui";
    g.fillText(heading(yaw), center, 8);
  }

  function returns(profile) {
    const canvas = surface(byId("returns"));
    if (!canvas) return;
    const { g, w, h } = canvas;
    const baseline = h - 18;
    stroke(g, [2, baseline], [w - 2, baseline], "#d1e4f65c", 1);
    if (profile?.length === 121) {
      const count = Math.min(111, Math.max(2, Math.floor(w / 2.6)));
      const bins = new Float32Array(count);
      for (let i = 10; i <= 120; i++) {
        const bin = Math.round((i - 10) / 110 * (count - 1));
        bins[bin] = Math.max(bins[bin], profile[i]);
      }
      bins.forEach((value, i) => {
        if (!(value > 0)) return;
        const strength = Math.sqrt(Math.min(1, value));
        const x = 2 + (w - 4) * i / (count - 1);
        g.globalAlpha = 0.42 + 0.58 * strength;
        stroke(g, [x, baseline], [x, baseline - (baseline - 2) * strength], pearl, 0.8 + 1.3 * strength);
      });
    }
    g.globalAlpha = 1;
    g.font = "500 11px system-ui";
    g.fillStyle = pearl;
    g.textAlign = "left";
    g.fillText("0,5 м", 1, h - 7);
    g.textAlign = "right";
    g.fillText("6 м", w - 1, h - 7);
  }

  function path(canvas, positions, nextIndex) {
    const area = surface(canvas);
    if (!area || !positions.length) return;
    const { g, w, h } = area;
    const full = Math.min(w, h) > 115;
    const radius = full ? 12 : 3;
    const scale = Math.min(w, h) - 2 * (radius + (full ? 13 : 7));
    const points = positions.map(p => [w / 2 + p.x * scale, h / 2 - p.y * scale]);
    for (let i = 1; i < points.length; i++) {
      const complete = i <= nextIndex;
      stroke(g, points[i - 1], points[i], complete ? pearl : "#7390ac89", complete ? 1.6 : 1);
    }
    g.font = "600 12px system-ui";
    points.forEach(([x, y], i) => {
      const current = i === nextIndex;
      if (current) {
        dot(g, x, y, radius + 5, pearl);
        dot(g, x, y, radius + 4, dark);
      }
      dot(g, x, y, radius + 1, i <= nextIndex ? pearl : "#8da0b2");
      dot(g, x, y, radius, current ? white : i < nextIndex ? pearl : dark);
      if (full) {
        g.fillStyle = i <= nextIndex ? dark : pearl;
        g.fillText(String(i + 1), x, y);
      }
    });
  }

  function reserve(labels, x, y, width, height) {
    if (labels.some(q => Math.abs(q.x - x) < (q.width + width) / 2 + 5
        && Math.abs(q.y - y) < (q.height + height) / 2 + 5)) return false;
    labels.push({ x, y, width, height });
    return true;
  }

  function plan(canvas, positions, walls, pose) {
    const area = surface(canvas);
    if (!area) return;
    const { g, w, h } = area;
    const edges = walls.flatMap(wall => [wall.start, wall.end]);
    const extentX = Math.max(0.6, ...edges.map(p => Math.abs(p[0])));
    const extentY = Math.max(0.6, ...edges.map(p => Math.abs(p[1])));
    const labels = w >= 210 && h >= 120;
    const scale = Math.min((w / 2 - (labels ? 65 : 14)) / extentX,
                           (h / 2 - (labels ? 33 : 14)) / extentY);
    const project = ([x, y]) => [w / 2 + scale * x, h / 2 - scale * y];
    for (const p of positions) dot(g, ...project([p.x, p.y]), 1.5, "#9cb4cc");
    const occupied = [];
    g.font = "500 12px system-ui";
    for (const { nx, ny, d, start, end } of walls) {
      const a = project(start);
      const b = project(end);
      stroke(g, a, b, "#d1e4f62e", 7);
      stroke(g, a, b, pearl, 2.4);
      if (!labels) continue;
      const value = metres(d);
      const width = g.measureText(value).width;
      const gap = Math.abs(nx) * width / 2 + Math.abs(ny) * 7 + 7;
      const x = w / 2 + nx * (d * scale + gap);
      const y = h / 2 - ny * (d * scale + gap);
      if (x < width / 2 + 5 || x > w - width / 2 - 5 || y < 10 || y > h - 10
          || !reserve(occupied, x, y, width, 15)) continue;
      g.fillStyle = pearl;
      g.fillText(value, x, y);
    }
    if (!pose?.tracked) {
      dot(g, w / 2, h / 2, 3, white);
      return;
    }
    g.save();
    g.translate(w / 2, h / 2);
    g.rotate(pose.yaw);
    g.beginPath();
    g.moveTo(0, -8);
    g.lineTo(5, 5);
    g.lineTo(0, 3);
    g.lineTo(-5, 5);
    g.closePath();
    g.lineWidth = 3;
    g.strokeStyle = dark;
    g.stroke();
    g.fillStyle = white;
    g.fill();
    g.restore();
  }

  function bearings(pose, walls, aspectTangent) {
    if (!marksVisible && !walls.length) return;
    const area = surface(byId("bearings"), 2);
    if (!area) return;
    marksVisible = false;
    if (!pose || !walls.length || !(aspectTangent > 0)) return;
    const { g, w, h } = area;
    const top = Math.max(85, byId("compass").getBoundingClientRect().bottom) + 14;
    const bottom = (byId("viewer").getBoundingClientRect().top || h) - 14;
    const occupied = [];
    g.font = "600 13px system-ui";
    for (const { nx, ny, d } of walls) {
      const along = vector => nx * vector[0] + ny * vector[1];
      const depth = along(pose.forward);
      if (depth <= 0.01) continue;
      const scale = h / (2 * aspectTangent * depth);
      const x = w / 2 + along(pose.right) * scale;
      const y = h / 2 - along(pose.up) * scale;
      const value = metres(d);
      const half = g.measureText(value).width / 2 + 11;
      if (x < half + 8 || x > w - half - 8 || y < top + 5 || y > bottom - 5) continue;
      const labelY = y >= top + 46 ? y - 32 : y + 32;
      if (labelY > bottom - 14 || !reserve(occupied, x, (labelY + y) / 2, half * 2, 60)) continue;
      marksVisible = true;
      stroke(g, [x, y], [x, labelY], "#d1e4f6b8", 1);
      diamond(g, x, y, 6, dark);
      diamond(g, x, y, 4.5, pearl);
      g.beginPath();
      g.roundRect(x - half, labelY - 13, half * 2, 26, 13);
      g.fillStyle = "#090c10ed";
      g.fill();
      g.strokeStyle = "#d1e4f689";
      g.stroke();
      g.fillStyle = pearl;
      g.fillText(value, x, labelY);
    }
  }

  return Object.freeze({ compass, returns, path, plan, bearings });
})();

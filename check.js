"use strict";

function createCheck() {
  const data = new Uint8Array(96 * 8);
  const view = new DataView(data.buffer);
  const degrees = 180 / Math.PI;
  const total = 23;
  let count = 0;
  let heard = 0;
  let echoes = 0;

  function loss(value) {
    if (!(value > 0)) return 255;
    return Math.min(254, Math.max(0, Math.round(-20 * Math.log10(value))));
  }

  function collect(burst, result, accepted, gain, sr, pcm) {
    const {pulses = 0, level = 0, peaks = [], first = 0, last = 0.7, center = 0.35} = result ?? {};
    const arc = burst.filter(p => p.tracked && (!pulses || (p.t >= first - 0.04 && p.t <= last + 0.04)));
    const offset = 8 + 32 * count;
    view.setUint16(offset, 65535);
    if (arc.length) {
      const pose = arc.reduce((a, b) => Math.abs(a.t - center) < Math.abs(b.t - center) ? a : b);
      const motion = Math.max(...arc.map(p => {
        const angle = Math.abs(p.yaw - arc[0].yaw);
        return Math.min(angle, 2 * Math.PI - angle);
      }));
      view.setUint16(offset, Math.round(pose.yaw * degrees * 10) + 1800);
      data[offset + 2] = 90 + Math.round(pose.pitch * degrees);
      data[offset + 3] = Math.round(motion * degrees);
    }
    let loudest = 0;
    for (const sample of pcm) loudest = Math.max(loudest, Math.abs(sample));
    data.set([Math.round(sr / 1000), pulses, loss(level), loss(loudest), peaks.length,
      Number(accepted), Math.round(gain * 10)], offset + 4);
    peaks.forEach(({distance, strength}, i) => {
      const weight = Math.max(1, Math.round(31 * Math.sqrt(strength)));
      view.setUint16(offset + 12 + i * 2, (weight << 11) | Math.round(distance * 200));
    });
    heard += pulses;
    if (peaks.length) echoes++;
    count++;
    return total - count;
  }

  function show(walls, points) {
    let sum = 0;
    let check = 0;
    for (const byte of data.subarray(8, 8 + count * 32)) {
      sum = (sum + byte) % 255;
      check = (check + sum) % 255;
    }
    data.set([79, 84, 90, 52, count, walls.length, sum, check]);
    const report = document.getElementById("report");
    const canvas = document.getElementById("code");
    const g = canvas.getContext("2d");
    g.fillStyle = "#17d9af";
    g.fillRect(0, 0, 66, 98);
    g.fillStyle = "#000";
    g.fillRect(1, 1, 64, 96);
    g.fillStyle = "#fff";
    for (let bit = 0; bit < data.length * 8; bit++) {
      if (data[bit >> 3] & (128 >> (bit % 8))) g.fillRect(1 + bit % 64, 1 + (bit >> 6), 1, 1);
    }
    document.getElementById("stats").textContent =
      `Импульсы ${heard}/${count * 5} · серии с эхом ${echoes}/${count}\nУглы ${points.length} · поверхности ${walls.length}`;
    report.hidden = false;
  }

  return {collect, show};
}

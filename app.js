"use strict";

(() => {
  if (window.self !== window.top) {
    document.body.textContent = "Открой страницу в отдельной вкладке Safari.";
    return;
  }
  const byId = id => document.getElementById(id);
  const start = byId("start");
  const scene = byId("scene");
  const video = byId("camera");
  const map = byId("map");
  const plan = byId("plan");
  const notice = byId("notice");
  const caption = byId("caption");
  const draw = createView(scene, plan);
  const period = 1500;
  const checking = location.hash === "#check";
  const instructions = checking
    ? "Проверка звука и поворота · 35 с. Стоя на месте, медленно повернись с телефоном перед собой. В конце появится отчёт."
    : "";
  notice.textContent = instructions;
  let current;

  function stop(message = instructions) {
    if (!current) return;
    cancelAnimationFrame(current.frame);
    clearTimeout(current.timer);
    current = null;
    Attitude.stop();
    SonarDevice.stop();
    video.pause();
    video.srcObject = null;
    video.hidden = scene.hidden = map.hidden = true;
    start.hidden = start.disabled = false;
    notice.textContent = message;
  }

  function showCamera(stream) {
    const track = stream?.getVideoTracks()[0];
    if (track?.readyState !== "live") return;
    function hide() {
      if (video.srcObject !== stream) return;
      video.srcObject = null;
      video.hidden = true;
      track.stop();
    }
    track.addEventListener("ended", hide, {once: true});
    function refresh() {
      if (video.srcObject !== stream) return;
      video.hidden = track.muted;
      if (!track.muted) video.play().catch(hide);
    }
    track.addEventListener("mute", refresh);
    track.addEventListener("unmute", refresh);
    video.muted = true;
    video.srcObject = stream;
    refresh();
  }

  const delta = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

  function trackChirps(s, pose, now) {
    const t = (now - s.sent) / 1000;
    if (t >= 0 && t < 0.75) s.burst.push({t, yaw: pose.yaw, pitch: pose.pitch, tracked: pose.tracked});
  }

  function frame(s, now) {
    if (current !== s) return;
    const pose = Attitude.read();
    trackChirps(s, pose, now);
    if (now - s.drawn >= 29) {
      draw(pose, s, now);
      s.drawn = now;
    }
    s.frame = requestAnimationFrame(t => frame(s, t));
  }

  function matchingPeak(wall, {yaw, peaks}) {
    const projection = wall.nx * Math.sin(yaw) + wall.ny * Math.cos(yaw);
    const distance = wall.d - wall.radius * projection;
    return peaks.find(p => Math.abs(p.distance - distance) < 0.11);
  }

  function updatePlan(s, now, {first, last, center, peaks}) {
    if (!Attitude.read().tracked) {
      s.points = [];
      s.walls = [];
      return "Разреши датчики поворота";
    }
    const arc = s.burst.filter(p => p.t >= first - 0.04 && p.t <= last + 0.04);
    if (!arc.length || arc[0].t > first + 0.08 || arc[arc.length - 1].t < last - 0.08 ||
        arc.some((p, i) => !p.tracked || (i && p.t - arc[i - 1].t > 0.15))) {
      return "Жду датчики поворота";
    }
    if (arc.some(p => Math.abs(p.pitch) > 0.5)) return "Поставь телефон вертикально";
    if (arc.some(p => delta(p.yaw, arc[0].yaw) > 0.155)) return "Поворачивайся медленнее";
    const {yaw} = arc.reduce((a, b) => Math.abs(a.t - center) < Math.abs(b.t - center) ? a : b);
    const point = {yaw, peaks, time: now};
    const overlaps = p => delta(yaw, p.yaw) < 8 * Math.PI / 180;
    if (!s.points.some(p => overlaps(p) && now - p.time < 6000)) {
      s.points = s.points.filter(p => !overlaps(p));
      s.points.push(point);
      const fits = WallFit.solve(s.points);
      if (fits.length) {
        s.walls = fits.map(wall => {
          let seen = 0;
          for (const p of s.points) if (matchingPeak(wall, p)) seen = p.time;
          return {...wall, seen};
        }).filter(wall => now - wall.seen < 45000);
      }
    }
    for (const wall of s.walls) {
      const hit = matchingPeak(wall, point);
      wall.strength = hit?.strength ?? 0;
      if (hit) wall.seen = now;
    }
    if (s.walls.length) return "Примерный план";
    if (s.points.length < 3) return "Повернись на месте";
    return s.points.length < 12 ? "Собираю план" : "Направление неясно";
  }

  function receive(s, pcm, sr) {
    const now = performance.now();
    s.points = s.points.filter(p => now - p.time < 110000);
    s.walls = s.walls.filter(wall => now - wall.seen < 45000);
    let result;
    try {
      result = EchoDSP.analyze(pcm, sr);
    } catch (error) {
      s.weak = 0;
      if (error instanceof RangeError && s.gain > 1) {
        s.gain = Math.max(1, s.gain - 1);
        caption.textContent = "Уменьшаю громкость";
      } else {
        caption.textContent = error.message;
      }
      return;
    }
    const {pulses, peaks, level} = result;
    s.weak = peaks.length ? 0 : s.weak + 1;
    let hint;
    if (peaks.length) {
      s.received = now;
      s.peaks = peaks;
      hint = updatePlan(s, now, result);
    } else if (s.weak >= 2 && pulses >= 2 && level < 0.012 && s.gain < 4) {
      s.gain += 0.5;
      s.weak = 0;
      hint = "Усиливаю сигнал";
    } else if (pulses < 2) {
      hint = s.weak < 3 ? "Слушаю ещё раз" : "Проверь динамик и кнопку «+»";
    } else {
      hint = "Эхо неразличимо";
    }
    caption.textContent = `Сигнал ${pulses}/5 · эхо ${peaks.length}\n${hint}`;
    return result;
  }

  async function scan(s) {
    if (current !== s) return;
    const begin = performance.now();
    try {
      const {sr, pcm} = await SonarDevice.capture(s.gain, () => {
        s.sent = performance.now();
        s.burst = [];
        trackChirps(s, Attitude.read(), s.sent);
      });
      if (current !== s) return;
      const gain = s.gain;
      const result = receive(s, pcm, sr);
      if (s.check) {
        const accepted = s.points.some(p => p.peaks === result?.peaks);
        const left = s.check.collect(s.burst, result, accepted, gain, sr, pcm);
        if (!left) {
          stop("");
          start.hidden = true;
          s.check.show(s.walls, s.points);
          return;
        }
        caption.textContent += `\nПроверка · ещё ${Math.ceil(left * period / 1000)} с`;
      }
      s.timer = setTimeout(() => scan(s), Math.max(150, period - (performance.now() - begin)));
    } catch (error) {
      if (current === s) stop(error.message);
    }
  }

  start.onclick = async () => {
    if (current) return;
    const s = {gain: 3, drawn: -Infinity, sent: -Infinity, received: -Infinity,
      weak: 0, peaks: [], points: [], walls: []};
    if (checking) s.check = createCheck();
    current = s;
    start.disabled = true;
    notice.textContent = "Проверяй стоя на месте. Препятствия могут остаться незаметными.";
    Attitude.start();
    try {
      const {stream} = await SonarDevice.prepare();
      if (current !== s) return;
      start.hidden = true;
      notice.textContent = caption.textContent = "";
      scene.hidden = map.hidden = false;
      showCamera(stream);
      frame(s, performance.now());
      scan(s);
    } catch (error) {
      if (current === s) stop(error.message);
    }
  };
  scene.onclick = () => stop();
  scene.onkeydown = event => {
    if (event.key === "Enter" || event.key === " ") stop();
  };
  window.addEventListener("sonarinterrupted", () => stop("Звук прервался. Нажми «Начать» ещё раз."));
  document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); });
  window.addEventListener("pagehide", () => stop());
  if (location.protocol === "https:" && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("./offline.js", {updateViaCache: "none"}).catch(() => {});
  }
})();

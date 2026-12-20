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
  const period = 1850;
  let current;

  function stop(message = "") {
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
    const elapsed = now - s.sent;
    if (elapsed < 0 || elapsed > 745) return;
    const burst = s.burst;
    if (!pose.tracked || now - burst.last > 150) burst.gap = true;
    if (Math.abs(pose.pitch) > 0.5) burst.tilted = true;
    if (delta(pose.yaw, burst.start) > 0.155) burst.fast = true;
    if (Math.abs(elapsed - 350) < burst.offset) {
      burst.offset = Math.abs(elapsed - 350);
      burst.yaw = pose.yaw;
    }
    burst.last = now;
  }

  function frame(s, now) {
    if (current !== s) return;
    const pose = Attitude.read();
    trackChirps(s, pose, now);
    if (now - s.drawn >= 29) {
      plan.hidden = !pose.tracked;
      draw(pose, s, now);
      s.drawn = now;
    }
    s.frame = requestAnimationFrame(t => frame(s, t));
  }

  function updatePlan(s, now) {
    const {yaw, fast, tilted, gap, last} = s.burst;
    const peaks = s.peaks;
    if (!Attitude.read().tracked) {
      s.points = [];
      s.walls = [];
      return "Разреши датчики поворота";
    }
    if (tilted) return "Подними телефон";
    if (gap || last - s.sent < 600) return "Жду датчики поворота";
    if (fast) return "Повернись медленнее";
    if (!peaks.length) return "Слабое эхо";

    const x = Math.sin(yaw);
    const y = Math.cos(yaw);
    const matchingPeak = wall => {
      const distance = wall.d - wall.radius * (wall.nx * x + wall.ny * y);
      return peaks.find(p => Math.abs(p.distance - distance) < 0.11);
    };

    if (s.walls.length && !s.walls.some(matchingPeak) && now - s.confirmed > 9000) {
      s.walls = [];
      s.points = [];
    }
    const sector = (Math.round(yaw * 20 / Math.PI) + 40) % 40;
    s.points = s.points.filter(p => now - p.time < 110000 && p.sector !== sector);
    s.points.push({yaw, peaks, sector, time: now});
    const fits = WallFit.solve(s.points);
    if (fits.length) {
      const previous = s.walls;
      s.walls = fits.map(wall => {
        const old = previous.find(p => p.nx * wall.nx + p.ny * wall.ny > 0.98
          && Math.abs(p.d - wall.d) < 0.13);
        return {...wall, seen: old?.seen ?? 0};
      });
    }
    for (const wall of s.walls) {
      const hit = matchingPeak(wall);
      wall.strength = hit?.strength ?? 0;
      if (hit) wall.seen = s.confirmed = now;
    }
    if (s.walls.length) return "Примерный план";
    if (s.points.length < 3) return "Повернись на месте";
    return s.points.length < 20 ? "Собираю план" : "Направление неизвестно";
  }

  function receive(s, pcm, sr) {
    const now = performance.now();
    let result;
    try {
      result = EchoDSP.analyze(pcm, sr);
    } catch (error) {
      s.peaks = [];
      if (error instanceof RangeError && s.gain > 1) {
        s.gain--;
        caption.textContent = "Уменьшаю громкость";
      } else {
        caption.textContent = error.message;
      }
      return;
    }
    s.received = now;
    s.peaks = result.peaks;
    caption.textContent = updatePlan(s, now);
  }

  async function scan(s) {
    if (current !== s) return;
    const begin = performance.now();
    try {
      const {sr, pcm} = await SonarDevice.capture(s.gain, () => {
        s.sent = performance.now();
        const pose = Attitude.read();
        s.burst = {start: pose.yaw, last: s.sent, offset: Infinity};
        trackChirps(s, pose, s.sent);
      });
      if (current !== s) return;
      if (s.walls.length && performance.now() - s.confirmed > 16000) {
        s.walls = [];
        s.points = [];
      }
      receive(s, pcm, sr);
      s.timer = setTimeout(() => scan(s), Math.max(150, period - (performance.now() - begin)));
    } catch (error) {
      if (current === s) stop(error.message);
    }
  }

  start.onclick = async () => {
    if (current) return;
    const s = {gain: 3, drawn: -Infinity, sent: -Infinity, received: -Infinity,
      confirmed: 0, peaks: [], points: [], walls: []};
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

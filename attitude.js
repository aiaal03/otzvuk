globalThis.Attitude = (() => {
  "use strict";

  const radians = Math.PI / 180;
  let pose = level(0, 0);
  let heading;
  let offset = 0;
  let validUntil = 0;
  let generation = 0;

  function wrap(angle) {
    return Math.atan2(Math.sin(angle), Math.cos(angle));
  }

  function level(yaw, pitch) {
    const s = Math.sin(yaw);
    const c = Math.cos(yaw);
    const sp = Math.sin(pitch);
    const cp = Math.cos(pitch);
    return {
      yaw, pitch,
      right: [c, -s, 0],
      up: [-s * sp, -c * sp, cp],
      forward: [s * cp, c * cp, sp]
    };
  }

  function rotate(basis, angle) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const turn = ([x, y, z]) => [c * x + s * y, c * y - s * x, z];
    return {
      right: turn(basis.right),
      up: turn(basis.up),
      forward: turn(basis.forward)
    };
  }

  function update(basis) {
    const [x, y, z] = basis.forward;
    const horizontal = Math.hypot(x, y);
    const yaw = horizontal >= Math.sin(15 * radians)
      ? Math.atan2(x, y)
      : heading ?? Math.atan2(-basis.right[1], basis.right[0]);
    if (heading === undefined) offset = wrap(pose.yaw - yaw);
    heading = yaw;
    pose = {
      ...rotate(basis, offset),
      yaw: wrap(yaw + offset),
      pitch: Math.atan2(z, horizontal)
    };
    validUntil = performance.now() + 15000;
  }

  function fromBrowser({ alpha, beta, gamma }) {
    validUntil = 0;
    if (![alpha, beta, gamma].every(Number.isFinite)
        || Math.abs(alpha) > 360 || Math.abs(beta) > 180 || Math.abs(gamma) > 90) return;
    const ca = Math.cos(alpha * radians);
    const sa = Math.sin(alpha * radians);
    const cb = Math.cos(beta * radians);
    const sb = Math.sin(beta * radians);
    const cg = Math.cos(gamma * radians);
    const sg = Math.sin(gamma * radians);
    const right = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg, -cb * sg];
    const up = [-sa * cb, ca * cb, sb];
    const forward = [-ca * sg - sa * sb * cg, ca * sb * cg - sa * sg, -cb * cg];
    const screenAngle = window.orientation ?? window.screen?.orientation?.angle ?? 0;
    const angle = Number.isFinite(screenAngle) ? screenAngle * radians : 0;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    update({
      right: right.map((value, i) => value * c - up[i] * s),
      up: up.map((value, i) => value * c + right[i] * s),
      forward
    });
  }

  function stop() {
    generation++;
    window.removeEventListener("deviceorientation", fromBrowser);
    pose = level(0, 0);
    offset = 0;
    heading = undefined;
    validUntil = 0;
  }

  async function start() {
    stop();
    const sensor = window.DeviceOrientationEvent;
    if (!sensor) return;
    const request = generation;
    if (typeof sensor.requestPermission === "function") {
      try {
        if (await sensor.requestPermission() !== "granted" || generation !== request) return;
      } catch {
        return;
      }
    }
    window.addEventListener("deviceorientation", fromBrowser);
  }

  function read() {
    return { ...pose, tracked: performance.now() < validUntil };
  }

  function zero(yaw = 0) {
    if (!Number.isFinite(yaw)) return;
    yaw = wrap(yaw);
    if (heading !== undefined) offset = wrap(yaw - heading);
    pose = { ...rotate(pose, yaw - pose.yaw), yaw, pitch: pose.pitch };
  }

  function drag(yawDelta, pitchDelta) {
    if (read().tracked || !Number.isFinite(yawDelta) || !Number.isFinite(pitchDelta)) return;
    const pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pose.pitch + pitchDelta));
    pose = level(wrap(pose.yaw + yawDelta), pitch);
  }

  return Object.freeze({ start, stop, read, zero, drag });
})();

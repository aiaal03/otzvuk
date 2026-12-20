"use strict";

globalThis.SonarDevice = (() => {
  const stopped = "Сканирование остановлено.";
  const lost = "Запись прервалась. Проверь динамик и микрофон, затем повтори замер.";
  let active = null;

  function disconnect(session) {
    const recorder = session.recorder;
    if (!recorder) return;
    session.source.disconnect();
    recorder.disconnect();
    recorder.port.onmessage = null;
    recorder.onprocessorerror = null;
    recorder.port.close();
    session.recorder = null;
  }

  function release(stream) {
    for (const track of stream.getTracks()) {
      track.onended = track.onmute = null;
      track.stop();
    }
  }

  async function stop() {
    const session = active;
    if (!session) return;
    active = null;
    session.cancel?.();
    disconnect(session);
    if (session.stream) {
      navigator.mediaDevices.removeEventListener("devicechange", session.interrupt);
      release(session.stream);
    }
    if (session.context) {
      session.context.onstatechange = null;
      await session.context.close().catch(() => {});
    }
  }

  function interrupt(session) {
    if (session !== active) return;
    stop();
    window.dispatchEvent(new Event("sonarinterrupted"));
  }

  async function run(session, operation, timeout) {
    if (session.cancel) throw new Error("Дождись окончания замера.");
    let timer;
    try {
      const result = await new Promise((resolve, reject) => {
        session.cancel = () => reject(new Error(stopped));
        timer = setTimeout(() => reject(new Error("Нет ответа от устройства. Начни сканирование заново.")), timeout);
        operation(session).then(resolve, reject);
      });
      if (active !== session) throw new Error(stopped);
      return result;
    } finally {
      clearTimeout(timer);
      disconnect(session);
      session.cancel = null;
    }
  }

  async function openDevices(session) {
    const platform = [navigator.userAgent, navigator.platform].join(" ");
    const mobile = /iPhone|iPad|iPod|Android|Mobile/i.test(platform) ||
      navigator.userAgentData?.mobile || (navigator.maxTouchPoints > 0 && /Mac/i.test(platform));
    if (mobile && !navigator.mediaDevices.getSupportedConstraints().facingMode) {
      throw new Error("Не удалось выбрать заднюю камеру. Открой приложение в Safari.");
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1},
        video: {
          facingMode: mobile ? {exact: "environment"} : {ideal: "environment"},
          width: {ideal: 1280},
          frameRate: {ideal: 30}
        }
      });
    } catch (error) {
      if (error.name === "NotAllowedError" || error.name === "SecurityError") {
        throw new Error("Разреши доступ к камере и микрофону в настройках сайта и попробуй ещё раз.");
      }
      if (error.name === "OverconstrainedError" || error.name === "NotFoundError") {
        throw new Error("Не удалось выбрать камеру и микрофон. На телефоне нужна задняя камера.");
      }
      throw new Error("Камера или микрофон недоступны. Заверши звонок и попробуй ещё раз.");
    }
    if (active !== session) {
      release(stream);
      throw new Error(stopped);
    }
    session.stream = stream;
    session.mic = stream.getAudioTracks()[0];
    session.camera = stream.getVideoTracks()[0];
    if (session.mic?.readyState !== "live" || session.camera?.readyState !== "live") {
      throw new Error("Включи и камеру, и микрофон для сканирования.");
    }
    if (mobile && session.camera.getSettings().facingMode !== "environment") {
      throw new Error("Не удалось подтвердить выбор задней камеры. Попробуй открыть приложение в Safari.");
    }
    const settings = session.mic.getSettings();
    if (settings.echoCancellation || settings.noiseSuppression || settings.autoGainControl) {
      throw new Error("Включена обработка звука. Выбери стандартный режим микрофона и повтори замер.");
    }
    for (const track of stream.getTracks()) track.onended = session.interrupt;
  }

  async function start(session) {
    const context = new AudioContext({latencyHint: "interactive"});
    session.context = context;
    if (!context.audioWorklet) throw new Error("Открой приложение в новой версии Safari.");
    await Promise.all([
      context.resume(),
      openDevices(session),
      context.audioWorklet.addModule("./mic-worklet.js").catch(() => {
        throw new Error("Не удалось загрузить модуль записи. Обнови страницу и повтори.");
      })
    ]);
    if (active !== session) throw new Error(stopped);
    if (context.state !== "running") await context.resume();
    if (active !== session) throw new Error(stopped);
    session.signal = EchoDSP.probe(context.sampleRate);
    session.source = context.createMediaStreamSource(new MediaStream([session.mic]));
    for (const track of session.stream.getTracks()) track.onmute = session.interrupt;
    navigator.mediaDevices.addEventListener("devicechange", session.interrupt);
    context.onstatechange = () => {
      if (context.state !== "running") session.interrupt();
    };
    return {stream: new MediaStream([session.camera])};
  }

  async function prepare() {
    if (active) throw new Error("Сначала останови текущее сканирование.");
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || location.protocol === "file:") {
      throw new Error("Для камеры и микрофона открой приложение по HTTPS в Safari.");
    }
    const session = {interrupt: () => interrupt(session)};
    active = session;
    try {
      return await run(session, start, 60000);
    } catch (error) {
      if (active === session) stop();
      throw error;
    }
  }

  function record(session) {
    const {context, source, signal} = session;
    return new Promise((resolve, reject) => {
      const recorder = new AudioWorkletNode(context, "echo-recorder", {
        channelCount: 1,
        channelCountMode: "explicit",
        outputChannelCount: [1],
        processorOptions: {signal}
      });
      session.recorder = recorder;
      recorder.onprocessorerror = () => reject(new Error(lost));
      recorder.port.onmessage = ({data}) => resolve(data);
      source.connect(recorder);
      recorder.connect(context.destination);
    });
  }

  async function capture() {
    const session = active;
    if (!session?.source) throw new Error("Сначала включи сканирование.");
    if (session.context.state !== "running" || session.stream.getTracks().some(t => t.muted || t.readyState !== "live")) {
      interrupt(session);
      throw new Error(lost);
    }
    const sr = session.context.sampleRate;
    const pcm = await run(session, record, 5500);
    if (active !== session) throw new Error(stopped);
    if (!(pcm instanceof Float32Array) || pcm.length < sr * 0.81 || pcm.length > sr * 2) {
      throw new Error(lost);
    }
    return {sr, pcm};
  }

  return Object.freeze({prepare, capture, stop});
})();

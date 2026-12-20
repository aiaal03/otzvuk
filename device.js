"use strict";

globalThis.SonarDevice = (() => {
  const stopped = "Сканирование остановлено.";
  const lost = "Запись прервалась. Проверь динамик и микрофон.";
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
    if (session.deviceChange) {
      navigator.mediaDevices.removeEventListener("devicechange", session.deviceChange);
    }
    if (session.stream) release(session.stream);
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
    if (session.cancel) throw new Error("Предыдущая серия сигналов ещё идёт.");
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
      if (session.recorder) session.recorder.port.onmessage = null;
      session.cancel = null;
    }
  }

  async function openDevices(session) {
    const devices = navigator.mediaDevices;
    const audio = {echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1};
    const platform = [navigator.userAgent, navigator.platform].join(" ");
    const mobile = /iPhone|iPad|iPod|Android|Mobile/i.test(platform) ||
      navigator.userAgentData?.mobile || (navigator.maxTouchPoints > 0 && /Mac/i.test(platform));
    let stream;
    if (!mobile || devices.getSupportedConstraints?.().facingMode) {
      stream = await devices.getUserMedia({
        audio,
        video: {
          facingMode: mobile ? {exact: "environment"} : {ideal: "environment"},
          width: {ideal: 1280},
          frameRate: {ideal: 30}
        }
      }).catch(() => null);
      if (stream && stream.getAudioTracks()[0]?.readyState !== "live") {
        release(stream);
        stream = null;
      }
    }
    if (!stream) {
      if (active !== session) throw new Error(stopped);
      try {
        stream = await devices.getUserMedia({audio, video: false});
      } catch (error) {
        if (error.name === "NotAllowedError" || error.name === "SecurityError") {
          throw new Error("Разреши доступ к микрофону в настройках сайта и попробуй ещё раз.");
        }
        throw new Error("Микрофон недоступен. Заверши звонок и попробуй ещё раз.");
      }
    }
    if (active !== session) {
      release(stream);
      throw new Error(stopped);
    }
    session.stream = stream;
    session.mic = stream.getAudioTracks()[0];
    if (session.mic?.readyState !== "live") throw new Error("Микрофон отключён. Начни заново.");
    const camera = stream.getVideoTracks()[0];
    if (camera) {
      if (camera.readyState !== "live" ||
          (mobile && camera.getSettings?.().facingMode !== "environment")) {
        camera.stop();
      } else {
        session.camera = camera;
      }
    }
    const settings = session.mic.getSettings();
    if (settings.echoCancellation || settings.noiseSuppression || settings.autoGainControl) {
      throw new Error("Включена обработка звука. Выбери стандартный режим микрофона.");
    }
    session.mic.onended = session.interrupt;
  }

  async function start(session) {
    const context = new AudioContext({latencyHint: "interactive"});
    session.context = context;
    if (!context.audioWorklet) throw new Error("Открой приложение в новой версии Safari.");
    await Promise.all([
      context.resume(),
      openDevices(session),
      context.audioWorklet.addModule("./mic-worklet.js?v=4").catch(() => {
        throw new Error("Не удалось загрузить модуль записи. Обнови страницу и повтори.");
      })
    ]);
    if (active !== session) throw new Error(stopped);
    if (context.state !== "running") await context.resume();
    if (active !== session) throw new Error(stopped);
    session.source = context.createMediaStreamSource(new MediaStream([session.mic]));
    session.recorder = new AudioWorkletNode(context, "echo-recorder", {
      channelCount: 1,
      channelCountMode: "explicit",
      outputChannelCount: [1],
      processorOptions: {signal: EchoDSP.probe(context.sampleRate)}
    });
    session.recorder.onprocessorerror = session.interrupt;
    session.source.connect(session.recorder);
    session.recorder.connect(context.destination);
    session.mic.onmute = session.interrupt;
    const micId = session.mic.getSettings().deviceId;
    session.deviceChange = () => {
      const id = session.mic.getSettings().deviceId;
      if (session.mic.readyState !== "live" || session.mic.muted || (micId && id && micId !== id)) {
        session.interrupt();
      }
    };
    navigator.mediaDevices.addEventListener("devicechange", session.deviceChange);
    context.onstatechange = () => {
      if (context.state !== "running") session.interrupt();
    };
    return {stream: session.camera ? new MediaStream([session.camera]) : null};
  }

  async function prepare() {
    if (active) throw new Error("Сначала останови текущее сканирование.");
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || location.protocol === "file:") {
      throw new Error("Для сканирования открой приложение по HTTPS в Safari.");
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

  function record(session, gain, onEmit) {
    const {recorder} = session;
    return new Promise((resolve, reject) => {
      let sent = false;
      recorder.port.onmessage = ({data}) => {
        if (active !== session || session.recorder !== recorder) return;
        if (data === "sent") {
          if (sent) return;
          sent = true;
          onEmit?.();
        } else if (sent) {
          resolve(data);
        } else {
          reject(new Error("Сигнал не отправлен. Начни сканирование заново."));
        }
      };
      recorder.port.postMessage(gain);
    });
  }

  async function capture(gain = 2, onEmit) {
    const session = active;
    if (!session?.source) throw new Error("Сначала включи сканирование.");
    if (!Number.isFinite(gain) || gain < 1 || gain > 5) {
      throw new Error("Некорректная громкость сигнала. Обнови страницу.");
    }
    if (session.context.state !== "running" || session.mic.muted || session.mic.readyState !== "live") {
      interrupt(session);
      throw new Error(lost);
    }
    const sr = session.context.sampleRate;
    const pcm = await run(session, () => record(session, gain, onEmit), 5500);
    if (active !== session) throw new Error(stopped);
    if (!(pcm instanceof Float32Array) || pcm.length < sr * 0.81 || pcm.length > sr * 2) {
      throw new Error(lost);
    }
    return {sr, pcm};
  }

  return Object.freeze({prepare, capture, stop});
})();

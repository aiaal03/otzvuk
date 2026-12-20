"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const sheet = $("sheet");
  const scene = $("scene");
  const video = $("camera");
  if (window.self !== window.top) {
    document.body.textContent = "Открой приложение в отдельной вкладке Safari.";
    return;
  }
  const grid = [
    [-.5, -.5], [0, -.5], [.5, -.5], [.5, 0], [.5, .5],
    [0, .5], [-.5, .5], [-.5, 0], [0, 0]
  ].map(([x, y]) => ({x, y}));
  const steps = ["", "вправо", "вправо", "вперёд", "вперёд", "влево", "влево", "назад", "вправо"];
  const metres = n => n.toFixed(1).replace(".", ",") + " м";
  const period = 3800;
  let view;
  let current;
  let timer;
  let homeReady = false;
  let sketch;

  function model({x, y}) {
    const sr = 44100;
    const samples = EchoDSP.simulate(sr, [1.5 + y, 2.125 + x, 2.75 - x, 3.375 - y]);
    return EchoDSP.analyze(samples, sr);
  }

  function launch(pose) {
    return pose.forward.map((v, i) => .8 * v - .6 * pose.up[i]);
  }

  const demoEcho = model(grid[8]);
  const previewWave = {launch: [0, .8, -.6], peaks: demoEcho.peaks, echo: 0, sent: -1e4};

  function dialog(title, paragraphs, actions, drawing) {
    clearTimeout(timer);
    sketch = drawing;
    $("sheetTitle").textContent = title;
    $("content").replaceChildren();
    for (const text of paragraphs) {
      const p = document.createElement("p");
      if (Array.isArray(text)) {
        const lead = document.createElement("strong");
        lead.textContent = text[0] + " ";
        p.append(lead, text[1]);
      } else {
        p.textContent = text;
      }
      $("content").append(p);
    }
    if (sketch) {
      const card = document.createElement("canvas");
      card.id = "card";
      card.className = sketch;
      card.setAttribute("aria-hidden","true");
      $("content").prepend(card);
    }
    $("choices").replaceChildren();
    for (const [i, [label, handler]] of actions.entries()) {
      const button = document.createElement("button");
      button.textContent = label;
      button.className = i ? "secondary" : "primary";
      button.onclick = () => { sheet.close(); if (handler) handler(); };
      $("choices").append(button);
    }
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
    if (sketch === "grid") HUD.path($("card"), grid, current.points.length);
  }

  function schedule(delay = period) {
    clearTimeout(timer);
    if (current?.auto && !current.busy && !sheet.open && !document.hidden) {
      timer = setTimeout(measure, delay);
    }
  }

  function renderUI() {
    const s = current;
    $("home").hidden = !!s;
    for (const id of ["viewer","quit","colour","orient"]) $(id).hidden = !s;
    $("compass").hidden = $("bearings").hidden = true;
    $("badge").textContent = s?.live ? "Сканирование" : "Демо";
    if (!s) return;
    $("colour").setAttribute("aria-pressed", s.colour);
    $("colour").setAttribute("aria-label", s.colour ? "Перейти к контурам" : "Показать в цвете");
    $("message").textContent = s.message;
    $("distance").textContent = s.result?.peaks.length ? "≈ " + metres(s.result.peaks[0].distance) : "—";
    HUD.returns(s.result?.profile ?? null);
    $("ping").disabled = s.busy;
    $("pingLabel").textContent = s.busy ? "Слушаю…" : "Импульс";
    $("automatic").disabled = s.opening || (s.mapping && (!s.points.length || s.busy));
    $("automatic").setAttribute("aria-pressed", s.auto);
    $("autoLabel").textContent = s.mapping ? "Назад" : s.auto ? "Авто вкл." : "Авто выкл.";
    $("plan").disabled = s.busy;
    $("planLabel").textContent = s.mapping ? "Сетка" : s.walls.length ? "План" : "Стены";
    $("sequence").hidden = !s.mapping;
    if (s.mapping) {
      const i = s.points.length;
      HUD.path($("path"), grid, i);
      $("step").textContent = "Точка " + (i + 1) + " из 9";
      $("move").textContent = i ? "На 50 см " + steps[i] + " от точки " + i + "." :
        "Начни с ближнего левого угла.";
    }
  }

  function stop() {
    clearTimeout(timer);
    current = null;
    Attitude.stop();
    SonarDevice.stop();
    video.pause();
    video.srcObject = null;
    document.body.classList.remove("live");
    view?.reset();
    if (sheet.open) sheet.close();
    renderUI();
  }

  function interrupt(text) {
    if (!current) return;
    stop();
    dialog("Сеанс остановлен", [text], [["Понятно"]]);
  }

  async function begin(live) {
    if (current || !view) return;
    const s = {
      live, auto: true, opening: true, busy: true, colour: false, mapping: false,
      message: live ? "Подключаю камеру и микрофон…" : "Открываю комнату…",
      points: [], walls: [], result: null,
      wave: {launch: [0,.8,-.6], peaks: [], sent: -1e4, echo: -1e4}
    };
    current = s;
    view.reset();
    renderUI();
    try {
      const [source] = await Promise.all([
        live ? SonarDevice.prepare() : view.ready,
        Attitude.start()
      ]);
      if (current !== s) return;
      if (live) {
        document.body.classList.add("live");
        video.srcObject = source.stream;
        await video.play();
        if (current !== s) return;
      } else {
        s.points = grid.map(p => ({...p, peaks: model(p).peaks}));
        s.walls = WallFit.solve(s.points).walls;
      }
      s.opening = s.busy = false;
      s.message = live ? "Сигнал со всех сторон" : "Виртуальная комната";
      renderUI();
      if (!sheet.open) measure();
    } catch (error) {
      if (current !== s) return;
      const message = error instanceof Error && /[а-яё]/i.test(error.message)
        ? error.message : "Обнови страницу и разреши доступ к датчикам в Safari.";
      interrupt(message);
    }
  }

  function acceptPoint(s, peaks) {
    if (!peaks.length) {
      s.message = "Эхо слишком слабое. Повтори в той же точке.";
      return;
    }
    s.points.push({...grid[s.points.length], peaks});
    s.message = "Замер принят. Сохраняй высоту телефона.";
    if (s.points.length < grid.length) return;
    const fit = WallFit.solve(s.points);
    s.walls = fit.walls;
    s.mapping = false;
    s.auto = s.wasAuto;
    if (!fit.walls.length) {
      s.message = "Данных для плана недостаточно.";
      dialog("Стены не определены", [fit.reason, "Выбери место ближе к ровной стене и точно отмерь шаг сетки."],
        [["Повторить сетку", plan], ["Продолжить без плана"]]);
    } else {
      s.message = "Для обзора стен оставайся в центре сетки.";
      plan();
    }
  }

  function scanningNote(s) {
    if (s.mapping) return "Держи телефон неподвижно.";
    if (s.walls.length && s.live) return "Метки стен рассчитаны из центра сетки.";
    return s.live ? "Эхо может прийти с любой стороны." : "Демо без записи звука и видео.";
  }

  async function measure() {
    const s = current;
    if (!s || s.busy || sheet.open || document.hidden) return;
    clearTimeout(timer);
    let pose = Attitude.read();
    const point = s.mapping ? s.points.length : -1;
    if (point === 0) {
      Attitude.zero();
      pose = Attitude.read();
      s.oriented = pose.tracked;
    }
    if (point >= 0 && pose.tracked &&
        (Math.abs(pose.pitch) > .4 || (s.oriented && Math.abs(pose.yaw) > .28))) {
      s.message = "Держи телефон вертикально. Направь его на 0°.";
      renderUI();
      return;
    }
    s.busy = true;
    s.message = scanningNote(s);
    s.wave.launch = launch(pose);
    const started = performance.now();
    s.wave.sent = started + (s.live ? 120 : 0);
    renderUI();
    try {
      if (s.live) {
        const {sr, pcm} = await SonarDevice.capture();
        try {
          if (current !== s) return;
          s.result = EchoDSP.analyze(pcm, sr);
        } finally {
          pcm.fill(0);
        }
      } else {
        s.result = demoEcho;
      }
      s.wave.echo = performance.now();
      s.wave.peaks = s.result.peaks;
      if (point >= 0 && s.mapping) {
        const now = Attitude.read();
        if (pose.tracked && now.tracked &&
            Math.hypot(now.yaw - pose.yaw, now.pitch - pose.pitch) > .16) {
          s.message = "Телефон повернулся. Повтори замер в этой точке.";
        } else {
          acceptPoint(s, s.result.peaks);
        }
      } else if (!s.result.peaks.length) {
        s.message = "Эхо не различимо. Попробуй у твёрдой стены.";
      }
    } catch (error) {
      if (current !== s) return;
      s.auto = false;
      s.result = null;
      s.wave.peaks = [];
      s.message = error.message || "Замер прерван. Нажми «Импульс», чтобы повторить.";
    } finally {
      if (current === s) {
        s.busy = false;
        renderUI();
        schedule(Math.max(850, period - (performance.now() - started)));
      }
    }
  }

  function beginGrid() {
    const s = current;
    s.wasAuto = s.auto;
    s.auto = false;
    s.mapping = true;
    s.points = [];
    s.walls = [];
    s.message = "Наведи камеру вдоль сетки и нажми «Импульс».";
    renderUI();
  }

  function plan() {
    const s = current;
    if (!s) return;
    if (s.walls.length) {
      const details = s.walls.map(w => w.d).sort((a,b) => a-b)
        .map(d => d.toFixed(1).replace(".", ",")).join(" · ") + " м";
      const actions = [["Вернуться к обзору"]];
      if (s.live) {
        actions.push(["Убрать план", () => {
          s.points = [];
          s.walls = [];
          s.message = scanningNote(s);
          renderUI();
        }]);
      }
      dialog(s.live ? "Оценка стен" : "Демо · оценка стен", [
        ["От центра", details],
        "Линии — участки стен, где замеры эха согласуются. Расстояния отложены перпендикулярно стенам.",
        s.live ? "Поворачивайся на месте в точке 9. Если переместишься, убери план. Положение телефона задаётся вручную." :
          "В этом примере план получен из девяти синтетических записей эха."
      ], actions, "plan");
    } else {
      const actions = s.mapping ? [["Продолжить"], ["Отменить сетку", () => {
        s.mapping = false;
        s.points = [];
        s.auto = s.wasAuto;
        s.message = scanningNote(s);
        renderUI();
      }]] : [["Начать с точки 1", beginGrid]];
      dialog("Стены по эху", [
        ["Разметь квадрат 1 × 1 м.", "Расстояние между соседними точками — 50 см. Отмерь его рулеткой. На схеме вид сверху."],
        ["Камеру направь от 1 к 7.", "Держи телефон вертикально, на одной высоте и без поворотов. Над каждой точкой нажми «Импульс» и дождись результата."],
        ["Закончи в центре.", "Приложение сравнит расстояния и отметит предположительные стены. Гироскоп отслеживает повороты, шаги задаёшь ты."]
      ], actions, "grid");
    }
  }

  $("plan").onclick = plan;
  $("ping").onclick = measure;
  $("automatic").onclick = () => {
    const s = current;
    if (s.mapping) {
      s.points.pop();
      s.message = "Вернись к точке " + (s.points.length + 1) + " и повтори замер.";
    } else {
      s.auto = !s.auto;
      schedule(250);
    }
    renderUI();
  };
  $("start").onclick = () => dialog("Перед сканированием", [
    ["Отключи наушники.", "Выбери невысокую громкость. Держи телефон перед собой, оставь оба торца открытыми."],
    ["Разреши камеру, микрофон и движение.", "Начнутся серии из пяти коротких звуков примерно раз в 4 секунды. «Авто» переключает на ручной замер. Крестик останавливает сеанс."],
    "Картинка нужна для эффекта. Расстояния считаются по эху. Данные остаются в браузере до выхода из сеанса."
  ], [["Начать", () => begin(true)]]);
  $("demo").onclick = () => begin(false);
  $("colour").onclick = () => { current.colour = !current.colour; renderUI(); };
  $("quit").onclick = stop;
  $("info").onclick = () => dialog("Как читать экран", [
    ["Белые волны.", "Тонкая волна сопровождает сигнал. Отражения подсвечивают грани с задержкой. Их движение по изображению замедлено и стилизовано. Значок глаза включает цвет."],
    ["Ближайшее эхо.", "Самое короткое различимое отражение в диапазоне 0,5–6 м. Оно может прийти сбоку, сзади или от пола. График показывает силу отклика."],
    ["Стены.", "Девять замеров по сетке помогают оценить направления стен. Угол отсчитывается от начального поворота телефона. Метки в кадре приблизительные."],
    ["Если эха нет.", "В тихом помещении попробуй у ровной стены. Проверь громкость после запуска и стандартный режим микрофона в iOS."],
    "Это эксперимент со звуком. Для безопасного передвижения по комнате нужны другие ориентиры."
  ], [["Понятно"]]);

  $("dismiss").onclick = () => sheet.close();
  sheet.onclose = () => { if (!sheet.open) { sketch = null; schedule(); } };
  window.addEventListener("sonarinterrupted", () =>
    interrupt("Датчики отключились. Проверь камеру, микрофон и вывод звука, затем начни заново."));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && current) stop();
  });
  window.addEventListener("pagehide", stop);
  window.addEventListener("resize", () => {
    renderUI();
    if (sketch === "grid" && current) HUD.path($("card"), grid, current.points.length);
  });

  let drag;
  scene.addEventListener("pointerdown", e => {
    if (!current || current.live || !e.isPrimary) return;
    scene.setPointerCapture(e.pointerId);
    drag = e;
  });
  scene.addEventListener("lostpointercapture", () => { drag = null; });
  scene.addEventListener("pointermove", e => {
    if (!drag || e.pointerId !== drag.pointerId || !current || current.live) return;
    const scale = 2 / Math.max(scene.clientHeight, scene.clientWidth);
    Attitude.drag((drag.clientX - e.clientX) * scale, (e.clientY - drag.clientY) * scale);
    drag = e;
  });

  let lastFrame = -100;
  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden || now - lastFrame < 29 || !view) return;
    lastFrame = now;
    const s = current;
    const pose = Attitude.read();
    if (!s) {
      if (!homeReady) return;
      previewWave.echo = now - (now + 930) % 3400;
      view.draw(pose, previewWave, false, false, true, now);
      return;
    }
    if (s.opening) return;
    const fov = view.draw(pose, s.wave, s.live, s.colour, false, now);
    const canTurn = pose.tracked || !s.live;
    const anchored = !s.live || (pose.tracked && s.oriented);
    const hint = pose.tracked ? "Поворот телефона" : s.live ? "Нет данных поворота" : "Проведи по экрану";
    if ($("orient").textContent !== hint) $("orient").textContent = hint;
    $("compass").hidden = !canTurn;
    if (canTurn) HUD.compass(pose, anchored ? s.walls : []);
    $("bearings").hidden = !anchored || !fov || !s.walls.length;
    if (!$("bearings").hidden) HUD.bearings(pose, s.walls, fov);
    if (sketch === "plan" && sheet.open) {
      HUD.plan($("card"), grid, s.walls, anchored ? {...pose, tracked: true} : null);
    }
  }

  scene.addEventListener("webglcontextlost", e => {
    e.preventDefault();
    stop();
    view = null;
    dialog("Отрисовка прервалась", ["Перезагрузи страницу, чтобы вернуться к сканированию."],
      [["Обновить", () => location.reload()]]);
  });
  try {
    view = createView(scene, video);
    view.ready.then(() => { homeReady = true; }, () => {
      $("demo").disabled = true;
      $("badge").textContent = "Демо недоступно";
    });
    requestAnimationFrame(frame);
  } catch (error) {
    $("start").disabled = $("demo").disabled = true;
    dialog("Проверь браузер", [error.message], [["Закрыть"]]);
  }
  if (location.protocol === "https:" && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("./offline.js").catch(() => {
      console.warn("Автономный режим недоступен.");
    });
  }
})();

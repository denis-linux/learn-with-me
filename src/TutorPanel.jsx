import React, { useState, useEffect, useRef } from "react";
import {
  exportToCanvas,
  getCommonBounds,
  convertToExcalidrawElements,
  CaptureUpdateAction,
} from "@excalidraw/excalidraw";
const fingerprint = (api) =>
  JSON.stringify(
    api
      .getSceneElementsIncludingDeleted()
      .map((e) => [e.id, e.version, e.versionNonce, e.isDeleted]),
  );
async function snapshot(api) {
  const elements = api.getSceneElements().filter((e) => !e.isDeleted);
  if (elements.length > 300)
    throw Error(
      "На доске больше 300 объектов. Для урока откройте новую комнату.",
    );
  let x = 0,
    y = 0,
    w = 1000,
    h = 600,
    image = null;
  if (elements.length) {
    const [x1, y1, x2, y2] = getCommonBounds(elements);
    x = x1 - 20;
    y = y1 - 20;
    w = Math.max(1, x2 - x1 + 40);
    h = Math.max(1, y2 - y1 + 40);
    const canvas = await exportToCanvas({
      elements,
      files: api.getFiles(),
      appState: {
        ...api.getAppState(),
        exportBackground: true,
        viewBackgroundColor: "#ffffff",
        exportWithDarkMode: false,
      },
      exportPadding: 20,
      maxWidthOrHeight: 1400,
    });
    image = canvas.toDataURL("image/png");
  }
  return {
    image,
    frame: { x, y, w, h },
    board: elements.map((e) => {
      const [a, b, c, d] = getCommonBounds([e]);
      return {
        id: e.id,
        type: e.type,
        text: e.text || "",
        x: ((a - x) / w) * 1000,
        y: ((b - y) / h) * 1000,
        w: ((c - a) / w) * 1000,
        h: ((d - b) / h) * 1000,
      };
    }),
  };
}
export function buildActions(actions, frame, elements) {
  const map = new Map(elements.map((e) => [e.id, e])),
    out = [];
  const point = (x, y) => ({
    x: frame.x + (x / 1000) * frame.w,
    y: frame.y + (y / 1000) * frame.h,
  });
  for (const a of actions) {
    const target = a.target ? map.get(a.target) : null;
    if (a.target && !target)
      throw Error("Объект уже удалён. Повторите вопрос.");
    let p = a.x === undefined ? null : point(a.x, a.y),
      w = (a.w / 1000) * frame.w,
      h = (a.h / 1000) * frame.h;
    if (target && a.type !== "copy") {
      const [x1, y1, x2, y2] = getCommonBounds([target]);
      p = { x: x1 - 6, y: y1 - 6 };
      w = x2 - x1 + 12;
      h = y2 - y1 + 12;
    }
    if (a.type === "copy") {
      out.push({
        ...target,
        id: "ai_" + crypto.randomUUID(),
        x: p.x,
        y: p.y,
        version: 1,
        versionNonce: Math.floor(Math.random() * 1e9),
        updated: Date.now(),
        groupIds: [],
        boundElements: null,
        containerId: null,
        frameId: null,
        link: null,
        customData: { ai: true },
      });
      continue;
    }
    let skeleton = {
      id: "ai_" + crypto.randomUUID(),
      x: p.x,
      y: p.y,
      strokeColor: "#197052",
      strokeWidth: 2,
      roughness: 0,
    };
    if (a.type === "write")
      skeleton = {
        ...skeleton,
        type: "text",
        text: a.text,
        fontSize: 26,
        fontFamily: 2,
      };
    if (a.type === "highlight" || a.type === "ellipse")
      skeleton = {
        ...skeleton,
        type: a.type === "highlight" ? "rectangle" : "ellipse",
        width: Math.max(w, 6),
        height: Math.max(h, 6),
        backgroundColor: a.type === "highlight" ? "#ffd43b" : "transparent",
        fillStyle: "solid",
        opacity: a.type === "highlight" ? 30 : 100,
        strokeColor: a.type === "highlight" ? "transparent" : "#197052",
      };
    if (a.type === "arrow" || a.type === "underline") {
      let end;
      if (target) {
        skeleton.y += h;
        end = { x: skeleton.x + w, y: skeleton.y };
      } else end = point(a.x2, a.y2);
      skeleton = {
        ...skeleton,
        type: a.type === "arrow" ? "arrow" : "line",
        points: [
          [0, 0],
          [end.x - skeleton.x, end.y - skeleton.y],
        ],
        endArrowhead: a.type === "arrow" ? "arrow" : null,
      };
    }
    const built = convertToExcalidrawElements([skeleton]);
    out.push(...built.map((e) => ({ ...e, customData: { ai: true } })));
  }
  return out;
}
export default function TutorPanel({ apiRef, roomId, online }) {
  const [question, setQuestion] = useState(""),
    [chat, setChat] = useState([]),
    [busy, setBusy] = useState(false),
    [status, setStatus] = useState(
      "Покажите задачу на доске и задайте вопрос.",
    ),
    [config, setConfig] = useState(null),
    [voice, setVoice] = useState(false),
    [code, setCode] = useState("");
  const runId = useRef(0),
    abort = useRef(null),
    finishSpeech = useRef(null),
    history = useRef([]),
    end = useRef(null);
  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json())
      .then((c) => setConfig(c.tutor));
    return () => {
      runId.current++;
      abort.current?.abort();
      window.speechSynthesis?.cancel();
      finishSpeech.current?.();
    };
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [chat]);
  function stop() {
    runId.current++;
    abort.current?.abort();
    window.speechSynthesis?.cancel();
    finishSpeech.current?.();
    setBusy(false);
    setStatus("Остановлено. Можно уточнить вопрос.");
  }
  const append = (role, text) =>
    setChat((old) => [...old, { role, text }].slice(-30));
  function say(text, onStart, epoch) {
    return new Promise((resolve) => {
      let started = false,
        done = false,
        timer;
      const start = () => {
        if (!started && epoch === runId.current) {
          started = true;
          onStart();
        }
      };
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        finishSpeech.current = null;
        resolve();
      };
      finishSpeech.current = finish;
      if (!voice || !window.speechSynthesis) {
        start();
        timer = setTimeout(finish, 800);
        return;
      }
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "ru-RU";
      u.voice =
        speechSynthesis.getVoices().find((v) => v.lang.startsWith("ru")) ||
        null;
      u.onstart = () => {
        clearTimeout(timer);
        start();
        timer = setTimeout(() => {
          speechSynthesis.cancel();
          finish();
        }, 90000);
      };
      u.onend = () => {
        start();
        finish();
      };
      u.onerror = () => {
        start();
        finish();
      };
      timer = setTimeout(() => {
        speechSynthesis.cancel();
        start();
        finish();
      }, 5000);
      speechSynthesis.speak(u);
    });
  }
  async function execute(plan, frame, expected, epoch, record = true) {
    for (const step of plan.steps) {
      if (epoch !== runId.current) return;
      if (fingerprint(apiRef.current) !== expected) {
        setStatus(
          "Доска изменилась. Пометки остановлены — задайте вопрос ещё раз.",
        );
        return;
      }
      let failure = null;
      await say(
        step.text,
        () => {
          try {
            if (fingerprint(apiRef.current) !== expected)
              throw Error(
                "Доска изменилась во время озвучки. Повторите вопрос.",
              );
            const added = buildActions(
              step.actions,
              frame,
              apiRef.current.getSceneElements(),
            );
            if (added.length) {
              apiRef.current.updateScene({
                elements: [
                  ...apiRef.current.getSceneElementsIncludingDeleted(),
                  ...added,
                ],
                captureUpdate: CaptureUpdateAction.IMMEDIATELY,
              });
              apiRef.current.scrollToContent(
                apiRef.current.getSceneElements(),
                {
                  fitToViewport: true,
                  viewportZoomFactor: 0.7,
                  maxZoom: 1,
                  animate: false,
                },
              );
            }
            expected = fingerprint(apiRef.current);
            append("assistant", step.text);
            if (record)
              history.current.push({ role: "assistant", content: step.text });
          } catch (e) {
            failure = e;
          }
        },
        epoch,
      );
      if (failure) throw failure;
      if (epoch !== runId.current) return;
    }
    setStatus("Ваш ход: напишите ответ или уточните непонятный шаг.");
  }
  async function ask(e) {
    e.preventDefault();
    if (!question.trim() || !apiRef.current || !online) return;
    const text = question.trim();
    stop();
    const epoch = runId.current;
    setBusy(true);
    setStatus("Читаю доску…");
    setQuestion("");
    append("user", text);
    abort.current = new AbortController();
    const timer = setTimeout(() => abort.current?.abort(), 155000);
    try {
      const initial = fingerprint(apiRef.current);
      const data = await snapshot(apiRef.current);
      if (initial !== fingerprint(apiRef.current))
        throw Error(
          "Доска изменилась во время создания снимка. Повторите вопрос.",
        );
      const r = await fetch("/api/rooms/" + roomId + "/tutor", {
        method: "POST",
        signal: abort.current.signal,
        headers: {
          "Content-Type": "application/json",
          "X-AI-Access-Code": code,
        },
        body: JSON.stringify({
          message: text,
          image: data.image,
          board: data.board,
          history: history.current.slice(-20),
        }),
      });
      const plan = await r.json();
      if (!r.ok) throw Error(plan.error || "Ошибка API");
      if (epoch !== runId.current) return;
      history.current.push({ role: "user", content: text });
      setStatus("Объясняю и отмечаю…");
      await execute(plan, data.frame, initial, epoch);
    } catch (e) {
      if (epoch === runId.current)
        setStatus(
          e.name === "AbortError"
            ? "Запрос остановлен или истекло время ожидания."
            : e.message,
        );
    } finally {
      clearTimeout(timer);
      if (epoch === runId.current) setBusy(false);
    }
  }
  async function demo() {
    if (!apiRef.current || busy) return;
    stop();
    const epoch = runId.current;
    setBusy(true);
    setStatus("Демонстрация без нейросети: пример 3x + 7 = 22");
    try {
      const els = apiRef.current.getSceneElements();
      const bounds = els.length ? getCommonBounds(els) : [0, 0, 700, 0];
      const origin = { x: bounds[0], y: bounds[3] + 80, w: 700, h: 400 };
      const eq = buildActions(
        [{ type: "write", x: 0, y: 0, text: "3x + 7 = 22" }],
        origin,
        els,
      );
      apiRef.current.updateScene({
        elements: [...apiRef.current.getSceneElementsIncludingDeleted(), ...eq],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      await new Promise((r) => requestAnimationFrame(r));
      const plan = {
        steps: [
          {
            text: "Демонстрация: вычтем семь из обеих частей уравнения.",
            actions: [
              { type: "highlight", target: eq[0].id },
              { type: "write", x: 0, y: 220, text: "3x = 22 − 7" },
            ],
          },
          {
            text: "Получаем три икс равно пятнадцати. Разделим обе части на три: икс равен пяти.",
            actions: [
              { type: "arrow", x: 180, y: 110, x2: 180, y2: 200 },
              { type: "write", x: 0, y: 440, text: "3x = 15     →     x = 5" },
            ],
          },
        ],
      };
      await execute(plan, origin, fingerprint(apiRef.current), epoch, false);
    } catch (e) {
      setStatus(e.message);
    } finally {
      if (epoch === runId.current) setBusy(false);
    }
  }
  return (
    <section className="tutor-panel">
      <div className="tutor-title">
        <h2>ИИ-репетитор</h2>
        <span>{config?.configured ? config.model : "Нужен API-ключ"}</span>
      </div>
      <p className="tutor-help">
        Напишите на доске или вставьте фото. ИИ увидит всю доску и добавит
        пометки.
      </p>
      <div className="tutor-controls">
        <label>
          <input
            type="checkbox"
            checked={voice}
            onChange={(e) => {
              setVoice(e.target.checked);
              if (busy) stop();
            }}
          />{" "}
          Озвучивать ответ
        </label>
        <button type="button" disabled={!online || busy} onClick={demo}>
          Демо без API
        </button>
      </div>
      {config?.accessCodeRequired && (
        <input
          type="password"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="Код доступа к ИИ"
          aria-label="Код доступа к ИИ"
        />
      )}
      <div className="tutor-messages">
        {chat.map((m, i) => (
          <article className={m.role} key={i}>
            <b>{m.role === "user" ? "Вы" : "ИИ"}</b>
            <p>{m.text}</p>
          </article>
        ))}
        <div ref={end} />
      </div>
      <form onSubmit={ask}>
        <textarea
          aria-label="Вопрос ИИ"
          maxLength={3000}
          placeholder="Объясни пример и покажи на доске…"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          rows={2}
        />
        <div className="tutor-buttons">
          <button
            className="primary"
            disabled={!online || busy || !question.trim()}
          >
            Спросить ИИ
          </button>
          <button type="button" disabled={!busy} onClick={stop}>
            Остановить
          </button>
        </div>
      </form>
      <p className="tutor-status" role="status">
        {status}
      </p>
      <small>
        При запросе снимок доски и диалог передаются выбранному API. Озвучка —
        синтезированная речь браузера.
      </small>
    </section>
  );
}

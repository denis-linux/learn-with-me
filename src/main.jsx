import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { Excalidraw, CaptureUpdateAction } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { io } from "socket.io-client";
import "./style.css";
import TutorPanel from "./TutorPanel.jsx";
const sig = (e) => e.version + ":" + e.versionNonce;
function App() {
  const id = location.pathname.match(/^\/r\/([a-f0-9]{48})$/)?.[1];
  const [name, setName] = useState(sessionStorage.getItem("study-name") || ""),
    [title, setTitle] = useState(""),
    [visibility, setVisibility] = useState("private"),
    [publicRooms, setPublicRooms] = useState([]),
    [directoryError, setDirectoryError] = useState(""),
    [directoryLoading, setDirectoryLoading] = useState(true),
    [joined, setJoined] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [online, setOnline] = useState(false),
    [members, setMembers] = useState([]),
    [messages, setMessages] = useState([]),
    [text, setText] = useState(""),
    [voice, setVoice] = useState(false),
    [muted, setMuted] = useState(false),
    [copied, setCopied] = useState(false);
  const drawing = useRef(false),
    remoteQueue = useRef([]);
  const socket = useRef(null),
    api = useRef(null),
    initial = useRef(null),
    known = useRef(new Map()),
    knownFiles = useRef(new Set()),
    timer = useRef(null),
    pending = useRef(null),
    stream = useRef(null),
    peers = useRef(new Map()),
    config = useRef(null),
    self = useRef(null),
    roster = useRef([]),
    voiceEpoch = useRef(0),
    chatEnd = useRef(null);
  useEffect(() => {
    if (id && (sessionStorage.getItem("study-auto-join") === id || new URLSearchParams(location.search).get("join") === "1")) {
      sessionStorage.removeItem("study-auto-join");
      history.replaceState(null, "", location.pathname);
      join();
    }
    fetch("/api/config")
      .then((r) => r.json())
      .then((c) => (config.current = c));
    return () => {
      socket.current?.disconnect();
      clearTimeout(timer.current);
      leaveVoice();
    };
  }, []);
  useEffect(() => {
    if (id) return;
    const controller = new AbortController();
    let refresh;
    async function updateDirectory() {
      try {
        const response = await fetch("/api/rooms", {
          cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw Error("Не удалось загрузить открытые комнаты.");
        const data = await response.json();
        if (!controller.signal.aborted) {
          setPublicRooms(data.rooms);
          setDirectoryError("");
        }
      } catch (e) {
        if (!controller.signal.aborted)
          setDirectoryError("Не удалось обновить список. Повторим через 5 секунд.");
      } finally {
        if (!controller.signal.aborted) {
          setDirectoryLoading(false);
          refresh = setTimeout(updateDirectory, 5000);
        }
      }
    }
    updateDirectory();
    return () => { controller.abort(); clearTimeout(refresh); };
  }, [id]);
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: "nearest" });
  }, [messages]);
  function peer(pid, initiator) {
    if (peers.current.has(pid)) return peers.current.get(pid);
    const p = new window.SimplePeer({
      initiator,
      stream: stream.current,
      config: config.current || { iceServers: [] },
    });
    peers.current.set(pid, p);
    p.on("signal", (signal) =>
      socket.current?.emit("signal", { to: pid, signal }),
    );
    p.on("stream", (s) => {
      const a = document.createElement("audio");
      a.autoplay = true;
      a.srcObject = s;
      a.dataset.peer = pid;
      document.body.append(a);
      a.play().catch(() =>
        setError("Браузер заблокировал звук. Нажмите «Разрешить звук»."),
      );
    });
    p.on("error", () => {
      setError(
        "Не удалось соединить голос. Для разных сетей может понадобиться TURN-сервер.",
      );
      dropPeer(pid);
    });
    p.on("close", () => {
      if (peers.current.get(pid) === p) {
        peers.current.delete(pid);
        document.querySelector(`audio[data-peer="${pid}"]`)?.remove();
      }
    });
    return p;
  }
  function dropPeer(pid) {
    const p = peers.current.get(pid);
    peers.current.delete(pid);
    p?.destroy();
    document.querySelector(`audio[data-peer="${pid}"]`)?.remove();
  }
  function syncPeers(list) {
    roster.current = list;
    if (!stream.current) return;
    const active = list.filter((m) => m.voice && m.id !== self.current);
    for (const pid of peers.current.keys())
      if (!active.some((m) => m.id === pid)) dropPeer(pid);
    for (const m of active) if (self.current < m.id) peer(m.id, true);
  }
  function leaveVoice() {
    voiceEpoch.current++;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    for (const pid of [...peers.current.keys()]) dropPeer(pid);
    socket.current?.emit("voice", false);
    setVoice(false);
    setMuted(false);
  }
  async function startVoice() {
    const epoch = ++voiceEpoch.current;
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw Error("Микрофону нужен HTTPS или localhost.");
      const s = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (epoch !== voiceEpoch.current) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = s;
      setVoice(true);
      socket.current.emit("voice", true);
    } catch (e) {
      setError(e.message);
    }
  }
  function remote(data) {
    if (drawing.current) {
      remoteQueue.current.push(data);
      return;
    }
    if (!api.current) {
      initial.current = data;
      return;
    }
    const map = new Map(
      api.current.getSceneElementsIncludingDeleted().map((e) => [e.id, e]),
    );
    for (const e of data.elements) {
      const old = map.get(e.id);
      if (
        !old ||
        e.version > old.version ||
        (e.version === old.version && e.versionNonce <= old.versionNonce)
      ) {
        map.set(e.id, e);
        known.current.set(e.id, sig(e));
      }
    }
    const files = Object.values(data.files || {});
    files.forEach((f) => knownFiles.current.add(f.id));
    if (files.length) api.current.addFiles(files);
    api.current.updateScene({
      elements: [...map.values()],
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }
  function flush() {
    if (!onlineRef.current || !pending.current) return;
    const { els, files } = pending.current;
    pending.current = null;
    const delta = els.filter((e) => known.current.get(e.id) !== sig(e));
    const newFiles = Object.fromEntries(
      Object.entries(files).filter(([fid]) => !knownFiles.current.has(fid)),
    );
    if (!delta.length && !Object.keys(newFiles).length) return;
    delta.forEach((e) => known.current.set(e.id, sig(e)));
    Object.keys(newFiles).forEach((fid) => knownFiles.current.add(fid));
    socket.current.emit(
      "patch",
      { elements: delta, files: newFiles },
      (reply) => {
        if (reply?.conflicts?.length)
          remote({ elements: reply.conflicts, files: {} });
        if (reply?.error) {
          delta.forEach((e) => known.current.delete(e.id));
          Object.keys(newFiles).forEach((fid) =>
            knownFiles.current.delete(fid),
          );
          setError(reply.error);
        }
      },
    );
  }
  const onlineRef = useRef(false);
  function change(els, _state, files) {
    if (!onlineRef.current) return;
    pending.current = { els, files };
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 90);
  }
  async function create(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, visibility }),
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.error || "Не удалось создать комнату");
      sessionStorage.setItem("study-name", name.trim() || "Участник");
      sessionStorage.setItem("study-auto-join", data.id);
      location.href = "/r/" + data.id;
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  function join(e) {
    e?.preventDefault();
    sessionStorage.setItem("study-name", name.trim() || "Участник");
    setBusy(true);
    setError("");
    const s = io({ autoConnect: false });
    socket.current = s;
    s.on("connect", () =>
      s.emit("join", { id, name: name.trim() || "Участник" }, (reply) => {
        setBusy(false);
        if (reply.error) {
          setError(reply.error);
          s.disconnect();
          return;
        }
        self.current = reply.self;
        setTitle(reply.room.title);
        setVisibility(reply.room.visibility || "private");
        setMessages(reply.room.messages);
        known.current = new Map(reply.room.elements.map((e) => [e.id, sig(e)]));
        knownFiles.current = new Set(Object.keys(reply.room.files));
        pending.current = null;
        initial.current = reply.room;
        if (api.current) {
          api.current.addFiles(Object.values(reply.room.files));
          api.current.updateScene({
            elements: reply.room.elements,
            captureUpdate: CaptureUpdateAction.NEVER,
          });
        }
        setJoined(true);
        setOnline(true);
        onlineRef.current = true;
      }),
    );
    s.on("members", (list) => {
      setMembers(list);
      syncPeers(list);
    });
    s.on("patch", remote);
    s.on("chat", (m) => setMessages((old) => [...old, m].slice(-100)));
    s.on("signal", ({ from, signal }) => {
      if (
        stream.current &&
        roster.current.some((m) => m.id === from && m.voice)
      ) {
        try {
          peer(from, false).signal(signal);
        } catch {
          setError("Ошибка голосового соединения");
        }
      }
    });
    s.on("disconnect", () => {
      setOnline(false);
      onlineRef.current = false;
      leaveVoice();
    });
    s.on("connect_error", () => {
      setBusy(false);
      setError("Нет соединения с сервером. Повторяем подключение…");
    });
    s.connect();
  }
  async function invite() {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Скопируйте ссылку на комнату", location.href);
    }
  }
  function chat(e) {
    e.preventDefault();
    if (!text.trim() || !online) return;
    socket.current.emit("chat", text, (reply) => {
      if (reply?.error) setError(reply.error);
      else setText("");
    });
  }
  const brand = (
    <a className="brand" href="/">
      учись<span>со мной ↗</span>
    </a>
  );
  if (!joined)
    return (
      <div className="landing">
        <header>
          {brand}
          <span className="tag">Совместная учёба · доска и общение</span>
        </header>
        <main className={id ? "welcome welcome-join" : "welcome"}>
          {!id && (
            <section className="public-rooms" aria-labelledby="public-rooms-title">
              <h2 id="public-rooms-title">Открытые комнаты</h2>
              {directoryError && <p role="alert" className="error">{directoryError}</p>}
              {directoryLoading ? <p role="status">Загружаем комнаты…</p> :
                !publicRooms.length && !directoryError ?
                  <p className="directory-empty">Пока нет открытых комнат.</p> : null}
              <ul className="public-room-list">
                {publicRooms.map((room) => (
                  <li key={room.id}>
                    <a className="room-link" href={"/r/" + room.id + "?join=1"}
                      onClick={() => sessionStorage.setItem("study-name", name.trim() || "Участник")}>
                      {room.title}
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <form className="entry" onSubmit={id ? join : create}>
            <div className="step">
              {id ? "ВАС ПРИГЛАСИЛИ" : "НАЧНИТЕ ЗАНЯТИЕ"}
            </div>
            <h2>{id ? "Войти в комнату" : "Создать комнату"}</h2>
            <label>
              Как вас называть
              <input
                maxLength={32}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Например, Денис"
              />
            </label>
            {!id && (
              <label>
                Тема занятия
                <input
                  maxLength={80}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Математика · готовимся вместе"
                />
              </label>
            )}
            {!id && (
              <fieldset className="visibility-choice">
                <legend>Комната видна всем?</legend>
                <label>
                  <input type="radio" name="visibility" value="private"
                    checked={visibility === "private"}
                    onChange={() => setVisibility("private")} />
                  Нет, только по ссылке
                </label>
                <label>
                  <input type="radio" name="visibility" value="public"
                    checked={visibility === "public"}
                    onChange={() => setVisibility("public")} />
                  Да, показать на главной
                </label>
                <small>{visibility === "public"
                  ? "Любой посетитель сайта сможет войти, видеть доску и сообщения."
                  : "Комната не появится на главной. Пригласите участников ссылкой."}</small>
              </fieldset>
            )}
            <button className="primary" disabled={busy}>
              {busy
                ? "Подключаем…"
                : id
                  ? "Присоединиться →"
                  : "Создать комнату →"}
            </button>
            <small>
              Без регистрации. Участники с вашей ссылкой смогут войти, писать на
              доске и общаться.
            </small>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </form>
        </main>
        <footer>Учись со мной · первая версия совместных комнат</footer>
      </div>
    );
  return (
    <div className="room">
      <header>
        {brand}
        <div className="room-title">
          <strong>{title}</strong>
          <span className={online ? "connected" : "disconnected"}>
            {online
              ? "● На связи"
              : "○ Переподключение — доска только для просмотра"}
          </span>
        </div>
        <button onClick={invite}>
          {copied ? "Ссылка скопирована" : "Пригласить ↗"}
        </button>
        <a className="exit" href="/">
          Выйти
        </a>
      </header>
      {error && (
        <div className="banner" role="alert">
          {error}
          <button
            onClick={() => {
              document
                .querySelectorAll("audio")
                .forEach((a) => a.play().catch(() => {}));
              setError("");
            }}
          >
            Разрешить звук / закрыть
          </button>
        </div>
      )}
      <main className="room-grid">
        <section
          className="board"
          onPointerDown={() => {
            drawing.current = true;
          }}
          onPointerUp={() => {
            drawing.current = false;
            const queue = remoteQueue.current;
            remoteQueue.current = [];
            setTimeout(() => queue.forEach(remote), 0);
          }}
          onPointerCancel={() => {
            drawing.current = false;
            remoteQueue.current.splice(0).forEach(remote);
          }}
        >
          <div className="board-label">
            <span>ОБЩАЯ ДОСКА</span>
            <span>Пишите, рисуйте, вставляйте изображения</span>
          </div>
          <div className="canvas">
            <Excalidraw
              langCode="ru-RU"
              isCollaborating
              viewModeEnabled={!online}
              initialData={
                initial.current
                  ? {
                      elements: initial.current.elements,
                      files: initial.current.files,
                      appState: { viewBackgroundColor: "#fff" },
                    }
                  : undefined
              }
              excalidrawAPI={(a) => {
                api.current = a;
              }}
              onChange={change}
              UIOptions={{
                canvasActions: { loadScene: false, saveToActiveFile: false },
              }}
            />
          </div>
        </section>
        <aside>
          <TutorPanel apiRef={api} roomId={id} online={online} />
          <section className="people">
            <h2>
              В комнате <b>{members.length}/8</b>
            </h2>
            {members.map((m) => (
              <div className="person" key={m.id}>
                <span className="avatar">{m.name[0]?.toUpperCase()}</span>
                <span>
                  {m.name}
                  {m.id === self.current ? " (вы)" : ""}
                </span>
                <i>{m.voice ? "🎙" : "●"}</i>
              </div>
            ))}
            <div className="call-buttons">
              {!voice ? (
                <button
                  className="primary"
                  disabled={!online}
                  onClick={startVoice}
                >
                  Подключить голос
                </button>
              ) : (
                <>
                  <button
                    onClick={() => {
                      stream.current
                        ?.getAudioTracks()
                        .forEach((t) => (t.enabled = muted));
                      setMuted(!muted);
                    }}
                  >
                    {muted ? "Включить микрофон" : "Выключить микрофон"}
                  </button>
                  <button onClick={leaveVoice}>Завершить</button>
                </>
              )}
            </div>
            <small>
              {voice
                ? "Голос подключён. Камера не используется."
                : "Микрофон включается только по вашему нажатию."}
            </small>
          </section>
          <section className="chat">
            <h2>Обсуждение</h2>
            <div className="messages">
              {!messages.length && (
                <p className="chat-empty">
                  Поздоровайтесь и договоритесь,
                  <br />с чего начнёте.
                </p>
              )}
              {messages.map((m) => (
                <article key={m.id}>
                  <div>
                    <b>{m.name}</b>
                    <time>
                      {new Date(m.at).toLocaleTimeString("ru", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                  </div>
                  <p>{m.text}</p>
                </article>
              ))}
              <div ref={chatEnd} />
            </div>
            <form onSubmit={chat}>
              <input
                aria-label="Сообщение"
                maxLength={2000}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Написать участникам…"
              />
              <button disabled={!online || !text.trim()} aria-label="Отправить">
                ↑
              </button>
            </form>
          </section>
          <div className="room-note">
            {visibility === "public"
              ? "Открытая комната: видна всем на главной."
              : "Скрытая комната: доступна только по ссылке."}
            <br />
            Доска и последние сообщения сохраняются на сервере.
          </div>
        </aside>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);

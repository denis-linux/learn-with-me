import "dotenv/config";
import { teach, tutorConfig } from "./tutor.js";
import express from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = path.dirname(fileURLToPath(import.meta.url));
export function makeApp({
  dataDir = path.join(ROOT, "data"),
  tutorTransport,
} = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const app = express(),
    http = createServer(app),
    rooms = new Map(),
    limits = new Map();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "8mb" }));
  app.use((q, s, n) => {
    s.set({
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    n();
  });
  const sameOrigin = (req) => {
    try {
      return (
        !req.headers.origin ||
        new URL(req.headers.origin).host === req.headers.host
      );
    } catch {
      return false;
    }
  };
  const io = new Server(http, {
    maxHttpBufferSize: 8e6,
    allowRequest: (req, cb) => {
      cb(null, sameOrigin(req));
    },
  });
  const valid = (id) => typeof id === "string" && /^[a-f0-9]{48}$/.test(id);
  const save = (r) => {
    fs.writeFileSync(
      path.join(dataDir, r.id + ".tmp"),
      JSON.stringify({ ...r, members: undefined }),
    );
    fs.renameSync(
      path.join(dataDir, r.id + ".tmp"),
      path.join(dataDir, r.id + ".json"),
    );
  };
  const load = (id) => {
    if (!valid(id)) return null;
    if (rooms.has(id)) return rooms.get(id);
    try {
      const r = JSON.parse(
        fs.readFileSync(path.join(dataDir, id + ".json"), "utf8"),
      );
      r.members = {};
      rooms.set(id, r);
      return r;
    } catch {
      return null;
    }
  };
  // Load persisted rooms once so the directory survives server restarts.
  for (const file of fs.readdirSync(dataDir)) {
    if (/^[a-f0-9]{48}\.json$/.test(file)) load(file.slice(0, -5));
  }
  app.get("/api/rooms", (_q, s) => {
    s.set("Cache-Control", "no-store");
    s.json({
      rooms: [...rooms.values()]
        .filter((r) => r.visibility === "public")
        .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
        .map((r) => ({
          id: r.id,
          title: r.title,
          participants: Object.keys(r.members).length,
          capacity: 8,
        })),
    });
  });
  const roster = (r) => io.to(r.id).emit("members", Object.values(r.members));
  app.post("/api/rooms", (q, s) => {
    if (!sameOrigin(q)) return s.sendStatus(403);
    const ip = q.socket.remoteAddress,
      now = Date.now();
    let l = limits.get(ip) || { at: now, n: 0 };
    if (now - l.at > 3600000) l = { at: now, n: 0 };
    limits.set(ip, l);
    if (++l.n > 30)
      return s
        .status(429)
        .json({ error: "Слишком много комнат. Попробуйте позже." });
    const id = randomBytes(24).toString("hex");
    const r = {
      id,
      title:
        String(q.body.title || "Совместное занятие")
          .trim()
          .slice(0, 80) || "Совместное занятие",
      visibility: q.body.visibility === "public" ? "public" : "private",
      createdAt: now,
      elements: {},
      files: {},
      messages: [],
      members: {},
    };
    rooms.set(id, r);
    save(r);
    s.json({ id });
  });
  app.get("/api/config", (_q, s) =>
    s.json({
      tutor: tutorConfig(),
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        ...(process.env.TURN_URL
          ? [
              {
                urls: process.env.TURN_URL,
                username: process.env.TURN_USERNAME,
                credential: process.env.TURN_CREDENTIAL,
              },
            ]
          : []),
      ],
    }),
  );
  const aiRequests = new Map();
  let activeAI = 0;
  app.post("/api/rooms/:id/tutor", async (q, s) => {
    if (!sameOrigin(q))
      return s.status(403).json({ error: "Недопустимый источник запроса." });
    if (!load(q.params.id))
      return s.status(404).json({ error: "Комната не найдена." });
    if (
      process.env.AI_ACCESS_CODE &&
      q.headers["x-ai-access-code"] !== process.env.AI_ACCESS_CODE
    )
      return s.status(403).json({ error: "Введите код доступа к ИИ." });
    const now = Date.now();
    let limit = aiRequests.get(q.params.id) || { at: now, n: 0 };
    if (now - limit.at > 60000) limit = { at: now, n: 0 };
    aiRequests.set(q.params.id, limit);
    if (++limit.n > 10 || activeAI >= 4)
      return s.status(429).json({ error: "ИИ занят. Подождите минуту." });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 150000);
    s.on("close", () => {
      if (!s.writableEnded) controller.abort();
    });
    activeAI++;
    try {
      s.json(
        await teach(q.body, {
          signal: controller.signal,
          transport: tutorTransport,
        }),
      );
    } catch (e) {
      if (!s.destroyed)
        s.status(502).json({
          error:
            e.name === "AbortError"
              ? "Запрос остановлен или истекло время ожидания."
              : e.message,
        });
    } finally {
      clearTimeout(timeout);
      activeAI--;
    }
  });
  app.get("/api/health", (_q, s) => s.json({ ok: true }));
  app.use(express.static(path.join(ROOT, "dist")));
  app.get("*", (_q, s) => s.sendFile(path.join(ROOT, "dist/index.html")));
  io.on("connection", (socket) => {
    let room = null,
      count = 0,
      tick = Date.now();
    socket.use((_packet, next) => {
      if (Date.now() - tick > 1000) {
        count = 0;
        tick = Date.now();
      }
      if (++count > 100) return next(new Error("Слишком много событий"));
      next();
    });
    socket.on("join", (data = {}, ack = () => {}) => {
      if (room) return ack({ error: "Уже в комнате" });
      const r = load(data.id);
      if (!r) return ack({ error: "Комната не найдена. Проверьте ссылку." });
      if (Object.keys(r.members).length >= 8)
        return ack({ error: "В комнате уже 8 участников" });
      room = r;
      socket.join(r.id);
      r.members[socket.id] = {
        id: socket.id,
        name:
          String(data.name || "Участник")
            .trim()
            .slice(0, 32) || "Участник",
        voice: false,
      };
      ack({
        room: {
          title: r.title,
          visibility: r.visibility === "public" ? "public" : "private",
          elements: Object.values(r.elements),
          files: r.files,
          messages: r.messages,
        },
        self: socket.id,
      });
      roster(r);
    });
    socket.on("patch", (data = {}, ack = () => {}) => {
      if (!room) return;
      try {
        if (!Array.isArray(data.elements) || data.elements.length > 3000)
          throw 0;
        const changed = [];
        for (const el of data.elements) {
          if (
            !el ||
            typeof el.id !== "string" ||
            !/^[\w-]{1,100}$/.test(el.id) ||
            ["__proto__", "constructor", "prototype"].includes(el.id) ||
            ![
              "rectangle",
              "ellipse",
              "diamond",
              "arrow",
              "line",
              "freedraw",
              "text",
              "image",
            ].includes(el.type) ||
            !Number.isFinite(el.version) ||
            !Number.isFinite(el.versionNonce) ||
            JSON.stringify(el).length > 350000
          )
            throw 0;
        }
        const files = data.files || {};
        for (const [id, f] of Object.entries(files)) {
          if (
            !/^[\w-]{1,100}$/.test(id) ||
            ["__proto__", "constructor", "prototype"].includes(id) ||
            !f ||
            f.id !== id ||
            !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(
              f.dataURL,
            ) ||
            f.dataURL.length > 4e6
          )
            throw 0;
        }
        if (
          new Set([
            ...Object.keys(room.elements),
            ...data.elements.map((e) => e.id),
          ]).size > 3000
        )
          throw 0;
        if (JSON.stringify({ ...room.files, ...files }).length > 20e6) throw 0;
        for (const el of data.elements) {
          const old = room.elements[el.id];
          if (
            !old ||
            el.version > old.version ||
            (el.version === old.version && el.versionNonce < old.versionNonce)
          ) {
            const clean = { ...el, link: null };
            room.elements[el.id] = clean;
            changed.push(clean);
          }
        }
        Object.assign(room.files, files);
        save(room);
        socket.to(room.id).emit("patch", { elements: changed, files });
        ack({
          ok: true,
          conflicts: data.elements
            .filter(
              (e) =>
                room.elements[e.id].version !== e.version ||
                room.elements[e.id].versionNonce !== e.versionNonce,
            )
            .map((e) => room.elements[e.id]),
        });
      } catch {
        ack({
          error:
            "Изменение не сохранено: лимит 3000 объектов, 3 МБ на картинку и 15 МБ изображений на комнату.",
        });
      }
    });
    socket.on("chat", (text, ack = () => {}) => {
      if (
        !room ||
        typeof text !== "string" ||
        !text.trim() ||
        text.length > 2000
      )
        return ack({ error: "Сообщение должно содержать 1–2000 символов" });
      const m = {
        id: randomUUID(),
        name: room.members[socket.id].name,
        text: text.trim(),
        at: Date.now(),
      };
      room.messages.push(m);
      room.messages = room.messages.slice(-100);
      save(room);
      io.to(room.id).emit("chat", m);
      ack({ ok: true });
    });
    socket.on("voice", (active) => {
      if (room) {
        room.members[socket.id].voice = active === true;
        roster(room);
      }
    });
    socket.on("signal", (data) => {
      if (
        room &&
        data &&
        room.members[data.to]?.voice &&
        room.members[socket.id]?.voice &&
        JSON.stringify(data.signal).length < 100000
      )
        io.to(data.to).emit("signal", { from: socket.id, signal: data.signal });
    });
    socket.on("disconnect", () => {
      if (room) {
        delete room.members[socket.id];
        roster(room);
      }
    });
  });
  return {
    http,
    io,
    close: () =>
      new Promise((resolve) => io.close(() => http.close(() => resolve()))),
  };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { http } = makeApp();
  http.listen(Number(process.env.PORT) || 3000, "0.0.0.0", () =>
    console.log(
      "Учись со мной: http://localhost:" + (process.env.PORT || 3000),
    ),
  );
}

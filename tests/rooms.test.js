import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { io } from "socket.io-client";
import { makeApp } from "../server.js";
const ack = (s, event, data) =>
  new Promise((resolve, reject) =>
    s.timeout(2500).emit(event, data, (e, r) => (e ? reject(e) : resolve(r))),
  );
const next = (s, event) => new Promise((resolve) => s.once(event, resolve));
test("rooms: isolation, concurrent objects, images, chat, late join and persistence", async () => {
  const dir = fs.mkdtempSync(path.resolve("tests/.room-"));
  let app = makeApp({ dataDir: dir });
  await new Promise((r) => app.http.listen(0, "127.0.0.1", r));
  let url = "http://127.0.0.1:" + app.http.address().port;
  const clients = [];
  async function client(id, name) {
    const s = io(url, { transports: ["websocket"], forceNew: true });
    clients.push(s);
    await next(s, "connect");
    const r = await ack(s, "join", { id, name });
    return [s, r];
  }
  async function create() {
    return (
      await (
        await fetch(url + "/api/rooms", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: '{"title":"Математика"}',
        })
      ).json()
    ).id;
  }
  try {
    const id = await create(),
      other = await create();
    assert.match(id, /^[a-f0-9]{48}$/);
    const [a] = await client(id, "Анна"),
      [b] = await client(id, "Борис"),
      [c] = await client(other, "Другая комната");
    const [, bad] = await client("0".repeat(48), "Нет");
    assert.ok(bad.error);
    let leaked = false;
    c.on("patch", () => (leaked = true));
    const el = (id, version = 1) => ({
      id,
      type: "rectangle",
      x: 10,
      y: 10,
      width: 40,
      height: 30,
      version,
      versionNonce: 1,
      isDeleted: false,
    });
    await Promise.all([
      ack(a, "patch", { elements: [el("A")] }),
      ack(b, "patch", { elements: [el("B")] }),
    ]);
    await ack(a, "patch", { elements: [{ ...el("A", 2), x: 80 }] });
    await ack(b, "patch", { elements: [el("A")] });
    const image = {
      id: "img1",
      mimeType: "image/png",
      dataURL: "data:image/png;base64,iVBORw0KGgo=",
      created: Date.now(),
    };
    await ack(a, "patch", { elements: [], files: { img1: image } });
    await ack(a, "chat", "Привет, решаем вместе");
    const [d, snapshot] = await client(id, "Новый");
    assert.equal(snapshot.room.elements.length, 2);
    assert.equal(snapshot.room.elements.find((e) => e.id === "A").x, 80);
    assert.equal(snapshot.room.messages[0].text, "Привет, решаем вместе");
    assert.equal(snapshot.room.files.img1.dataURL, image.dataURL);
    assert.equal(leaked, false);
    assert.ok(
      (await ack(a, "patch", { elements: [{ ...el("__proto__") }] })).error,
    );
    assert.ok(
      (
        await ack(a, "patch", {
          elements: [],
          files: {
            bad: { id: "bad", dataURL: "data:image/svg+xml;base64,PHN2Zz4=" },
          },
        })
      ).error,
    );
    let crossed = false;
    c.on("signal", () => (crossed = true));
    a.emit("voice", true);
    c.emit("voice", true);
    a.emit("signal", { to: c.id, signal: { test: true } });
    await ack(a, "chat", "Проверка");
    assert.equal(crossed, false);
    clients.forEach((s) => s.disconnect());
    await app.close();
    app = makeApp({ dataDir: dir });
    await new Promise((r) => app.http.listen(0, "127.0.0.1", r));
    url = "http://127.0.0.1:" + app.http.address().port;
    const [, restored] = await client(id, "После рестарта");
    assert.equal(restored.room.elements.length, 2);
    assert.equal(restored.room.messages.length, 2);
  } finally {
    clients.forEach((s) => s.disconnect());
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

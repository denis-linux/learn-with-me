import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { io } from "socket.io-client";
import { makeApp } from "../server.js";

test("public directory: opt-in, metadata only, join counts and restart persistence", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-directory-"));
  let app, url;
  const clients = [];
  async function start() {
    app = makeApp({ dataDir: dir });
    await new Promise(r => app.http.listen(0, "127.0.0.1", r));
    url = "http://127.0.0.1:" + app.http.address().port;
  }
  async function create(body) {
    const r = await fetch(url + "/api/rooms", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, 200);
    return (await r.json()).id;
  }
  const list = async () => {
    const r = await fetch(url + "/api/rooms");
    assert.equal(r.headers.get("cache-control"), "no-store");
    return (await r.json()).rooms;
  };
  async function join(id) {
    const s = io(url, { transports: ["websocket"], forceNew: true });
    clients.push(s);
    await new Promise((r, reject) => {
      s.once("connect", r); s.once("connect_error", reject);
    });
    const reply = await s.timeout(2000).emitWithAck("join", { id, name: "Гость" });
    assert.ok(!reply.error);
    return reply;
  }
  try {
    await start();
    assert.deepEqual(await list(), []);
    const hidden = await create({ title: "Скрытая" });
    await create({ title: "Тоже скрытая", visibility: "private" });
    await create({ title: "Неявное значение", visibility: true });
    const visible = await create({ title: "Математика", visibility: "public" });
    assert.deepEqual(await list(), [{ id: visible, title: "Математика", participants: 0, capacity: 8 }]);
    assert.equal((await join(hidden)).room.visibility, "private");
    assert.equal((await join(visible)).room.visibility, "public");
    assert.equal((await list())[0].participants, 1);
    clients.forEach(s => s.disconnect());
    await app.close();
    // Simulate an older room without visibility: must remain hidden.
    const file = path.join(dir, hidden + ".json");
    const old = JSON.parse(fs.readFileSync(file));
    delete old.visibility;
    fs.writeFileSync(file, JSON.stringify(old));
    await start();
    assert.deepEqual(await list(), [{ id: visible, title: "Математика", participants: 0, capacity: 8 }]);
    await join(visible);
    assert.equal((await list())[0].participants, 1);
  } finally {
    clients.forEach(s => s.disconnect());
    if (app) await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

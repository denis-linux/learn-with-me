import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { teach, validatePlan, validateInput, tutorConfig } from "../tutor.js";
import { makeApp } from "../server.js";
const board = [
  { id: "eq", type: "text", text: "3x + 7 = 22", x: 0, y: 0, w: 400, h: 100 },
];
const plan = {
  steps: [
    {
      text: "Вычтем семь.",
      actions: [
        { type: "highlight", target: "eq" },
        { type: "write", x: 0, y: 1100, text: "3x = 15" },
      ],
    },
  ],
};
test("tutor validates format, references and coordinates", () => {
  assert.deepEqual(validatePlan(plan, board), plan);
  for (const action of [
    { type: "eval", text: "alert(1)" },
    { type: "highlight", target: "absent" },
    { type: "write", x: Infinity, y: 1, text: "x" },
    { type: "arrow", x: 0, y: 0, x2: 4000, y2: 0 },
  ])
    assert.throws(() =>
      validatePlan({ steps: [{ text: "Test", actions: [action] }] }, board),
    );
  assert.throws(() =>
    validateInput({
      message: "Test",
      board,
      image: "https://example.com/image.png",
    }),
  );
});
test("mock model receives board, screenshot and conversational history", async () => {
  const image = "data:image/png;base64,iVBORw0KGgo=";
  const result = await teach(
    {
      message: "Почему?",
      board,
      image,
      history: [{ role: "user", content: "Помоги" }],
    },
    {
      transport: async (d) => {
        assert.equal(d.image, image);
        assert.equal(d.board[0].text, "3x + 7 = 22");
        assert.equal(d.history.length, 1);
        return { choices: [{ message: { content: JSON.stringify(plan) } }] };
      },
    },
  );
  assert.deepEqual(result, plan);
});
test("HTTP tutor requires a valid room and optional access code; secrets never in config", async () => {
  const dir = fs.mkdtempSync(path.resolve("tests/.ai-"));
  const old = process.env.AI_ACCESS_CODE;
  process.env.AI_ACCESS_CODE = "test-code";
  const app = makeApp({
    dataDir: dir,
    tutorTransport: async () => ({
      choices: [{ message: { content: JSON.stringify(plan) } }],
    }),
  });
  await new Promise((r) => app.http.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + app.http.address().port;
  try {
    const post = (p, d, code) =>
      fetch(url + p, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(code ? { "X-AI-Access-Code": code } : {}),
        },
        body: JSON.stringify(d),
      });
    const id = (await (await post("/api/rooms", { title: "Test" })).json()).id;
    const input = { message: "Помоги", board };
    assert.equal(
      (await post("/api/rooms/" + "0".repeat(48) + "/tutor", input)).status,
      404,
    );
    assert.equal(
      (await post("/api/rooms/" + id + "/tutor", input)).status,
      403,
    );
    const r = await post("/api/rooms/" + id + "/tutor", input, "test-code");
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), plan);
    const config = await (await fetch(url + "/api/config")).text();
    assert.ok(!config.includes("test-code"));
    assert.equal(tutorConfig().accessCodeRequired, true);
  } finally {
    if (old === undefined) delete process.env.AI_ACCESS_CODE;
    else process.env.AI_ACCESS_CODE = old;
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("GigaChat adapter: OAuth cache, 401 refresh, PNG upload, attachments and cleanup", async (t) => {
  const https = (await import("node:https")).default;
  const { EventEmitter } = await import("node:events");
  const saved = {
    AI_PROVIDER: process.env.AI_PROVIDER,
    GIGACHAT_AUTH_KEY: process.env.GIGACHAT_AUTH_KEY,
  };
  process.env.AI_PROVIDER = "gigachat";
  process.env.GIGACHAT_AUTH_KEY = "test-only-not-a-real-key";
  let oauth = 0,
    upload = 0,
    chat = 0,
    cleanup = 0;
  const sent = [];
  t.mock.method(https, "request", (url, opts, cb) => {
    const req = new EventEmitter();
    let body = "";
    req.setTimeout = () => {};
    req.write = (b) => (body += b.toString());
    req.destroy = (e) => req.emit("error", e);
    req.end = () =>
      queueMicrotask(() => {
        const res = new EventEmitter();
        res.statusCode = 200;
        let value;
        if (url.pathname.endsWith("/oauth")) {
          oauth++;
          assert.equal(
            opts.headers.Authorization,
            "Basic test-only-not-a-real-key",
          );
          assert.match(opts.headers.RqUID, /^[a-f0-9-]{36}$/);
          value = {
            access_token: "test-token-" + oauth,
            expires_at: Date.now() + 1800000,
          };
        } else if (url.pathname === "/v1/files") {
          upload++;
          assert.match(body, /name="purpose"/);
          assert.match(body, /general/);
          value = { id: "uploaded-file" };
        } else if (url.pathname.endsWith("/delete")) {
          cleanup++;
          value = { deleted: true };
        } else {
          chat++;
          if (chat === 1) {
            res.statusCode = 401;
            value = {};
          } else {
            const payload = JSON.parse(body);
            sent.push(payload);
            value = {
              choices: [{ message: { content: JSON.stringify(plan) } }],
            };
          }
        }
        cb(res);
        res.emit("data", Buffer.from(JSON.stringify(value)));
        res.emit("end");
      });
    return req;
  });
  try {
    const input = {
      message: "Объясни",
      board,
      image: "data:image/png;base64,iVBORw0KGgo=",
    };
    assert.deepEqual(await teach(input), plan);
    assert.deepEqual(await teach(input), plan);
    assert.equal(oauth, 2);
    assert.equal(upload, 2);
    assert.equal(cleanup, 2);
    assert.equal(chat, 3);
    assert.deepEqual(sent[0].messages.at(-1).attachments, ["uploaded-file"]);
    assert.equal(sent[0].response_format.type, "json_schema");
  } finally {
    for (const [k, v] of Object.entries(saved))
      v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
});

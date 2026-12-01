import "dotenv/config";
import { gigaCall, tutorConfig } from "../tutor.js";
try {
  const c = tutorConfig();
  if (c.provider !== "gigachat")
    throw Error("Эта проверка предназначена для GigaChat.");
  const r = await gigaCall("/models", { method: "GET" });
  console.log("Авторизация успешна. Доступные модели:");
  console.log((r.data || []).map((m) => m.id).join("\n"));
  console.log("Настроена:", c.model);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}

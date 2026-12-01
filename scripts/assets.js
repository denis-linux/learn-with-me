import fs from "node:fs";
fs.mkdirSync("public", { recursive: true });
fs.copyFileSync(
  "node_modules/simple-peer/simplepeer.min.js",
  "public/simplepeer.min.js",
);
fs.cpSync(
  "node_modules/@excalidraw/excalidraw/dist/prod/fonts",
  "public/fonts",
  { recursive: true },
);

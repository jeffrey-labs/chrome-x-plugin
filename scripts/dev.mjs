import chokidar from "chokidar";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { WebSocket, WebSocketServer } from "ws";

const root = resolve(import.meta.dirname, "..");
const port = 17373;

function buildExtension() {
  return new Promise((resolveBuild) => {
    const child = spawn(process.execPath, ["scripts/build.mjs"], {
      cwd: root,
      env: { ...process.env, EXTENSION_DEV: "1" },
      stdio: "inherit"
    });
    child.once("exit", (code) => resolveBuild(code === 0));
    child.once("error", () => resolveBuild(false));
  });
}

const initialBuildSucceeded = await buildExtension();
if (!initialBuildSucceeded) process.exit(1);

const server = new WebSocketServer({ host: "127.0.0.1", port });
server.on("listening", () => {
  console.log(`[dev] 热更新服务运行于 ws://127.0.0.1:${port}`);
  console.log("[dev] 首次使用请在 chrome://extensions 手动重新加载一次 dist/");
});

let debounceTimer = null;
let building = false;
let rebuildQueued = false;

function broadcastReload() {
  for (const client of server.clients) {
    if (client.readyState === WebSocket.OPEN) client.send("reload");
  }
}

async function rebuild() {
  if (building) {
    rebuildQueued = true;
    return;
  }
  building = true;
  console.log("[dev] 检测到文件变化，正在重新构建…");
  const succeeded = await buildExtension();
  if (succeeded) {
    console.log("[dev] 构建成功，正在重载扩展和 X 页面");
    broadcastReload();
  } else {
    console.error("[dev] 构建失败，保留当前浏览器页面");
  }
  building = false;
  if (rebuildQueued) {
    rebuildQueued = false;
    void rebuild();
  }
}

const watcher = chokidar.watch([
  resolve(root, "src"),
  resolve(root, "manifest.json"),
  resolve(root, "scripts/build.mjs")
], {
  ignoreInitial: true
});

watcher.on("all", () => {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => void rebuild(), 150);
});

async function shutdown() {
  if (debounceTimer) clearTimeout(debounceTimer);
  await watcher.close();
  server.close();
}

process.once("SIGINT", () => void shutdown().finally(() => process.exit(0)));
process.once("SIGTERM", () => void shutdown().finally(() => process.exit(0)));

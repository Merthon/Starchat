import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

const PORT = Number(process.env.PORT || 3010);
const HOST = process.env.HOST || "127.0.0.1";
const DATA_DIR = process.env.DATA_DIR || "./data";
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET must contain at least 32 characters");
}

mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(join(DATA_DIR, "uploads"), { recursive: true });
const db = new DatabaseSync(join(DATA_DIR, "songyu.db"));
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    symbol TEXT NOT NULL,
    tone TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_room_created_at
    ON messages(room_id, created_at DESC);
`);

const messageColumns = new Set(db.prepare("PRAGMA table_info(messages)").all().map((column) => column.name));
if (!messageColumns.has("message_type")) db.exec("ALTER TABLE messages ADD COLUMN message_type TEXT NOT NULL DEFAULT 'text'");
if (!messageColumns.has("image_url")) db.exec("ALTER TABLE messages ADD COLUMN image_url TEXT");

const seedRoom = db.prepare(`
  INSERT INTO rooms (id, name, description, symbol, tone, created_at)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    name = excluded.name,
    description = excluded.description,
    symbol = excluded.symbol,
    tone = excluded.tone
`);
const createdAt = new Date().toISOString();
for (const room of [
  ["forest", "松林客厅", "随便聊聊，认识新朋友", "松", "pine"],
  ["coding", "代码茶馆", "灵感、Bug 和深夜咖啡", "码", "amber"],
  ["night", "晚风树洞", "把今天轻轻说给晚风听", "夜", "blue"],
  ["music", "耳机分你一半", "分享此刻正在听的歌", "音", "rose"],
]) seedRoom.run(...room, createdAt);

const clients = new Map();
const rateLimits = new Map();
const uploadLimits = new Map();
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

function json(res, status, body, headers = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").filter(Boolean).map((part) => {
    const index = part.indexOf("=");
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1))];
  }));
}

function signSession(user) {
  const payload = Buffer.from(JSON.stringify({ uid: user.id, exp: Date.now() + 30 * 24 * 60 * 60 * 1000 })).toString("base64url");
  const signature = createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function currentUser(req) {
  const token = parseCookies(req).songyu_session;
  if (!token) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = createHmac("sha256", SESSION_SECRET).update(payload).digest();
  let actual;
  try { actual = Buffer.from(signature, "base64url"); } catch { return null; }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (session.exp < Date.now()) return null;
    return db.prepare("SELECT id, username FROM users WHERE id = ?").get(session.uid) || null;
  } catch { return null; }
}

function sessionCookie(req, user) {
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  return `songyu_session=${encodeURIComponent(signSession(user))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`;
}

function clearCookie(req) {
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  return `songyu_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    req.on("data", (chunk) => {
      length += chunk.length;
      if (length > 20_000) {
        reject(new Error("请求内容过大"));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); }
      catch { reject(new Error("请求格式不正确")); }
    });
    req.on("error", reject);
  });
}

function readBinaryBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const declaredLength = Number(req.headers["content-length"] || 0);
    if (declaredLength > maxBytes) return reject(Object.assign(new Error("图片不能超过 2MB"), { status: 413 }));
    const chunks = [];
    let length = 0;
    req.on("data", (chunk) => {
      length += chunk.length;
      if (length > maxBytes) {
        reject(Object.assign(new Error("图片不能超过 2MB"), { status: 413 }));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function detectImage(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { ext: "jpg", type: "image/jpeg" };
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: "png", type: "image/png" };
  const header = buffer.subarray(0, 6).toString("ascii");
  if (header === "GIF87a" || header === "GIF89a") return { ext: "gif", type: "image/gif" };
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") return { ext: "webp", type: "image/webp" };
  return null;
}

function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  return { salt, hash: scryptSync(password, salt, 64).toString("hex") };
}

function validUsername(value) {
  return typeof value === "string" && value.trim().length >= 2 && value.trim().length <= 18 && !/[<>\u0000-\u001f]/.test(value);
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; }
  catch { return false; }
}

function broadcast(roomId, event, value) {
  const data = `event: ${event}\ndata: ${JSON.stringify(value)}\n\n`;
  for (const client of clients.get(roomId) || []) client.res.write(data);
}

function broadcastPresence(roomId) {
  const roomClients = clients.get(roomId) || new Set();
  const users = new Map([...roomClients].map((client) => [client.user.id, client.user.username]));
  broadcast(roomId, "presence", { count: users.size, names: [...users.values()] });
}

function allowMessage(userId) {
  const now = Date.now();
  const recent = (rateLimits.get(userId) || []).filter((time) => now - time < 10_000);
  if (recent.length >= 6) return false;
  recent.push(now);
  rateLimits.set(userId, recent);
  return true;
}

function allowUpload(userId) {
  const now = Date.now();
  const recent = (uploadLimits.get(userId) || []).filter((time) => now - time < 60 * 60 * 1000);
  if (recent.length >= 30) return false;
  recent.push(now);
  uploadLimits.set(userId, recent);
  return true;
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const uploadMatch = url.pathname.match(/^\/uploads\/([a-f0-9-]+\.(jpg|png|webp|gif))$/);
  if (uploadMatch && req.method === "GET") {
    const types = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
    try {
      const file = readFileSync(join(DATA_DIR, "uploads", uploadMatch[1]));
      res.writeHead(200, { "Content-Type": types[uploadMatch[2]], "Cache-Control": "public, max-age=2592000, immutable", "X-Content-Type-Options": "nosniff" });
      return res.end(file);
    } catch { return json(res, 404, { error: "图片不存在" }); }
  }
  if (url.pathname === "/api/health" && req.method === "GET") return json(res, 200, { ok: true });
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && !sameOrigin(req)) return json(res, 403, { error: "请求来源无效" });

  if (url.pathname === "/api/client-log" && req.method === "POST") {
    const body = await readBody(req);
    const safeEvent = String(body.event || "unknown").slice(0, 80);
    const safeVersion = String(body.version || "unknown").slice(0, 40);
    const safeDetails = body.details && typeof body.details === "object" ? body.details : {};
    console.log(JSON.stringify({
      type: "client_event",
      event: safeEvent,
      version: safeVersion,
      details: safeDetails,
      ip: String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0],
      userAgent: String(req.headers["user-agent"] || "").slice(0, 180),
      at: new Date().toISOString(),
    }));
    return json(res, 202, { ok: true });
  }

  if (url.pathname === "/api/register" && req.method === "POST") {
    const body = await readBody(req);
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    if (!validUsername(username) || password.length < 6 || password.length > 72) return json(res, 400, { error: "昵称需要 2–18 个字，密码需要 6–72 位" });
    if (db.prepare("SELECT id FROM users WHERE username = ?").get(username)) return json(res, 409, { error: "这个昵称已经有人使用啦" });
    const user = { id: randomUUID(), username };
    const passwordData = hashPassword(password);
    db.prepare("INSERT INTO users (id, username, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(user.id, username, passwordData.hash, passwordData.salt, new Date().toISOString());
    return json(res, 201, { user }, { "Set-Cookie": sessionCookie(req, user) });
  }

  if (url.pathname === "/api/login" && req.method === "POST") {
    const body = await readBody(req);
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    const record = db.prepare("SELECT id, username, password_hash, password_salt FROM users WHERE username = ?").get(username);
    if (!record) return json(res, 401, { error: "昵称或密码不正确" });
    const candidate = Buffer.from(hashPassword(password, record.password_salt).hash, "hex");
    const expected = Buffer.from(record.password_hash, "hex");
    if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) return json(res, 401, { error: "昵称或密码不正确" });
    const user = { id: record.id, username: record.username };
    return json(res, 200, { user }, { "Set-Cookie": sessionCookie(req, user) });
  }

  if (url.pathname === "/api/logout" && req.method === "POST") return json(res, 200, { ok: true }, { "Set-Cookie": clearCookie(req) });

  const user = currentUser(req);
  if (!user) return json(res, 401, { error: "请先登录" });
  if (url.pathname === "/api/me" && req.method === "GET") return json(res, 200, { user });

  if (url.pathname === "/api/rooms" && req.method === "GET") {
    const rooms = db.prepare("SELECT id, name, description, symbol, tone FROM rooms ORDER BY created_at").all().map((room) => ({
      ...room,
      online: new Map([...(clients.get(room.id) || [])].map((client) => [client.user.id, true])).size,
    }));
    return json(res, 200, { rooms });
  }

  if (url.pathname === "/api/images" && req.method === "POST") {
    if (!allowUpload(user.id)) return json(res, 429, { error: "图片上传太频繁，请稍后再试" });
    let buffer;
    try { buffer = await readBinaryBody(req, MAX_IMAGE_BYTES); }
    catch (error) { return json(res, error.status || 400, { error: error.message || "图片上传失败" }); }
    const image = detectImage(buffer);
    if (!image) return json(res, 415, { error: "只支持 JPEG、PNG、WebP 和 GIF 图片" });
    const filename = `${randomUUID()}.${image.ext}`;
    writeFileSync(join(DATA_DIR, "uploads", filename), buffer, { flag: "wx", mode: 0o640 });
    console.log(JSON.stringify({ type: "image_saved", userId: user.id, filename, bytes: buffer.length, imageType: image.type, at: new Date().toISOString() }));
    return json(res, 201, { imageUrl: `/uploads/${filename}` });
  }

  if (url.pathname === "/api/messages" && req.method === "GET") {
    const roomId = url.searchParams.get("roomId");
    if (!db.prepare("SELECT id FROM rooms WHERE id = ?").get(roomId)) return json(res, 404, { error: "房间不存在" });
    const messages = db.prepare(`SELECT * FROM (
      SELECT id, room_id, user_id, username, content, message_type, image_url, created_at FROM messages
      WHERE room_id = ? ORDER BY created_at DESC LIMIT 100
    ) ORDER BY created_at ASC`).all(roomId);
    return json(res, 200, { messages });
  }

  if (url.pathname === "/api/messages" && req.method === "POST") {
    const body = await readBody(req);
    const roomId = String(body.roomId || "");
    const content = String(body.content || "").trim();
    const imageUrl = body.imageUrl ? String(body.imageUrl) : null;
    const validImageUrl = !imageUrl || /^\/uploads\/[a-f0-9-]+\.(jpg|png|webp|gif)$/.test(imageUrl);
    console.log(JSON.stringify({ type: "message_attempt", userId: user.id, roomId, length: content.length, hasImage: Boolean(imageUrl), at: new Date().toISOString() }));
    if (!db.prepare("SELECT id FROM rooms WHERE id = ?").get(roomId)) return json(res, 404, { error: "房间不存在" });
    if ((!content && !imageUrl) || content.length > 500) return json(res, 400, { error: "请输入文字或选择一张图片" });
    if (!validImageUrl) return json(res, 400, { error: "图片地址无效" });
    if (!allowMessage(user.id)) return json(res, 429, { error: "说慢一点点，休息几秒再发送吧" });
    const message = { id: randomUUID(), room_id: roomId, user_id: user.id, username: user.username, content, message_type: imageUrl ? "image" : "text", image_url: imageUrl, created_at: new Date().toISOString() };
    db.prepare("INSERT INTO messages (id, room_id, user_id, username, content, message_type, image_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(message.id, message.room_id, message.user_id, message.username, message.content, message.message_type, message.image_url, message.created_at);
    broadcast(roomId, "message", message);
    console.log(JSON.stringify({ type: "message_saved", messageId: message.id, userId: user.id, roomId, at: message.created_at }));
    return json(res, 201, { message });
  }

  if (url.pathname === "/api/events" && req.method === "GET") {
    const roomId = url.searchParams.get("roomId");
    if (!db.prepare("SELECT id FROM rooms WHERE id = ?").get(roomId)) return json(res, 404, { error: "房间不存在" });
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(": connected\n\n");
    const client = { res, user };
    if (!clients.has(roomId)) clients.set(roomId, new Set());
    clients.get(roomId).add(client);
    broadcastPresence(roomId);
    req.on("close", () => {
      clients.get(roomId)?.delete(client);
      if (!clients.get(roomId)?.size) clients.delete(roomId);
      broadcastPresence(roomId);
    });
    return;
  }

  return json(res, 404, { error: "接口不存在" });
}

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error(error);
    if (!res.headersSent) json(res, 500, { error: "服务器暂时开小差了" });
    else res.end();
  });
});

const heartbeat = setInterval(() => {
  for (const roomClients of clients.values()) for (const client of roomClients) client.res.write(": heartbeat\n\n");
}, 20_000);
heartbeat.unref();

server.listen(PORT, HOST, () => console.log(`Songyu API listening on http://${HOST}:${PORT}`));

function shutdown() {
  clearInterval(heartbeat);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5_000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

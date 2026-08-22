import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { basename, join } from "node:path";

const PORT = Number(process.env.PORT || 3010);
const HOST = process.env.HOST || "127.0.0.1";
const DATA_DIR = process.env.DATA_DIR || "./data";
const SESSION_SECRET = process.env.SESSION_SECRET;
const MESSAGE_TTL_MS = 12 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

if (!SESSION_SECRET || SESSION_SECRET.length < 32) throw new Error("SESSION_SECRET must contain at least 32 characters");

const uploadDirectory = join(DATA_DIR, "uploads");
mkdirSync(uploadDirectory, { recursive: true });
const db = new DatabaseSync(join(DATA_DIR, "songyu.db"));
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");
db.exec("PRAGMA secure_delete = ON");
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
  CREATE INDEX IF NOT EXISTS idx_messages_room_created_at ON messages(room_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS direct_conversations (
    id TEXT PRIMARY KEY,
    user_a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(user_a_id, user_b_id)
  );
  CREATE TABLE IF NOT EXISTS direct_messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES direct_conversations(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    content TEXT NOT NULL,
    message_type TEXT NOT NULL DEFAULT 'text',
    image_url TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    read_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_direct_messages_conversation_created ON direct_messages(conversation_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_direct_messages_expires ON direct_messages(expires_at);
  CREATE TABLE IF NOT EXISTS uploads (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename TEXT NOT NULL UNIQUE,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    scope TEXT NOT NULL DEFAULT 'pending',
    message_id TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_uploads_expires ON uploads(expires_at);
`);

const messageColumns = new Set(db.prepare("PRAGMA table_info(messages)").all().map((column) => column.name));
if (!messageColumns.has("message_type")) db.exec("ALTER TABLE messages ADD COLUMN message_type TEXT NOT NULL DEFAULT 'text'");
if (!messageColumns.has("image_url")) db.exec("ALTER TABLE messages ADD COLUMN image_url TEXT");
if (!messageColumns.has("expires_at")) db.exec("ALTER TABLE messages ADD COLUMN expires_at TEXT");
for (const message of db.prepare("SELECT id, created_at FROM messages WHERE expires_at IS NULL").all()) {
  const created = new Date(message.created_at).getTime();
  db.prepare("UPDATE messages SET expires_at = ? WHERE id = ?").run(new Date(created + MESSAGE_TTL_MS).toISOString(), message.id);
}
db.exec("CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at)");

const seedRoom = db.prepare(`
  INSERT INTO rooms (id, name, description, symbol, tone, created_at) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, symbol=excluded.symbol, tone=excluded.tone
`);
const seededAt = new Date().toISOString();
for (const room of [
  ["forest", "松林客厅", "随便聊聊，认识新朋友", "松", "pine"],
  ["coding", "代码茶馆", "灵感、Bug 和深夜咖啡", "码", "amber"],
  ["night", "晚风树洞", "把今天轻轻说给晚风听", "夜", "blue"],
  ["music", "耳机分你一半", "分享此刻正在听的歌", "音", "rose"],
]) seedRoom.run(...room, seededAt);

const roomClients = new Map();
const directClients = new Map();
const inboxClients = new Map();
const rateLimits = new Map();
const uploadLimits = new Map();

function json(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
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
  return `${payload}.${createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url")}`;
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
      if (length > 20_000) { reject(new Error("请求内容过大")); req.destroy(); }
      else chunks.push(chunk);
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
    if (Number(req.headers["content-length"] || 0) > maxBytes) return reject(Object.assign(new Error("图片不能超过 2MB"), { status: 413 }));
    const chunks = [];
    let length = 0;
    req.on("data", (chunk) => {
      length += chunk.length;
      if (length > maxBytes) { reject(Object.assign(new Error("图片不能超过 2MB"), { status: 413 })); req.destroy(); }
      else chunks.push(chunk);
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
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

function sseHeaders(res) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no" });
  res.write(": connected\n\n");
}

function broadcastTo(map, key, event, value) {
  const data = `event: ${event}\ndata: ${JSON.stringify(value)}\n\n`;
  for (const client of map.get(key) || []) client.res.write(data);
}

function broadcastInbox(userId, event, value) { broadcastTo(inboxClients, userId, event, value); }

function broadcastPresence(roomId) {
  const users = new Map([...(roomClients.get(roomId) || [])].map((client) => [client.user.id, client.user.username]));
  broadcastTo(roomClients, roomId, "presence", { count: users.size, users: [...users].map(([id, username]) => ({ id, username })) });
}

function onlineUserIds() {
  const ids = new Set(inboxClients.keys());
  for (const clients of roomClients.values()) for (const client of clients) ids.add(client.user.id);
  return ids;
}

function allowAction(map, userId, windowMs, limit) {
  const now = Date.now();
  const recent = (map.get(userId) || []).filter((time) => now - time < windowMs);
  if (recent.length >= limit) return false;
  recent.push(now);
  map.set(userId, recent);
  return true;
}

function participant(conversationId, userId) {
  return db.prepare("SELECT * FROM direct_conversations WHERE id=? AND (user_a_id=? OR user_b_id=?)").get(conversationId, userId, userId) || null;
}

function messageExpiry() { return new Date(Date.now() + MESSAGE_TTL_MS).toISOString(); }

function pendingUpload(imageUrl, ownerId) {
  const match = String(imageUrl || "").match(/^\/api\/media\/([a-f0-9-]+)$/);
  if (!match) return null;
  return db.prepare("SELECT * FROM uploads WHERE id=? AND owner_id=? AND scope='pending' AND expires_at>?").get(match[1], ownerId, new Date().toISOString()) || null;
}

function attachUpload(upload, scope, messageId, expiresAt) {
  if (upload) db.prepare("UPDATE uploads SET scope=?, message_id=?, expires_at=? WHERE id=?").run(scope, messageId, expiresAt, upload.id);
}

function deleteFile(filename) {
  if (!filename) return;
  try { unlinkSync(join(uploadDirectory, basename(filename))); } catch (error) { if (error.code !== "ENOENT") console.error(error); }
}

function conversationList(userId) {
  const now = new Date().toISOString();
  return db.prepare("SELECT * FROM direct_conversations WHERE user_a_id=? OR user_b_id=? ORDER BY updated_at DESC").all(userId, userId).map((conversation) => {
    const otherId = conversation.user_a_id === userId ? conversation.user_b_id : conversation.user_a_id;
    const other = db.prepare("SELECT id, username FROM users WHERE id=?").get(otherId);
    const last = db.prepare("SELECT content, message_type, created_at FROM direct_messages WHERE conversation_id=? AND expires_at>? ORDER BY created_at DESC LIMIT 1").get(conversation.id, now);
    const unread = db.prepare("SELECT COUNT(*) count FROM direct_messages WHERE conversation_id=? AND recipient_id=? AND read_at IS NULL AND expires_at>?").get(conversation.id, userId, now).count;
    return { id: conversation.id, user_id: other.id, username: other.username, last_message: last ? (last.message_type === "image" ? "[图片]" : last.content) : "开始一段私密对话", last_at: last?.created_at || conversation.updated_at, unread };
  });
}

function cleanupExpired() {
  const now = new Date().toISOString();
  const publicExpired = db.prepare("SELECT id, room_id, image_url FROM messages WHERE expires_at<=?").all(now);
  const directExpired = db.prepare("SELECT id, conversation_id, image_url FROM direct_messages WHERE expires_at<=?").all(now);
  const expiredUploads = db.prepare("SELECT id, filename FROM uploads WHERE expires_at<=?").all(now);
  db.prepare("DELETE FROM messages WHERE expires_at<=?").run(now);
  db.prepare("DELETE FROM direct_messages WHERE expires_at<=?").run(now);
  db.prepare("DELETE FROM uploads WHERE expires_at<=?").run(now);
  for (const upload of expiredUploads) deleteFile(upload.filename);
  for (const message of [...publicExpired, ...directExpired]) {
    const legacy = String(message.image_url || "").match(/^\/uploads\/([^/]+)$/);
    if (legacy) deleteFile(legacy[1]);
  }
  for (const roomId of new Set(publicExpired.map((message) => message.room_id))) broadcastTo(roomClients, roomId, "expired", { ids: publicExpired.filter((message) => message.room_id === roomId).map((message) => message.id) });
  for (const conversationId of new Set(directExpired.map((message) => message.conversation_id))) broadcastTo(directClients, conversationId, "expired", { ids: directExpired.filter((message) => message.conversation_id === conversationId).map((message) => message.id) });
  if (publicExpired.length || directExpired.length || expiredUploads.length) {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    console.log(JSON.stringify({ type: "cleanup", publicMessages: publicExpired.length, directMessages: directExpired.length, uploads: expiredUploads.length, at: now }));
  }
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (url.pathname === "/api/health" && req.method === "GET") return json(res, 200, { ok: true, retentionHours: 12 });
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && !sameOrigin(req)) return json(res, 403, { error: "请求来源无效" });

  if (url.pathname === "/api/client-log" && req.method === "POST") {
    const body = await readBody(req);
    console.log(JSON.stringify({ type: "client_event", event: String(body.event || "unknown").slice(0, 80), version: String(body.version || "unknown").slice(0, 40), details: body.details && typeof body.details === "object" ? body.details : {}, ip: String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0], userAgent: String(req.headers["user-agent"] || "").slice(0, 180), at: new Date().toISOString() }));
    return json(res, 202, { ok: true });
  }

  if (url.pathname === "/api/register" && req.method === "POST") {
    const body = await readBody(req);
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    if (!validUsername(username) || password.length < 6 || password.length > 72) return json(res, 400, { error: "昵称需要 2–18 个字，密码需要 6–72 位" });
    if (db.prepare("SELECT id FROM users WHERE username=?").get(username)) return json(res, 409, { error: "这个昵称已经有人使用啦" });
    const user = { id: randomUUID(), username };
    const passwordData = hashPassword(password);
    db.prepare("INSERT INTO users (id,username,password_hash,password_salt,created_at) VALUES (?,?,?,?,?)").run(user.id, username, passwordData.hash, passwordData.salt, new Date().toISOString());
    return json(res, 201, { user }, { "Set-Cookie": sessionCookie(req, user) });
  }

  if (url.pathname === "/api/login" && req.method === "POST") {
    const body = await readBody(req);
    const record = db.prepare("SELECT id,username,password_hash,password_salt FROM users WHERE username=?").get(String(body.username || "").trim());
    if (!record) return json(res, 401, { error: "昵称或密码不正确" });
    const candidate = Buffer.from(hashPassword(String(body.password || ""), record.password_salt).hash, "hex");
    const expected = Buffer.from(record.password_hash, "hex");
    if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) return json(res, 401, { error: "昵称或密码不正确" });
    const user = { id: record.id, username: record.username };
    return json(res, 200, { user }, { "Set-Cookie": sessionCookie(req, user) });
  }

  if (url.pathname === "/api/logout" && req.method === "POST") return json(res, 200, { ok: true }, { "Set-Cookie": clearCookie(req) });
  const user = currentUser(req);
  if (!user) return json(res, 401, { error: "请先登录" });
  if (url.pathname === "/api/me" && req.method === "GET") return json(res, 200, { user });

  const mediaMatch = url.pathname.match(/^\/api\/media\/([a-f0-9-]+)$/);
  if (mediaMatch && req.method === "GET") {
    const upload = db.prepare("SELECT * FROM uploads WHERE id=? AND expires_at>?").get(mediaMatch[1], new Date().toISOString());
    if (!upload) return json(res, 404, { error: "图片已销毁或不存在" });
    let allowed = upload.owner_id === user.id || upload.scope === "public";
    if (!allowed && upload.scope === "direct") {
      const direct = db.prepare("SELECT conversation_id FROM direct_messages WHERE id=?").get(upload.message_id);
      allowed = Boolean(direct && participant(direct.conversation_id, user.id));
    }
    if (!allowed) return json(res, 403, { error: "无权查看这张图片" });
    try {
      const file = readFileSync(join(uploadDirectory, upload.filename));
      res.writeHead(200, { "Content-Type": upload.mime_type, "Content-Length": file.length, "Cache-Control": "private, no-store, max-age=0", "Pragma": "no-cache", "X-Content-Type-Options": "nosniff" });
      return res.end(file);
    } catch { return json(res, 404, { error: "图片已销毁或不存在" }); }
  }

  if (url.pathname === "/api/rooms" && req.method === "GET") {
    const rooms = db.prepare("SELECT id,name,description,symbol,tone FROM rooms ORDER BY created_at").all().map((room) => ({ ...room, online: new Map([...(roomClients.get(room.id) || [])].map((client) => [client.user.id, true])).size }));
    return json(res, 200, { rooms });
  }

  if (url.pathname === "/api/users" && req.method === "GET") {
    const online = onlineUserIds();
    const query = `%${String(url.searchParams.get("q") || "").slice(0, 18)}%`;
    const users = db.prepare("SELECT id,username FROM users WHERE id<>? AND username LIKE ? ORDER BY username LIMIT 100").all(user.id, query).map((item) => ({ ...item, online: online.has(item.id) }));
    return json(res, 200, { users });
  }

  if (url.pathname === "/api/images" && req.method === "POST") {
    if (!allowAction(uploadLimits, user.id, 60 * 60 * 1000, 30)) return json(res, 429, { error: "图片上传太频繁，请稍后再试" });
    let buffer;
    try { buffer = await readBinaryBody(req, MAX_IMAGE_BYTES); } catch (error) { return json(res, error.status || 400, { error: error.message || "图片上传失败" }); }
    const image = detectImage(buffer);
    if (!image) return json(res, 415, { error: "只支持 JPEG、PNG、WebP 和 GIF 图片" });
    const id = randomUUID();
    const filename = `${id}.${image.ext}`;
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + MESSAGE_TTL_MS).toISOString();
    writeFileSync(join(uploadDirectory, filename), buffer, { flag: "wx", mode: 0o640 });
    db.prepare("INSERT INTO uploads (id,owner_id,filename,mime_type,size_bytes,scope,created_at,expires_at) VALUES (?,?,?,?,?,'pending',?,?)").run(id, user.id, filename, image.type, buffer.length, now, expiresAt);
    console.log(JSON.stringify({ type: "image_saved", userId: user.id, uploadId: id, bytes: buffer.length, imageType: image.type, at: now }));
    return json(res, 201, { imageUrl: `/api/media/${id}` });
  }

  if (url.pathname === "/api/messages" && req.method === "GET") {
    const roomId = url.searchParams.get("roomId");
    if (!db.prepare("SELECT id FROM rooms WHERE id=?").get(roomId)) return json(res, 404, { error: "房间不存在" });
    const messages = db.prepare(`SELECT * FROM (SELECT id,room_id,user_id,username,content,message_type,image_url,created_at,expires_at FROM messages WHERE room_id=? AND expires_at>? ORDER BY created_at DESC LIMIT 100) ORDER BY created_at ASC`).all(roomId, new Date().toISOString());
    return json(res, 200, { messages });
  }

  if (url.pathname === "/api/messages" && req.method === "POST") {
    const body = await readBody(req);
    const roomId = String(body.roomId || "");
    const content = String(body.content || "").trim();
    const imageUrl = body.imageUrl ? String(body.imageUrl) : null;
    const upload = imageUrl ? pendingUpload(imageUrl, user.id) : null;
    if (!db.prepare("SELECT id FROM rooms WHERE id=?").get(roomId)) return json(res, 404, { error: "房间不存在" });
    if ((!content && !imageUrl) || content.length > 500) return json(res, 400, { error: "请输入文字或选择一张图片" });
    if (imageUrl && !upload) return json(res, 400, { error: "图片已失效，请重新选择" });
    if (!allowAction(rateLimits, user.id, 10_000, 6)) return json(res, 429, { error: "说慢一点点，休息几秒再发送吧" });
    const expiresAt = messageExpiry();
    const message = { id: randomUUID(), room_id: roomId, user_id: user.id, username: user.username, content, message_type: imageUrl ? "image" : "text", image_url: imageUrl, created_at: new Date().toISOString(), expires_at: expiresAt };
    db.prepare("INSERT INTO messages (id,room_id,user_id,username,content,message_type,image_url,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)").run(message.id, roomId, user.id, user.username, content, message.message_type, imageUrl, message.created_at, expiresAt);
    attachUpload(upload, "public", message.id, expiresAt);
    broadcastTo(roomClients, roomId, "message", message);
    console.log(JSON.stringify({ type: "message_saved", messageId: message.id, userId: user.id, roomId, expiresAt }));
    return json(res, 201, { message });
  }

  if (url.pathname === "/api/events" && req.method === "GET") {
    const roomId = url.searchParams.get("roomId");
    if (!db.prepare("SELECT id FROM rooms WHERE id=?").get(roomId)) return json(res, 404, { error: "房间不存在" });
    sseHeaders(res);
    const client = { res, user };
    if (!roomClients.has(roomId)) roomClients.set(roomId, new Set());
    roomClients.get(roomId).add(client);
    broadcastPresence(roomId);
    req.on("close", () => { roomClients.get(roomId)?.delete(client); if (!roomClients.get(roomId)?.size) roomClients.delete(roomId); broadcastPresence(roomId); });
    return;
  }

  if (url.pathname === "/api/dm/conversations" && req.method === "GET") return json(res, 200, { conversations: conversationList(user.id) });

  if (url.pathname === "/api/dm/conversations" && req.method === "POST") {
    const body = await readBody(req);
    const recipientId = String(body.recipientId || "");
    const recipient = db.prepare("SELECT id,username FROM users WHERE id=?").get(recipientId);
    if (!recipient || recipient.id === user.id) return json(res, 400, { error: "无法发起这段私聊" });
    const [userA, userB] = [user.id, recipient.id].sort();
    const now = new Date().toISOString();
    db.prepare("INSERT OR IGNORE INTO direct_conversations (id,user_a_id,user_b_id,created_at,updated_at) VALUES (?,?,?,?,?)").run(randomUUID(), userA, userB, now, now);
    const conversation = db.prepare("SELECT id FROM direct_conversations WHERE user_a_id=? AND user_b_id=?").get(userA, userB);
    return json(res, 200, { conversation: { id: conversation.id, user_id: recipient.id, username: recipient.username, last_message: "开始一段私密对话", last_at: now, unread: 0 } });
  }

  if (url.pathname === "/api/dm/messages" && req.method === "GET") {
    const conversationId = String(url.searchParams.get("conversationId") || "");
    if (!participant(conversationId, user.id)) return json(res, 403, { error: "无权查看这段私聊" });
    const now = new Date().toISOString();
    const messages = db.prepare(`SELECT id,conversation_id,sender_id user_id,username,content,message_type,image_url,created_at,expires_at FROM direct_messages WHERE conversation_id=? AND expires_at>? ORDER BY created_at ASC LIMIT 100`).all(conversationId, now);
    db.prepare("UPDATE direct_messages SET read_at=? WHERE conversation_id=? AND recipient_id=? AND read_at IS NULL").run(now, conversationId, user.id);
    broadcastInbox(user.id, "conversations", { refresh: true });
    return json(res, 200, { messages });
  }

  if (url.pathname === "/api/dm/messages" && req.method === "POST") {
    const body = await readBody(req);
    const conversationId = String(body.conversationId || "");
    const conversation = participant(conversationId, user.id);
    if (!conversation) return json(res, 403, { error: "无权向这段私聊发送消息" });
    const content = String(body.content || "").trim();
    const imageUrl = body.imageUrl ? String(body.imageUrl) : null;
    const upload = imageUrl ? pendingUpload(imageUrl, user.id) : null;
    if ((!content && !imageUrl) || content.length > 500) return json(res, 400, { error: "请输入文字或选择一张图片" });
    if (imageUrl && !upload) return json(res, 400, { error: "图片已失效，请重新选择" });
    if (!allowAction(rateLimits, user.id, 10_000, 6)) return json(res, 429, { error: "说慢一点点，休息几秒再发送吧" });
    const recipientId = conversation.user_a_id === user.id ? conversation.user_b_id : conversation.user_a_id;
    const expiresAt = messageExpiry();
    const message = { id: randomUUID(), conversation_id: conversationId, user_id: user.id, sender_id: user.id, recipient_id: recipientId, username: user.username, content, message_type: imageUrl ? "image" : "text", image_url: imageUrl, created_at: new Date().toISOString(), expires_at: expiresAt };
    db.prepare("INSERT INTO direct_messages (id,conversation_id,sender_id,recipient_id,username,content,message_type,image_url,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(message.id, conversationId, user.id, recipientId, user.username, content, message.message_type, imageUrl, message.created_at, expiresAt);
    db.prepare("UPDATE direct_conversations SET updated_at=? WHERE id=?").run(message.created_at, conversationId);
    attachUpload(upload, "direct", message.id, expiresAt);
    broadcastTo(directClients, conversationId, "message", message);
    broadcastInbox(user.id, "conversations", { refresh: true });
    broadcastInbox(recipientId, "conversations", { refresh: true });
    console.log(JSON.stringify({ type: "direct_message_saved", messageId: message.id, conversationId, senderId: user.id, expiresAt }));
    return json(res, 201, { message });
  }

  if (url.pathname === "/api/dm/events" && req.method === "GET") {
    const conversationId = String(url.searchParams.get("conversationId") || "");
    if (!participant(conversationId, user.id)) return json(res, 403, { error: "无权连接这段私聊" });
    sseHeaders(res);
    const client = { res, user };
    if (!directClients.has(conversationId)) directClients.set(conversationId, new Set());
    directClients.get(conversationId).add(client);
    const now = new Date().toISOString();
    db.prepare("UPDATE direct_messages SET read_at=? WHERE conversation_id=? AND recipient_id=? AND read_at IS NULL").run(now, conversationId, user.id);
    req.on("close", () => { directClients.get(conversationId)?.delete(client); if (!directClients.get(conversationId)?.size) directClients.delete(conversationId); });
    return;
  }

  if (url.pathname === "/api/inbox/events" && req.method === "GET") {
    sseHeaders(res);
    const client = { res, user };
    if (!inboxClients.has(user.id)) inboxClients.set(user.id, new Set());
    inboxClients.get(user.id).add(client);
    req.on("close", () => { inboxClients.get(user.id)?.delete(client); if (!inboxClients.get(user.id)?.size) inboxClients.delete(user.id); });
    return;
  }

  return json(res, 404, { error: "接口不存在" });
}

cleanupExpired();
const cleanupTimer = setInterval(cleanupExpired, CLEANUP_INTERVAL_MS);
cleanupTimer.unref();

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error(error);
    if (!res.headersSent) json(res, 500, { error: "服务器暂时开小差了" }); else res.end();
  });
});

const heartbeat = setInterval(() => {
  for (const map of [roomClients, directClients, inboxClients]) for (const clients of map.values()) for (const client of clients) client.res.write(": heartbeat\n\n");
}, 20_000);
heartbeat.unref();

server.listen(PORT, HOST, () => console.log(`Songyu API listening on http://${HOST}:${PORT}`));

function shutdown() {
  clearInterval(heartbeat);
  clearInterval(cleanupTimer);
  server.close(() => { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); db.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 5_000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

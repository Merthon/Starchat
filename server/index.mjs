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
const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
const MAX_AUDIO_SECONDS = 60;
const MAX_GROUP_MEMBERS = 50;

if (!SESSION_SECRET || SESSION_SECRET.length < 32) throw new Error("SESSION_SECRET must contain at least 32 characters");

const uploadDirectory = join(DATA_DIR, "uploads");
mkdirSync(uploadDirectory, { recursive: true });
const db = new DatabaseSync(join(DATA_DIR, "songyu.db"));
db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
    symbol TEXT NOT NULL, tone TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    username TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_room_created_at ON messages(room_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS friendships (
    user_a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY(user_a_id, user_b_id)
  );
  CREATE TABLE IF NOT EXISTS friend_requests (
    id TEXT PRIMARY KEY,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    responded_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_friend_requests_recipient ON friend_requests(recipient_id,status,created_at DESC);
  CREATE TABLE IF NOT EXISTS blocks (
    blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY(blocker_id, blocked_id)
  );

  CREATE TABLE IF NOT EXISTS direct_conversations (
    id TEXT PRIMARY KEY,
    user_a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE(user_a_id, user_b_id)
  );
  CREATE TABLE IF NOT EXISTS direct_messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES direct_conversations(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    username TEXT NOT NULL, content TEXT NOT NULL,
    message_type TEXT NOT NULL DEFAULT 'text', image_url TEXT, audio_url TEXT, audio_duration INTEGER,
    created_at TEXT NOT NULL, expires_at TEXT NOT NULL, read_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_direct_messages_conversation_created ON direct_messages(conversation_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_direct_messages_expires ON direct_messages(expires_at);

  CREATE TABLE IF NOT EXISTS private_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS group_members (
    group_id TEXT NOT NULL REFERENCES private_groups(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member',
    joined_at TEXT NOT NULL,
    last_read_at TEXT NOT NULL,
    PRIMARY KEY(group_id,user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members(user_id,group_id);
  CREATE TABLE IF NOT EXISTS group_invites (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES private_groups(id) ON DELETE CASCADE,
    inviter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invitee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    responded_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_group_invites_invitee ON group_invites(invitee_id,status,created_at DESC);
  CREATE TABLE IF NOT EXISTS group_messages (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES private_groups(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    username TEXT NOT NULL, content TEXT NOT NULL,
    message_type TEXT NOT NULL DEFAULT 'text', image_url TEXT, audio_url TEXT, audio_duration INTEGER,
    created_at TEXT NOT NULL, expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_group_messages_created ON group_messages(group_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_group_messages_expires ON group_messages(expires_at);

  CREATE TABLE IF NOT EXISTS uploads (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename TEXT NOT NULL UNIQUE, mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL,
    scope TEXT NOT NULL DEFAULT 'pending', message_id TEXT,
    created_at TEXT NOT NULL, expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_uploads_expires ON uploads(expires_at);
`);

function tableColumns(table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
}

const userColumns = tableColumns("users");
if (!userColumns.has("songyu_id")) db.exec("ALTER TABLE users ADD COLUMN songyu_id TEXT");

function generateSongyuId() {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const bytes = randomBytes(8);
    const value = `SY${[...bytes].map((byte) => alphabet[byte % alphabet.length]).join("")}`;
    if (!db.prepare("SELECT id FROM users WHERE songyu_id=?").get(value)) return value;
  }
  throw new Error("Unable to generate a unique Songyu ID");
}

for (const user of db.prepare("SELECT id FROM users WHERE songyu_id IS NULL OR songyu_id='' ").all()) {
  db.prepare("UPDATE users SET songyu_id=? WHERE id=?").run(generateSongyuId(), user.id);
}
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_songyu_id ON users(songyu_id COLLATE NOCASE)");

const messageColumns = tableColumns("messages");
if (!messageColumns.has("message_type")) db.exec("ALTER TABLE messages ADD COLUMN message_type TEXT NOT NULL DEFAULT 'text'");
if (!messageColumns.has("image_url")) db.exec("ALTER TABLE messages ADD COLUMN image_url TEXT");
if (!messageColumns.has("expires_at")) db.exec("ALTER TABLE messages ADD COLUMN expires_at TEXT");
for (const message of db.prepare("SELECT id,created_at FROM messages WHERE expires_at IS NULL").all()) {
  db.prepare("UPDATE messages SET expires_at=? WHERE id=?").run(new Date(new Date(message.created_at).getTime() + MESSAGE_TTL_MS).toISOString(), message.id);
}
db.exec("CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at)");

const directColumns = tableColumns("direct_messages");
if (!directColumns.has("message_type")) db.exec("ALTER TABLE direct_messages ADD COLUMN message_type TEXT NOT NULL DEFAULT 'text'");
if (!directColumns.has("image_url")) db.exec("ALTER TABLE direct_messages ADD COLUMN image_url TEXT");
if (!directColumns.has("expires_at")) db.exec("ALTER TABLE direct_messages ADD COLUMN expires_at TEXT");
if (!directColumns.has("read_at")) db.exec("ALTER TABLE direct_messages ADD COLUMN read_at TEXT");
if (!directColumns.has("audio_url")) db.exec("ALTER TABLE direct_messages ADD COLUMN audio_url TEXT");
if (!directColumns.has("audio_duration")) db.exec("ALTER TABLE direct_messages ADD COLUMN audio_duration INTEGER");
const groupMessageColumns = tableColumns("group_messages");
if (!groupMessageColumns.has("audio_url")) db.exec("ALTER TABLE group_messages ADD COLUMN audio_url TEXT");
if (!groupMessageColumns.has("audio_duration")) db.exec("ALTER TABLE group_messages ADD COLUMN audio_duration INTEGER");

const roomClients = new Map(); // Legacy public rooms are never exposed; retained only for expiry broadcasts during migration.
const directClients = new Map();
const groupClients = new Map();
const inboxClients = new Map();
const messageLimits = new Map();
const uploadLimits = new Map();
const searchLimits = new Map();
const requestLimits = new Map();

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
    return db.prepare("SELECT id,username,songyu_id FROM users WHERE id=?").get(session.uid) || null;
  } catch { return null; }
}

function sessionCookie(req, user) {
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  // Deliberately omit Max-Age/Expires: closing the browser ends the login session.
  return `songyu_session=${encodeURIComponent(signSession(user))}; Path=/; HttpOnly; SameSite=Lax${secure}`;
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
      if (length > 40_000) { reject(new Error("请求内容过大")); req.destroy(); }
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
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return { ext: "png", type: "image/png" };
  const header = buffer.subarray(0, 6).toString("ascii");
  if (header === "GIF87a" || header === "GIF89a") return { ext: "gif", type: "image/gif" };
  if (buffer.length >= 12 && buffer.subarray(0,4).toString("ascii") === "RIFF" && buffer.subarray(8,12).toString("ascii") === "WEBP") return { ext: "webp", type: "image/webp" };
  return null;
}

function detectAudio(buffer) {
  if (buffer.length >= 4 && buffer.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]))) return { ext:"webm",type:"audio/webm" };
  if (buffer.length >= 4 && buffer.subarray(0,4).toString("ascii") === "OggS") return { ext:"ogg",type:"audio/ogg" };
  if (buffer.length >= 12 && buffer.subarray(4,8).toString("ascii") === "ftyp") return { ext:"m4a",type:"audio/mp4" };
  if (buffer.length >= 12 && buffer.subarray(0,4).toString("ascii") === "RIFF" && buffer.subarray(8,12).toString("ascii") === "WAVE") return { ext:"wav",type:"audio/wav" };
  if (buffer.length >= 3 && buffer.subarray(0,3).toString("ascii") === "ID3") return { ext:"mp3",type:"audio/mpeg" };
  if (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) return { ext:"mp3",type:"audio/mpeg" };
  return null;
}

function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  return { salt, hash: scryptSync(password, salt, 64).toString("hex") };
}

function validUsername(value) { return typeof value === "string" && value.trim().length >= 2 && value.trim().length <= 18 && !/[<>\u0000-\u001f]/.test(value); }
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
function messageExpiry() { return new Date(Date.now() + MESSAGE_TTL_MS).toISOString(); }

function sseHeaders(res) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no" });
  res.write(": connected\n\n");
}
function broadcastTo(map, key, event, value) {
  const data = `event: ${event}\ndata: ${JSON.stringify(value)}\n\n`;
  for (const client of map.get(key) || []) client.res.write(data);
}
function broadcastInbox(userId, sections = ["messages"]) { broadcastTo(inboxClients, userId, "refresh", { sections }); }
function broadcastFriends(userIds) { for (const id of userIds) broadcastInbox(id, ["friends","requests","messages"]); }

function allowAction(map, key, windowMs, limit) {
  const now = Date.now();
  const recent = (map.get(key) || []).filter((time) => now - time < windowMs);
  if (recent.length >= limit) return false;
  recent.push(now); map.set(key, recent); return true;
}

function pair(a, b) { return [a, b].sort(); }
function areFriends(a, b) {
  const [userA, userB] = pair(a, b);
  return Boolean(db.prepare("SELECT 1 FROM friendships WHERE user_a_id=? AND user_b_id=?").get(userA, userB));
}
function blockedEitherWay(a, b) {
  return Boolean(db.prepare("SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)").get(a,b,b,a));
}
function participant(conversationId, userId) {
  return db.prepare("SELECT * FROM direct_conversations WHERE id=? AND (user_a_id=? OR user_b_id=?)").get(conversationId,userId,userId) || null;
}
function groupMember(groupId, userId) {
  return db.prepare("SELECT gm.*,g.owner_id,g.name FROM group_members gm JOIN private_groups g ON g.id=gm.group_id WHERE gm.group_id=? AND gm.user_id=?").get(groupId,userId) || null;
}
function onlineUserIds() {
  const ids = new Set(inboxClients.keys());
  for (const clients of directClients.values()) for (const client of clients) ids.add(client.user.id);
  for (const clients of groupClients.values()) for (const client of clients) ids.add(client.user.id);
  return ids;
}
function closeGroupClient(groupId, userId, reason = "removed") {
  for (const client of [...(groupClients.get(groupId) || [])]) if (client.user.id === userId) {
    client.res.write(`event: membership_removed\ndata: ${JSON.stringify({ reason })}\n\n`);
    client.res.end();
    groupClients.get(groupId)?.delete(client);
  }
  if (!groupClients.get(groupId)?.size) groupClients.delete(groupId);
}

function pendingUpload(imageUrl, ownerId) {
  const match = String(imageUrl || "").match(/^\/api\/media\/([a-f0-9-]+)$/);
  if (!match) return null;
  return db.prepare("SELECT * FROM uploads WHERE id=? AND owner_id=? AND scope='pending' AND expires_at>?").get(match[1],ownerId,new Date().toISOString()) || null;
}
function attachUpload(upload, scope, messageId, expiresAt) {
  if (upload) db.prepare("UPDATE uploads SET scope=?,message_id=?,expires_at=? WHERE id=?").run(scope,messageId,expiresAt,upload.id);
}
function deleteFile(filename) {
  if (!filename) return;
  try { unlinkSync(join(uploadDirectory, basename(filename))); } catch (error) { if (error.code !== "ENOENT") console.error(error); }
}

function friendList(userId) {
  const online = onlineUserIds();
  return db.prepare(`
    SELECT u.id,u.username,u.songyu_id FROM friendships f JOIN users u
    ON u.id=CASE WHEN f.user_a_id=? THEN f.user_b_id ELSE f.user_a_id END
    WHERE f.user_a_id=? OR f.user_b_id=? ORDER BY u.username COLLATE NOCASE
  `).all(userId,userId,userId).map((item) => ({ ...item, online: online.has(item.id) }));
}

function requestList(userId) {
  const incoming = db.prepare(`SELECT fr.id,fr.note,fr.created_at,u.id user_id,u.username,u.songyu_id FROM friend_requests fr JOIN users u ON u.id=fr.sender_id WHERE fr.recipient_id=? AND fr.status='pending' ORDER BY fr.created_at DESC`).all(userId);
  const outgoing = db.prepare(`SELECT fr.id,fr.note,fr.created_at,u.id user_id,u.username,u.songyu_id FROM friend_requests fr JOIN users u ON u.id=fr.recipient_id WHERE fr.sender_id=? AND fr.status='pending' ORDER BY fr.created_at DESC`).all(userId);
  return { incoming, outgoing };
}

function conversationList(userId) {
  const now = new Date().toISOString();
  return db.prepare("SELECT * FROM direct_conversations WHERE user_a_id=? OR user_b_id=? ORDER BY updated_at DESC").all(userId,userId).map((conversation) => {
    const otherId = conversation.user_a_id === userId ? conversation.user_b_id : conversation.user_a_id;
    const other = db.prepare("SELECT id,username,songyu_id FROM users WHERE id=?").get(otherId);
    if (!other) return null;
    const last = db.prepare("SELECT content,message_type,created_at FROM direct_messages WHERE conversation_id=? AND expires_at>? ORDER BY created_at DESC LIMIT 1").get(conversation.id,now);
    const canMessage = areFriends(userId,otherId) && !blockedEitherWay(userId,otherId);
    // Empty legacy conversations and expired deleted-friend threads must not leave strangers in the message list.
    if (!canMessage && !last) return null;
    const unread = db.prepare("SELECT COUNT(*) count FROM direct_messages WHERE conversation_id=? AND recipient_id=? AND read_at IS NULL AND expires_at>?").get(conversation.id,userId,now).count;
    return { id: conversation.id, user_id: other.id, username: other.username, songyu_id: other.songyu_id, last_message: last ? (last.message_type === "image" ? "[图片]" : last.message_type === "voice" ? "[语音]" : last.content) : "开始一段私密对话", last_at: last?.created_at || conversation.updated_at, unread, can_message: canMessage };
  }).filter(Boolean);
}

function groupList(userId) {
  const now = new Date().toISOString();
  return db.prepare(`SELECT g.*,gm.joined_at,gm.last_read_at,gm.role,(SELECT COUNT(*) FROM group_members x WHERE x.group_id=g.id) member_count FROM private_groups g JOIN group_members gm ON gm.group_id=g.id WHERE gm.user_id=? ORDER BY g.updated_at DESC`).all(userId).map((group) => {
    const last = db.prepare("SELECT content,message_type,created_at FROM group_messages WHERE group_id=? AND created_at>=? AND expires_at>? ORDER BY created_at DESC LIMIT 1").get(group.id,group.joined_at,now);
    const unread = db.prepare("SELECT COUNT(*) count FROM group_messages WHERE group_id=? AND sender_id<>? AND created_at>? AND created_at>=? AND expires_at>?").get(group.id,userId,group.last_read_at,group.joined_at,now).count;
    return { id: group.id, name: group.name, owner_id: group.owner_id, role: group.role, member_count: group.member_count, last_message: last ? (last.message_type === "image" ? "[图片]" : last.message_type === "voice" ? "[语音]" : last.content) : "私密群聊已创建", last_at: last?.created_at || group.updated_at, unread };
  });
}

function inviteList(userId) {
  return db.prepare(`SELECT gi.id,gi.created_at,g.id group_id,g.name,u.id inviter_id,u.username inviter_name,(SELECT COUNT(*) FROM group_members gm WHERE gm.group_id=g.id) member_count FROM group_invites gi JOIN private_groups g ON g.id=gi.group_id JOIN users u ON u.id=gi.inviter_id WHERE gi.invitee_id=? AND gi.status='pending' ORDER BY gi.created_at DESC`).all(userId);
}

function cleanupExpired() {
  const now = new Date().toISOString();
  const publicExpired = db.prepare("SELECT id,room_id,image_url FROM messages WHERE expires_at<=?").all(now);
  const directExpired = db.prepare("SELECT id,conversation_id,image_url FROM direct_messages WHERE expires_at<=?").all(now);
  const groupExpired = db.prepare("SELECT id,group_id,image_url FROM group_messages WHERE expires_at<=?").all(now);
  const expiredUploads = db.prepare("SELECT id,filename FROM uploads WHERE expires_at<=?").all(now);
  db.prepare("DELETE FROM messages WHERE expires_at<=?").run(now);
  db.prepare("DELETE FROM direct_messages WHERE expires_at<=?").run(now);
  db.prepare("DELETE FROM group_messages WHERE expires_at<=?").run(now);
  db.prepare("DELETE FROM uploads WHERE expires_at<=?").run(now);
  for (const upload of expiredUploads) deleteFile(upload.filename);
  for (const message of [...publicExpired,...directExpired,...groupExpired]) {
    const legacy = String(message.image_url || "").match(/^\/uploads\/([^/]+)$/);
    if (legacy) deleteFile(legacy[1]);
  }
  for (const conversationId of new Set(directExpired.map((item) => item.conversation_id))) broadcastTo(directClients,conversationId,"expired",{ ids: directExpired.filter((item) => item.conversation_id===conversationId).map((item) => item.id) });
  for (const groupId of new Set(groupExpired.map((item) => item.group_id))) broadcastTo(groupClients,groupId,"expired",{ ids: groupExpired.filter((item) => item.group_id===groupId).map((item) => item.id) });
  if (publicExpired.length || directExpired.length || groupExpired.length || expiredUploads.length) {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    console.log(JSON.stringify({ type:"cleanup",publicMessages:publicExpired.length,directMessages:directExpired.length,groupMessages:groupExpired.length,uploads:expiredUploads.length,at:now }));
  }
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (url.pathname === "/api/health" && req.method === "GET") return json(res,200,{ ok:true,retentionHours:12,mode:"private" });
  if (["POST","PUT","PATCH","DELETE"].includes(req.method) && !sameOrigin(req)) return json(res,403,{ error:"请求来源无效" });

  if (url.pathname === "/api/client-log" && req.method === "POST") {
    const body = await readBody(req);
    console.log(JSON.stringify({ type:"client_event",event:String(body.event || "unknown").slice(0,80),version:String(body.version || "unknown").slice(0,40),details:body.details && typeof body.details === "object" ? body.details : {},ip:String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0],userAgent:String(req.headers["user-agent"] || "").slice(0,180),at:new Date().toISOString() }));
    return json(res,202,{ ok:true });
  }

  if (url.pathname === "/api/register" && req.method === "POST") {
    const body = await readBody(req);
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    if (!validUsername(username) || password.length < 6 || password.length > 72) return json(res,400,{ error:"昵称需要 2–18 个字，密码需要 6–72 位" });
    if (db.prepare("SELECT id FROM users WHERE username=?").get(username)) return json(res,409,{ error:"这个昵称已经有人使用啦" });
    const user = { id:randomUUID(),username,songyu_id:generateSongyuId() };
    const passwordData = hashPassword(password);
    db.prepare("INSERT INTO users (id,username,songyu_id,password_hash,password_salt,created_at) VALUES (?,?,?,?,?,?)").run(user.id,username,user.songyu_id,passwordData.hash,passwordData.salt,new Date().toISOString());
    return json(res,201,{ user },{ "Set-Cookie":sessionCookie(req,user) });
  }

  if (url.pathname === "/api/login" && req.method === "POST") {
    const body = await readBody(req);
    const record = db.prepare("SELECT id,username,songyu_id,password_hash,password_salt FROM users WHERE username=?").get(String(body.username || "").trim());
    if (!record) return json(res,401,{ error:"昵称或密码不正确" });
    const candidate = Buffer.from(hashPassword(String(body.password || ""),record.password_salt).hash,"hex");
    const expected = Buffer.from(record.password_hash,"hex");
    if (candidate.length !== expected.length || !timingSafeEqual(candidate,expected)) return json(res,401,{ error:"昵称或密码不正确" });
    const user = { id:record.id,username:record.username,songyu_id:record.songyu_id };
    return json(res,200,{ user },{ "Set-Cookie":sessionCookie(req,user) });
  }

  if (url.pathname === "/api/logout" && req.method === "POST") return json(res,200,{ ok:true },{ "Set-Cookie":clearCookie(req) });
  const user = currentUser(req);
  if (!user) return json(res,401,{ error:"请先登录" });
  if (url.pathname === "/api/me" && req.method === "GET") return json(res,200,{ user });

  const mediaMatch = url.pathname.match(/^\/api\/media\/([a-f0-9-]+)$/);
  if (mediaMatch && req.method === "GET") {
    const upload = db.prepare("SELECT * FROM uploads WHERE id=? AND expires_at>?").get(mediaMatch[1],new Date().toISOString());
    if (!upload) return json(res,404,{ error:"图片已销毁或不存在" });
    let allowed = upload.owner_id === user.id;
    if (!allowed && upload.scope === "direct") {
      const message = db.prepare("SELECT conversation_id FROM direct_messages WHERE id=? AND expires_at>?").get(upload.message_id,new Date().toISOString());
      allowed = Boolean(message && participant(message.conversation_id,user.id));
    }
    if (!allowed && upload.scope === "group") {
      const message = db.prepare("SELECT group_id,created_at FROM group_messages WHERE id=? AND expires_at>?").get(upload.message_id,new Date().toISOString());
      const member = message ? groupMember(message.group_id,user.id) : null;
      allowed = Boolean(message && member && member.joined_at <= message.created_at);
    }
    if (!allowed) return json(res,403,{ error:"无权查看这张图片" });
    try {
      const file = readFileSync(join(uploadDirectory,upload.filename));
      res.writeHead(200,{ "Content-Type":upload.mime_type,"Content-Length":file.length,"Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","X-Content-Type-Options":"nosniff" });
      return res.end(file);
    } catch { return json(res,404,{ error:"图片已销毁或不存在" }); }
  }

  if (url.pathname === "/api/images" && req.method === "POST") {
    if (!allowAction(uploadLimits,user.id,60*60*1000,30)) return json(res,429,{ error:"图片上传太频繁，请稍后再试" });
    let buffer;
    try { buffer = await readBinaryBody(req,MAX_IMAGE_BYTES); } catch (error) { return json(res,error.status || 400,{ error:error.message || "图片上传失败" }); }
    const image = detectImage(buffer);
    if (!image) return json(res,415,{ error:"只支持 JPEG、PNG、WebP 和 GIF 图片" });
    const id = randomUUID(); const filename = `${id}.${image.ext}`; const now = new Date().toISOString(); const expiresAt = messageExpiry();
    writeFileSync(join(uploadDirectory,filename),buffer,{ flag:"wx",mode:0o640 });
    db.prepare("INSERT INTO uploads (id,owner_id,filename,mime_type,size_bytes,scope,created_at,expires_at) VALUES (?,?,?,?,?,'pending',?,?)").run(id,user.id,filename,image.type,buffer.length,now,expiresAt);
    return json(res,201,{ imageUrl:`/api/media/${id}` });
  }

  if (url.pathname === "/api/audio" && req.method === "POST") {
    if (!allowAction(uploadLimits,`${user.id}:audio`,60*60*1000,60)) return json(res,429,{ error:"语音发送太频繁，请稍后再试" });
    let buffer;
    try { buffer = await readBinaryBody(req,MAX_AUDIO_BYTES); } catch (error) { return json(res,error.status || 400,{ error:error.message?.replace("图片","语音") || "语音上传失败" }); }
    const audio = detectAudio(buffer);
    if (!audio) return json(res,415,{ error:"不支持这种语音格式" });
    const id = randomUUID(); const filename = `${id}.${audio.ext}`; const now = new Date().toISOString(); const expiresAt = messageExpiry();
    writeFileSync(join(uploadDirectory,filename),buffer,{ flag:"wx",mode:0o640 });
    db.prepare("INSERT INTO uploads (id,owner_id,filename,mime_type,size_bytes,scope,created_at,expires_at) VALUES (?,?,?,?,?,'pending',?,?)").run(id,user.id,filename,audio.type,buffer.length,now,expiresAt);
    return json(res,201,{ audioUrl:`/api/media/${id}` });
  }

  if (url.pathname === "/api/friends" && req.method === "GET") return json(res,200,{ friends:friendList(user.id) });

  if (url.pathname === "/api/friends/search" && req.method === "GET") {
    if (!allowAction(searchLimits,user.id,60_000,30)) return json(res,429,{ error:"搜索太频繁，请稍后再试" });
    const songyuId = String(url.searchParams.get("songyuId") || "").trim().toUpperCase();
    if (!/^SY[23456789A-HJ-NP-Z]{8}$/.test(songyuId)) return json(res,400,{ error:"请输入完整的松语号" });
    const found = db.prepare("SELECT id,username,songyu_id FROM users WHERE songyu_id=? AND id<>?").get(songyuId,user.id);
    if (!found || blockedEitherWay(user.id,found.id)) return json(res,404,{ error:"没有找到这个松语号" });
    const pending = db.prepare("SELECT id,sender_id,recipient_id FROM friend_requests WHERE status='pending' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?)) ORDER BY created_at DESC LIMIT 1").get(user.id,found.id,found.id,user.id);
    return json(res,200,{ user:{ ...found,is_friend:areFriends(user.id,found.id),request_status:pending ? (pending.sender_id===user.id ? "outgoing" : "incoming") : null } });
  }

  if (url.pathname === "/api/friend-requests" && req.method === "GET") return json(res,200,requestList(user.id));

  if (url.pathname === "/api/friend-requests" && req.method === "POST") {
    if (!allowAction(requestLimits,user.id,60*60*1000,20)) return json(res,429,{ error:"好友申请太频繁，请稍后再试" });
    const body = await readBody(req); const recipientId = String(body.recipientId || ""); const note = String(body.note || "").trim().slice(0,60);
    const recipient = db.prepare("SELECT id FROM users WHERE id=?").get(recipientId);
    if (!recipient || recipientId === user.id) return json(res,400,{ error:"无法发送这条好友申请" });
    if (blockedEitherWay(user.id,recipientId)) return json(res,403,{ error:"暂时无法添加这个用户" });
    if (areFriends(user.id,recipientId)) return json(res,409,{ error:"你们已经是好友啦" });
    const existing = db.prepare("SELECT id FROM friend_requests WHERE status='pending' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))").get(user.id,recipientId,recipientId,user.id);
    if (existing) return json(res,409,{ error:"已经有一条待处理的好友申请" });
    const id = randomUUID();
    db.prepare("INSERT INTO friend_requests (id,sender_id,recipient_id,note,status,created_at) VALUES (?,?,?,?,'pending',?)").run(id,user.id,recipientId,note,new Date().toISOString());
    broadcastInbox(recipientId,["requests"]); broadcastInbox(user.id,["requests"]);
    return json(res,201,{ request:{ id } });
  }

  if (url.pathname === "/api/friend-requests/respond" && req.method === "POST") {
    const body = await readBody(req); const requestId = String(body.requestId || ""); const action = String(body.action || "");
    const request = db.prepare("SELECT * FROM friend_requests WHERE id=? AND recipient_id=? AND status='pending'").get(requestId,user.id);
    if (!request || !["accept","reject"].includes(action)) return json(res,400,{ error:"这条好友申请已经失效" });
    const now = new Date().toISOString();
    if (action === "accept") {
      if (blockedEitherWay(user.id,request.sender_id)) return json(res,403,{ error:"暂时无法接受这条申请" });
      const [userA,userB] = pair(user.id,request.sender_id);
      db.exec("BEGIN");
      try {
        db.prepare("UPDATE friend_requests SET status='accepted',responded_at=? WHERE id=?").run(now,requestId);
        db.prepare("INSERT OR IGNORE INTO friendships (user_a_id,user_b_id,created_at) VALUES (?,?,?)").run(userA,userB,now);
        db.prepare("UPDATE friend_requests SET status='superseded',responded_at=? WHERE id<>? AND status='pending' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))").run(now,requestId,user.id,request.sender_id,request.sender_id,user.id);
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    } else db.prepare("UPDATE friend_requests SET status='rejected',responded_at=? WHERE id=?").run(now,requestId);
    broadcastFriends([user.id,request.sender_id]);
    return json(res,200,{ ok:true });
  }

  const friendDelete = url.pathname.match(/^\/api\/friends\/([a-f0-9-]+)$/);
  if (friendDelete && req.method === "DELETE") {
    const friendId = friendDelete[1]; const [userA,userB] = pair(user.id,friendId);
    db.prepare("DELETE FROM friendships WHERE user_a_id=? AND user_b_id=?").run(userA,userB);
    broadcastFriends([user.id,friendId]); return json(res,200,{ ok:true });
  }

  if (url.pathname === "/api/blocks" && req.method === "POST") {
    const body = await readBody(req); const blockedId = String(body.userId || "");
    if (!db.prepare("SELECT id FROM users WHERE id=? AND id<>?").get(blockedId,user.id)) return json(res,400,{ error:"用户不存在" });
    const [userA,userB] = pair(user.id,blockedId); const now = new Date().toISOString();
    db.exec("BEGIN");
    try {
      db.prepare("INSERT OR IGNORE INTO blocks (blocker_id,blocked_id,created_at) VALUES (?,?,?)").run(user.id,blockedId,now);
      db.prepare("DELETE FROM friendships WHERE user_a_id=? AND user_b_id=?").run(userA,userB);
      db.prepare("UPDATE friend_requests SET status='blocked',responded_at=? WHERE status='pending' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))").run(now,user.id,blockedId,blockedId,user.id);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    broadcastFriends([user.id,blockedId]); return json(res,200,{ ok:true });
  }

  if (url.pathname === "/api/dm/conversations" && req.method === "GET") return json(res,200,{ conversations:conversationList(user.id) });
  if (url.pathname === "/api/dm/conversations" && req.method === "POST") {
    const body = await readBody(req); const recipientId = String(body.recipientId || "");
    const recipient = db.prepare("SELECT id,username,songyu_id FROM users WHERE id=?").get(recipientId);
    if (!recipient || recipient.id===user.id || !areFriends(user.id,recipient.id) || blockedEitherWay(user.id,recipient.id)) return json(res,403,{ error:"只有好友之间才能发起私聊" });
    const [userA,userB] = pair(user.id,recipient.id); const now = new Date().toISOString();
    db.prepare("INSERT OR IGNORE INTO direct_conversations (id,user_a_id,user_b_id,created_at,updated_at) VALUES (?,?,?,?,?)").run(randomUUID(),userA,userB,now,now);
    const conversation = db.prepare("SELECT id,updated_at FROM direct_conversations WHERE user_a_id=? AND user_b_id=?").get(userA,userB);
    return json(res,200,{ conversation:{ id:conversation.id,user_id:recipient.id,username:recipient.username,songyu_id:recipient.songyu_id,last_message:"开始一段私密对话",last_at:conversation.updated_at,unread:0,can_message:true } });
  }

  if (url.pathname === "/api/dm/messages" && req.method === "GET") {
    const conversationId = String(url.searchParams.get("conversationId") || "");
    if (!participant(conversationId,user.id)) return json(res,403,{ error:"无权查看这段私聊" });
    const now = new Date().toISOString();
    const messages = db.prepare("SELECT id,conversation_id,sender_id user_id,username,content,message_type,image_url,audio_url,audio_duration,created_at,expires_at FROM direct_messages WHERE conversation_id=? AND expires_at>? ORDER BY created_at ASC LIMIT 100").all(conversationId,now);
    db.prepare("UPDATE direct_messages SET read_at=? WHERE conversation_id=? AND recipient_id=? AND read_at IS NULL").run(now,conversationId,user.id);
    broadcastInbox(user.id,["messages"]); return json(res,200,{ messages });
  }

  if (url.pathname === "/api/dm/messages" && req.method === "POST") {
    const body = await readBody(req); const conversationId = String(body.conversationId || ""); const conversation = participant(conversationId,user.id);
    if (!conversation) return json(res,403,{ error:"无权向这段私聊发送消息" });
    const recipientId = conversation.user_a_id===user.id ? conversation.user_b_id : conversation.user_a_id;
    if (!areFriends(user.id,recipientId) || blockedEitherWay(user.id,recipientId)) return json(res,403,{ error:"成为好友后才能继续发送消息" });
    const content = String(body.content || "").trim(); const imageUrl = body.imageUrl ? String(body.imageUrl) : null; const audioUrl = body.audioUrl ? String(body.audioUrl) : null; const audioDuration = Math.round(Number(body.audioDuration || 0));
    if (imageUrl && audioUrl) return json(res,400,{ error:"图片和语音请分开发送" });
    const upload = imageUrl ? pendingUpload(imageUrl,user.id) : audioUrl ? pendingUpload(audioUrl,user.id) : null;
    if ((!content && !imageUrl && !audioUrl) || content.length>500) return json(res,400,{ error:"请输入文字、选择图片或录制语音" });
    if ((imageUrl || audioUrl) && !upload) return json(res,400,{ error:"附件已失效，请重新选择" });
    if (audioUrl && (audioDuration<1 || audioDuration>MAX_AUDIO_SECONDS)) return json(res,400,{ error:"语音时长需要在 1–60 秒之间" });
    if (!allowAction(messageLimits,user.id,10_000,6)) return json(res,429,{ error:"说慢一点点，休息几秒再发送吧" });
    const expiresAt = messageExpiry(); const message = { id:randomUUID(),conversation_id:conversationId,user_id:user.id,recipient_id:recipientId,username:user.username,content,message_type:audioUrl?"voice":imageUrl?"image":"text",image_url:imageUrl,audio_url:audioUrl,audio_duration:audioUrl?audioDuration:null,created_at:new Date().toISOString(),expires_at:expiresAt };
    db.prepare("INSERT INTO direct_messages (id,conversation_id,sender_id,recipient_id,username,content,message_type,image_url,audio_url,audio_duration,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(message.id,conversationId,user.id,recipientId,user.username,content,message.message_type,imageUrl,audioUrl,message.audio_duration,message.created_at,expiresAt);
    db.prepare("UPDATE direct_conversations SET updated_at=? WHERE id=?").run(message.created_at,conversationId); attachUpload(upload,"direct",message.id,expiresAt);
    broadcastTo(directClients,conversationId,"message",message); broadcastInbox(user.id,["messages"]); broadcastInbox(recipientId,["messages"]);
    return json(res,201,{ message });
  }

  if (url.pathname === "/api/dm/events" && req.method === "GET") {
    const conversationId = String(url.searchParams.get("conversationId") || "");
    if (!participant(conversationId,user.id)) return json(res,403,{ error:"无权连接这段私聊" });
    sseHeaders(res); const client = { res,user };
    if (!directClients.has(conversationId)) directClients.set(conversationId,new Set()); directClients.get(conversationId).add(client);
    const now = new Date().toISOString(); db.prepare("UPDATE direct_messages SET read_at=? WHERE conversation_id=? AND recipient_id=? AND read_at IS NULL").run(now,conversationId,user.id);
    req.on("close",() => { directClients.get(conversationId)?.delete(client); if (!directClients.get(conversationId)?.size) directClients.delete(conversationId); }); return;
  }

  if (url.pathname === "/api/groups" && req.method === "GET") return json(res,200,{ groups:groupList(user.id) });
  if (url.pathname === "/api/groups" && req.method === "POST") {
    const body = await readBody(req); const name = String(body.name || "").trim(); const memberIds = [...new Set(Array.isArray(body.memberIds) ? body.memberIds.map(String) : [])].filter((id) => id!==user.id);
    if (name.length<1 || name.length>30) return json(res,400,{ error:"群名称需要 1–30 个字" });
    if (memberIds.length<1 || memberIds.length>=MAX_GROUP_MEMBERS) return json(res,400,{ error:`请选择 1–${MAX_GROUP_MEMBERS-1} 位好友` });
    if (memberIds.some((id) => !areFriends(user.id,id) || blockedEitherWay(user.id,id))) return json(res,403,{ error:"只能邀请自己的好友" });
    const now = new Date().toISOString(); const group = { id:randomUUID(),name,owner_id:user.id };
    db.exec("BEGIN");
    try {
      db.prepare("INSERT INTO private_groups (id,name,owner_id,created_at,updated_at) VALUES (?,?,?,?,?)").run(group.id,name,user.id,now,now);
      db.prepare("INSERT INTO group_members (group_id,user_id,role,joined_at,last_read_at) VALUES (?,?,'owner',?,?)").run(group.id,user.id,now,now);
      for (const inviteeId of memberIds) db.prepare("INSERT INTO group_invites (id,group_id,inviter_id,invitee_id,status,created_at) VALUES (?,?,?,?,'pending',?)").run(randomUUID(),group.id,user.id,inviteeId,now);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    for (const inviteeId of memberIds) broadcastInbox(inviteeId,["invites"]);
    return json(res,201,{ group:{ ...group,role:"owner",member_count:1,last_message:"等待好友接受邀请",last_at:now,unread:0 } });
  }

  if (url.pathname === "/api/group-invites" && req.method === "GET") return json(res,200,{ invites:inviteList(user.id) });
  if (url.pathname === "/api/group-invites/respond" && req.method === "POST") {
    const body = await readBody(req); const inviteId = String(body.inviteId || ""); const action = String(body.action || "");
    const invite = db.prepare("SELECT * FROM group_invites WHERE id=? AND invitee_id=? AND status='pending'").get(inviteId,user.id);
    if (!invite || !["accept","reject"].includes(action)) return json(res,400,{ error:"这条群邀请已经失效" });
    const now = new Date().toISOString();
    db.exec("BEGIN");
    try {
      db.prepare("UPDATE group_invites SET status=?,responded_at=? WHERE id=?").run(action==="accept"?"accepted":"rejected",now,inviteId);
      if (action==="accept") db.prepare("INSERT OR REPLACE INTO group_members (group_id,user_id,role,joined_at,last_read_at) VALUES (?,?,'member',?,?)").run(invite.group_id,user.id,now,now);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    broadcastInbox(user.id,["groups","invites"]); broadcastInbox(invite.inviter_id,["groups"]); broadcastTo(groupClients,invite.group_id,"members",{ refresh:true });
    return json(res,200,{ ok:true });
  }

  const groupMembersMatch = url.pathname.match(/^\/api\/groups\/([a-f0-9-]+)\/members$/);
  if (groupMembersMatch && req.method === "GET") {
    const groupId = groupMembersMatch[1]; if (!groupMember(groupId,user.id)) return json(res,403,{ error:"无权查看群成员" });
    const online = onlineUserIds();
    const members = db.prepare("SELECT u.id,u.username,u.songyu_id,gm.role,gm.joined_at FROM group_members gm JOIN users u ON u.id=gm.user_id WHERE gm.group_id=? ORDER BY CASE gm.role WHEN 'owner' THEN 0 ELSE 1 END,gm.joined_at").all(groupId).map((item) => ({ ...item,online:online.has(item.id) }));
    return json(res,200,{ members });
  }

  const groupInviteMatch = url.pathname.match(/^\/api\/groups\/([a-f0-9-]+)\/invites$/);
  if (groupInviteMatch && req.method === "POST") {
    const groupId = groupInviteMatch[1]; const membership = groupMember(groupId,user.id);
    if (!membership || membership.owner_id!==user.id) return json(res,403,{ error:"只有房主可以邀请成员" });
    const body = await readBody(req); const inviteeId = String(body.userId || "");
    if (!areFriends(user.id,inviteeId) || blockedEitherWay(user.id,inviteeId)) return json(res,403,{ error:"只能邀请自己的好友" });
    if (groupMember(groupId,inviteeId)) return json(res,409,{ error:"对方已经在群里" });
    if (db.prepare("SELECT id FROM group_invites WHERE group_id=? AND invitee_id=? AND status='pending'").get(groupId,inviteeId)) return json(res,409,{ error:"已经发送过群邀请" });
    const id = randomUUID(); db.prepare("INSERT INTO group_invites (id,group_id,inviter_id,invitee_id,status,created_at) VALUES (?,?,?,?,'pending',?)").run(id,groupId,user.id,inviteeId,new Date().toISOString());
    broadcastInbox(inviteeId,["invites"]); return json(res,201,{ invite:{ id } });
  }

  const groupMemberDelete = url.pathname.match(/^\/api\/groups\/([a-f0-9-]+)\/members\/([a-f0-9-]+)$/);
  if (groupMemberDelete && req.method === "DELETE") {
    const [,groupId,targetId] = groupMemberDelete; const membership = groupMember(groupId,user.id);
    if (!membership) return json(res,403,{ error:"你不在这个群里" });
    if (targetId===membership.owner_id) return json(res,400,{ error:"房主需要先解散群聊" });
    if (targetId!==user.id && membership.owner_id!==user.id) return json(res,403,{ error:"只有房主可以移除成员" });
    db.prepare("DELETE FROM group_members WHERE group_id=? AND user_id=?").run(groupId,targetId); closeGroupClient(groupId,targetId,targetId===user.id?"left":"removed");
    broadcastInbox(targetId,["groups"]); broadcastTo(groupClients,groupId,"members",{ refresh:true }); return json(res,200,{ ok:true });
  }

  const groupBaseMatch = url.pathname.match(/^\/api\/groups\/([a-f0-9-]+)$/);
  if (groupBaseMatch && req.method === "PATCH") {
    const groupId = groupBaseMatch[1]; const membership = groupMember(groupId,user.id);
    if (!membership || membership.owner_id!==user.id) return json(res,403,{ error:"只有房主可以修改群聊" });
    const body = await readBody(req); const name = String(body.name || "").trim(); if (name.length<1 || name.length>30) return json(res,400,{ error:"群名称需要 1–30 个字" });
    db.prepare("UPDATE private_groups SET name=?,updated_at=? WHERE id=?").run(name,new Date().toISOString(),groupId); broadcastTo(groupClients,groupId,"group",{ name });
    for (const member of db.prepare("SELECT user_id FROM group_members WHERE group_id=?").all(groupId)) broadcastInbox(member.user_id,["groups"]);
    return json(res,200,{ ok:true });
  }
  if (groupBaseMatch && req.method === "DELETE") {
    const groupId = groupBaseMatch[1]; const membership = groupMember(groupId,user.id);
    if (!membership || membership.owner_id!==user.id) return json(res,403,{ error:"只有房主可以解散群聊" });
    const memberIds = db.prepare("SELECT user_id FROM group_members WHERE group_id=?").all(groupId).map((item) => item.user_id);
    broadcastTo(groupClients,groupId,"group_closed",{ groupId }); for (const client of groupClients.get(groupId) || []) client.res.end(); groupClients.delete(groupId);
    db.prepare("DELETE FROM private_groups WHERE id=?").run(groupId); for (const id of memberIds) broadcastInbox(id,["groups"]);
    return json(res,200,{ ok:true });
  }

  if (url.pathname === "/api/group/messages" && req.method === "GET") {
    const groupId = String(url.searchParams.get("groupId") || ""); const membership = groupMember(groupId,user.id);
    if (!membership) return json(res,403,{ error:"无权查看这个群聊" });
    const now = new Date().toISOString();
    const messages = db.prepare("SELECT id,group_id,sender_id user_id,username,content,message_type,image_url,audio_url,audio_duration,created_at,expires_at FROM group_messages WHERE group_id=? AND created_at>=? AND expires_at>? ORDER BY created_at ASC LIMIT 100").all(groupId,membership.joined_at,now);
    db.prepare("UPDATE group_members SET last_read_at=? WHERE group_id=? AND user_id=?").run(now,groupId,user.id); broadcastInbox(user.id,["groups"]);
    return json(res,200,{ messages });
  }

  if (url.pathname === "/api/group/messages" && req.method === "POST") {
    const body = await readBody(req); const groupId = String(body.groupId || ""); if (!groupMember(groupId,user.id)) return json(res,403,{ error:"你不在这个群里" });
    const content = String(body.content || "").trim(); const imageUrl = body.imageUrl ? String(body.imageUrl) : null; const audioUrl = body.audioUrl ? String(body.audioUrl) : null; const audioDuration = Math.round(Number(body.audioDuration || 0));
    if (imageUrl && audioUrl) return json(res,400,{ error:"图片和语音请分开发送" });
    const upload = imageUrl ? pendingUpload(imageUrl,user.id) : audioUrl ? pendingUpload(audioUrl,user.id) : null;
    if ((!content && !imageUrl && !audioUrl) || content.length>500) return json(res,400,{ error:"请输入文字、选择图片或录制语音" });
    if ((imageUrl || audioUrl) && !upload) return json(res,400,{ error:"附件已失效，请重新选择" });
    if (audioUrl && (audioDuration<1 || audioDuration>MAX_AUDIO_SECONDS)) return json(res,400,{ error:"语音时长需要在 1–60 秒之间" });
    if (!allowAction(messageLimits,user.id,10_000,6)) return json(res,429,{ error:"说慢一点点，休息几秒再发送吧" });
    const expiresAt = messageExpiry(); const message = { id:randomUUID(),group_id:groupId,user_id:user.id,username:user.username,content,message_type:audioUrl?"voice":imageUrl?"image":"text",image_url:imageUrl,audio_url:audioUrl,audio_duration:audioUrl?audioDuration:null,created_at:new Date().toISOString(),expires_at:expiresAt };
    db.prepare("INSERT INTO group_messages (id,group_id,sender_id,username,content,message_type,image_url,audio_url,audio_duration,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(message.id,groupId,user.id,user.username,content,message.message_type,imageUrl,audioUrl,message.audio_duration,message.created_at,expiresAt);
    db.prepare("UPDATE private_groups SET updated_at=? WHERE id=?").run(message.created_at,groupId); db.prepare("UPDATE group_members SET last_read_at=? WHERE group_id=? AND user_id=?").run(message.created_at,groupId,user.id); attachUpload(upload,"group",message.id,expiresAt);
    broadcastTo(groupClients,groupId,"message",message); for (const member of db.prepare("SELECT user_id FROM group_members WHERE group_id=?").all(groupId)) broadcastInbox(member.user_id,["groups"]);
    return json(res,201,{ message });
  }

  if (url.pathname === "/api/group/events" && req.method === "GET") {
    const groupId = String(url.searchParams.get("groupId") || ""); if (!groupMember(groupId,user.id)) return json(res,403,{ error:"无权连接这个群聊" });
    sseHeaders(res); const client = { res,user }; if (!groupClients.has(groupId)) groupClients.set(groupId,new Set()); groupClients.get(groupId).add(client);
    const now = new Date().toISOString(); db.prepare("UPDATE group_members SET last_read_at=? WHERE group_id=? AND user_id=?").run(now,groupId,user.id);
    req.on("close",() => { groupClients.get(groupId)?.delete(client); if (!groupClients.get(groupId)?.size) groupClients.delete(groupId); }); return;
  }

  if (url.pathname === "/api/inbox/events" && req.method === "GET") {
    sseHeaders(res); const client = { res,user }; if (!inboxClients.has(user.id)) inboxClients.set(user.id,new Set()); inboxClients.get(user.id).add(client);
    req.on("close",() => { inboxClients.get(user.id)?.delete(client); if (!inboxClients.get(user.id)?.size) inboxClients.delete(user.id); }); return;
  }

  // Public room endpoints intentionally no longer exist.
  return json(res,404,{ error:"接口不存在" });
}

cleanupExpired();
const cleanupTimer = setInterval(cleanupExpired,CLEANUP_INTERVAL_MS); cleanupTimer.unref();
const server = createServer((req,res) => handle(req,res).catch((error) => {
  console.error(error); if (!res.headersSent) json(res,500,{ error:"服务器暂时开小差了" }); else res.end();
}));
const heartbeat = setInterval(() => {
  for (const map of [directClients,groupClients,inboxClients,roomClients]) for (const clients of map.values()) for (const client of clients) client.res.write(": heartbeat\n\n");
},20_000); heartbeat.unref();
server.listen(PORT,HOST,() => console.log(`Songyu private API listening on http://${HOST}:${PORT}`));
function shutdown() {
  clearInterval(heartbeat); clearInterval(cleanupTimer);
  server.close(() => { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); db.close(); process.exit(0); });
  setTimeout(() => process.exit(1),5_000).unref();
}
process.on("SIGTERM",shutdown); process.on("SIGINT",shutdown);

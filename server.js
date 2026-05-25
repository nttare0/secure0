import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import http from 'http';
import Database from 'better-sqlite3';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3001;
const DATA_DIR = path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const DIST_DIR = path.join(__dirname, 'dist');
const MAX_FILE_SIZE = 25 * 1024 * 1024;
const MAX_WS_PAYLOAD = 1 * 1024 * 1024;
const ALLOWED_MIME = ['image/', 'video/', 'audio/', 'application/pdf', 'text/plain'];

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// ─── Database ──────────────────────────────────────────────────────────────
const db = new Database(path.join(DATA_DIR, 'vaultchat.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    is_admin INTEGER NOT NULL DEFAULT 0,
    is_disabled INTEGER NOT NULL DEFAULT 0,
    last_seen_at INTEGER,
    avatar_kind TEXT NOT NULL DEFAULT 'initials',
    avatar_value TEXT
  );

  CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
  );

  CREATE TABLE IF NOT EXISTS room_members (
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    PRIMARY KEY (room_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT DEFAULT '',
    attachment_filename TEXT,
    attachment_original_name TEXT,
    attachment_mime_type TEXT,
    attachment_size INTEGER,
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    edited_at INTEGER,
    reply_to_id INTEGER,
    message_type TEXT NOT NULL DEFAULT 'message'
  );
  CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, id);

  CREATE TABLE IF NOT EXISTS dms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT DEFAULT '',
    attachment_filename TEXT,
    attachment_original_name TEXT,
    attachment_mime_type TEXT,
    attachment_size INTEGER,
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    edited_at INTEGER,
    reply_to_id INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_dms_pair ON dms(sender_id, recipient_id, id);
  CREATE INDEX IF NOT EXISTS idx_dms_recipient ON dms(recipient_id, id);

  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess TEXT NOT NULL,
    expire INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_expire ON sessions(expire);

  CREATE TABLE IF NOT EXISTS uploads (
    id TEXT PRIMARY KEY,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    stored_path TEXT NOT NULL,
    uploaded_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
  );
`);

// ─── Prepared statements ──────────────────────────────────────────────────
const stmts = {
  createUser: db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)'),
  findUserByName: db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE'),
  findUserById: db.prepare('SELECT * FROM users WHERE id = ?'),
  getAllUsers: db.prepare('SELECT id, username, is_admin, is_disabled, created_at, last_seen_at, avatar_kind, avatar_value FROM users ORDER BY id'),
  disableUser: db.prepare('UPDATE users SET is_disabled = ? WHERE id = ?'),
  promoteAdmin: db.prepare('UPDATE users SET is_admin = ? WHERE id = ?'),
  touchSeen: db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?'),

  createRoom: db.prepare('INSERT INTO rooms (name, code, owner_id, created_at) VALUES (?, ?, ?, ?)'),
  findRoomByCode: db.prepare('SELECT * FROM rooms WHERE code = ?'),
  findRoomById: db.prepare('SELECT * FROM rooms WHERE id = ?'),
  getRoomsForUser: db.prepare(`SELECT r.* FROM rooms r JOIN room_members rm ON r.id = rm.room_id WHERE rm.user_id = ? ORDER BY r.created_at DESC`),
  addRoomMember: db.prepare('INSERT OR IGNORE INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)'),
  getRoomMembers: db.prepare('SELECT u.id, u.username, u.avatar_kind, u.avatar_value FROM users u JOIN room_members rm ON u.id = rm.user_id WHERE rm.room_id = ?'),
  removeRoomMember: db.prepare('DELETE FROM room_members WHERE room_id = ? AND user_id = ?'),
  deleteRoom: db.prepare('DELETE FROM rooms WHERE id = ?'),

  insertMessage: db.prepare(`INSERT INTO messages (room_id, user_id, content, attachment_filename, attachment_original_name, attachment_mime_type, attachment_size, created_at, reply_to_id, message_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  getMessages: db.prepare('SELECT m.*, u.username FROM messages m JOIN users u ON m.user_id = u.id WHERE m.room_id = ? ORDER BY m.id ASC LIMIT ? OFFSET ?'),
  editMessage: db.prepare('UPDATE messages SET content = ?, edited_at = ? WHERE id = ? AND user_id = ?'),
  deleteMessage: db.prepare('DELETE FROM messages WHERE id = ? AND user_id = ?'),

  insertDM: db.prepare(`INSERT INTO dms (sender_id, recipient_id, content, attachment_filename, attachment_original_name, attachment_mime_type, attachment_size, created_at, reply_to_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  getDMs: db.prepare(`SELECT d.*, s.username as sender_name, r.username as recipient_name FROM dms d JOIN users s ON d.sender_id = s.id JOIN users r ON d.recipient_id = r.id WHERE (d.sender_id = ? AND d.recipient_id = ?) OR (d.sender_id = ? AND d.recipient_id = ?) ORDER BY d.id ASC LIMIT ? OFFSET ?`),
  getDMContacts: db.prepare(`SELECT DISTINCT u.id, u.username, u.avatar_kind, u.avatar_value FROM users u WHERE u.id IN (SELECT sender_id FROM dms WHERE recipient_id = ? UNION SELECT recipient_id FROM dms WHERE sender_id = ?) ORDER BY u.username`),

  insertFile: db.prepare('INSERT INTO uploads (id, original_name, mime_type, size, stored_path, uploaded_at) VALUES (?, ?, ?, ?, ?, ?)'),
  getFile: db.prepare('SELECT * FROM uploads WHERE id = ?'),

  setSession: db.prepare('INSERT INTO sessions (sid, sess, expire) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expire = excluded.expire'),
  getSession: db.prepare('SELECT sess, expire FROM sessions WHERE sid = ?'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE sid = ?'),
  cleanSessions: db.prepare('DELETE FROM sessions WHERE expire < ?'),
};

// Clean expired sessions every hour
setInterval(() => { try { stmts.cleanSessions.run(Date.now()); } catch {} }, 3600000).unref();

// ─── Seed admin ───────────────────────────────────────────────────────────
function seedAdmin() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1').get();
  if (count.n > 0) return;
  const username = (process.env.ADMIN_USERNAME || 'admin').trim();
  let password = process.env.ADMIN_PASSWORD;
  if (!password || password.length < 8) {
    password = randomUUID().slice(0, 16);
    console.log(`\n  ADMIN ACCOUNT CREATED\n  Username: ${username}\n  Password: ${password}\n`);
  }
  const hash = bcrypt.hashSync(password, 12);
  stmts.createUser.run(username, hash, Date.now());
  db.prepare('UPDATE users SET is_admin = 1 WHERE username = ?').run(username);
}
seedAdmin();

// ─── Login lockout ────────────────────────────────────────────────────────
const MAX_ATTEMPTS = 5, LOCKOUT_MS = 180000;
const attemptsByUser = new Map();

function getLockout(username) {
  const rec = attemptsByUser.get(username.toLowerCase());
  if (!rec) return { locked: false, remaining: MAX_ATTEMPTS };
  if (rec.lockedUntil > Date.now()) return { locked: true, lockedUntil: rec.lockedUntil, remaining: 0 };
  return { locked: false, remaining: Math.max(0, MAX_ATTEMPTS - rec.count) };
}

function registerFailedAttempt(username) {
  const k = username.toLowerCase(), now = Date.now();
  const rec = attemptsByUser.get(k);
  if (!rec || rec.lockedUntil < now - LOCKOUT_MS) {
    attemptsByUser.set(k, { count: 1, lockedUntil: 0 });
    return { locked: false, attemptsLeft: MAX_ATTEMPTS - 1 };
  }
  rec.count++;
  if (rec.count >= MAX_ATTEMPTS) {
    rec.lockedUntil = now + LOCKOUT_MS;
    return { locked: true, lockedUntil: rec.lockedUntil, attemptsLeft: 0 };
  }
  return { locked: false, attemptsLeft: MAX_ATTEMPTS - rec.count };
}

function clearAttempts(username) { attemptsByUser.delete(username.toLowerCase()); }

// ─── Rate limiter (in-memory) ─────────────────────────────────────────────
const rateWindows = new Map();
function rateLimit(key, windowMs, limit) {
  const now = Date.now();
  let rec = rateWindows.get(key);
  if (!rec || now - rec.start > windowMs) {
    rec = { start: now, count: 1 };
    rateWindows.set(key, rec);
    return { allowed: true, remaining: limit - 1 };
  }
  rec.count++;
  if (rec.count > limit) return { allowed: false, remaining: 0 };
  return { allowed: true, remaining: limit - rec.count };
}

// ─── Validation schemas ───────────────────────────────────────────────────
const usernameSchema = z.string().trim().min(3).max(24).regex(/^[A-Za-z0-9_.-]+$/);
const passwordSchema = z.string().min(6).max(200);
const loginSchema = z.object({ username: usernameSchema, password: passwordSchema });
const registerSchema = z.object({ username: usernameSchema, password: passwordSchema });
const roomNameSchema = z.object({ name: z.string().trim().min(1).max(60) });
const inviteCodeSchema = z.object({ code: z.string().trim().min(4).max(16).regex(/^[A-Za-z0-9_-]+$/) });
const messageSchema = z.object({ content: z.string().max(4000).optional().default(''), reply_to_id: z.number().int().positive().optional() });
const dmSchema = z.object({ recipient_id: z.number().int().positive(), content: z.string().max(4000).optional().default(''), reply_to_id: z.number().int().positive().optional() });
const editMessageSchema = z.object({ content: z.string().trim().min(1).max(4000) });

// ─── Session helpers ──────────────────────────────────────────────────────
const SESSION_COOKIE = 'vc.sid';
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const SESSION_SECRET = process.env.SESSION_SECRET || 'vaultchat-dev-secret-change-in-prod';

function createSession(userId) {
  const sid = randomUUID();
  const sess = JSON.stringify({ userId, createdAt: Date.now() });
  stmts.setSession.run(sid, sess, Date.now() + SESSION_TTL);
  return sid;
}

function getSessionUser(sid) {
  if (!sid) return null;
  const row = stmts.getSession.get(sid);
  if (!row || row.expire < Date.now()) { if (row) stmts.deleteSession.run(sid); return null; }
  try { const s = JSON.parse(row.sess); return s.userId || null; } catch { return null; }
}

function parseCookies(req) {
  const cookies = {};
  const header = req.headers.cookie;
  if (!header) return cookies;
  header.split(';').forEach(c => { const [k, ...v] = c.trim().split('='); cookies[k] = v.join('='); });
  return cookies;
}

function authMiddleware(req) {
  const cookies = parseCookies(req);
  const sid = cookies[SESSION_COOKIE];
  const userId = getSessionUser(sid);
  if (userId) {
    const now = Date.now();
    try { stmts.touchSeen.run(now, userId); } catch {}
  }
  return userId;
}

// ─── Express app ──────────────────────────────────────────────────────────
const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));

// CORS for dev proxy
app.use((_req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  if (_req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// File upload
const storage = multer.diskStorage({
  destination: UPLOADS_DIR,
  filename: () => randomUUID(),
});
const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME.some(p => file.mimetype.startsWith(p))) cb(null, true);
    else cb(new Error('File type not allowed'));
  },
});

// ─── API Routes ───────────────────────────────────────────────────────────

// Health
app.get('/api/healthz', (_req, res) => res.json({ status: 'ok' }));

// Auth: Register
app.post('/api/auth/register', (req, res) => {
  const rl = rateLimit(`reg:${req.ip}`, 3600000, 5);
  if (!rl.allowed) return res.status(429).json({ error: 'Too many accounts created. Try again later.' });

  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map(i => i.message).join('; ') });

  const { username, password } = parsed.data;
  const existing = stmts.findUserByName.get(username);
  if (existing) return res.status(409).json({ error: 'Username already taken' });

  const hash = bcrypt.hashSync(password, 12);
  const result = stmts.createUser.run(username, hash, Date.now());
  const sid = createSession(Number(result.lastInsertRowid));
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL / 1000}`);
  res.json({ id: Number(result.lastInsertRowid), username });
});

// Auth: Login
app.post('/api/auth/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map(i => i.message).join('; ') });

  const { username, password } = parsed.data;
  const lockout = getLockout(username);
  if (lockout.locked) return res.status(429).json({ error: 'Too many failed attempts. Try again later.', lockedUntil: lockout.lockedUntil });

  const rl = rateLimit(`login:${req.ip}`, 900000, 10);
  if (!rl.allowed) return res.status(429).json({ error: 'Too many login attempts.' });

  const user = stmts.findUserByName.get(username);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    const result = registerFailedAttempt(username);
    if (result.locked) return res.status(429).json({ error: 'Account locked. Try again later.', lockedUntil: result.lockedUntil });
    return res.status(401).json({ error: 'Invalid credentials', attemptsLeft: result.attemptsLeft });
  }

  if (user.is_disabled) return res.status(403).json({ error: 'Account disabled' });

  clearAttempts(username);
  const sid = createSession(user.id);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL / 1000}`);
  res.json({ id: user.id, username: user.username, is_admin: user.is_admin });
});

// Auth: Logout
app.post('/api/auth/logout', (req, res) => {
  const cookies = parseCookies(req);
  const sid = cookies[SESSION_COOKIE];
  if (sid) stmts.deleteSession.run(sid);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; Max-Age=0`);
  res.json({ ok: true });
});

// Auth: Me
app.get('/api/auth/me', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const user = stmts.findUserById.get(userId);
  if (!user || user.is_disabled) return res.status(401).json({ error: 'Not authenticated' });
  res.json({ id: user.id, username: user.username, is_admin: user.is_admin, avatar_kind: user.avatar_kind, avatar_value: user.avatar_value });
});

// Rooms: List
app.get('/api/rooms', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const rooms = stmts.getRoomsForUser.all(userId);
  res.json(rooms);
});

// Rooms: Create
app.post('/api/rooms', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });

  const rl = rateLimit(`room:${userId}`, 60000, 10);
  if (!rl.allowed) return res.status(429).json({ error: 'Too many room actions.' });

  const parsed = roomNameSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map(i => i.message).join('; ') });

  const code = randomUUID().slice(0, 8).toUpperCase();
  const result = stmts.createRoom.run(parsed.data.name, code, userId, Date.now());
  const roomId = Number(result.lastInsertRowid);
  stmts.addRoomMember.run(roomId, userId, Date.now());
  res.json({ id: roomId, name: parsed.data.name, code, owner_id: userId });
});

// Rooms: Join
app.post('/api/rooms/join', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });

  const parsed = inviteCodeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map(i => i.message).join('; ') });

  const room = stmts.findRoomByCode.get(parsed.data.code);
  if (!room) return res.status(404).json({ error: 'Room not found' });

  stmts.addRoomMember.run(room.id, userId, Date.now());
  res.json(room);
});

// Rooms: Members
app.get('/api/rooms/:id/members', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const members = stmts.getRoomMembers.all(Number(req.params.id));
  res.json(members);
});

// Rooms: Leave
app.post('/api/rooms/:id/leave', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  stmts.removeRoomMember.run(Number(req.params.id), userId);
  res.json({ ok: true });
});

// Messages: List
app.get('/api/rooms/:id/messages', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Number(req.query.offset) || 0;
  const messages = stmts.getMessages.all(Number(req.params.id), limit, offset);
  res.json(messages);
});

// Messages: Send
app.post('/api/rooms/:id/messages', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });

  const rl = rateLimit(`msg:${userId}`, 60000, 60);
  if (!rl.allowed) return res.status(429).json({ error: 'Sending too fast.' });

  const parsed = messageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map(i => i.message).join('; ') });

  const roomId = Number(req.params.id);
  const result = stmts.insertMessage.run(roomId, userId, parsed.data.content || '', null, null, null, null, Date.now(), parsed.data.reply_to_id || null, 'message');
  const msg = { id: Number(result.lastInsertRowid), room_id: roomId, user_id: userId, content: parsed.data.content, created_at: Date.now(), message_type: 'message' };

  // Broadcast via WS
  broadcastToRoom(roomId, { type: 'message', ...msg, username: (stmts.findUserById.get(userId)).username });

  res.json(msg);
});

// Messages: Edit
app.patch('/api/messages/:id', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const parsed = editMessageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map(i => i.message).join('; ') });
  stmts.editMessage.run(parsed.data.content, Date.now(), Number(req.params.id), userId);
  res.json({ ok: true });
});

// Messages: Delete
app.delete('/api/messages/:id', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  stmts.deleteMessage.run(Number(req.params.id), userId);
  res.json({ ok: true });
});

// File upload
app.post('/api/uploads', upload.single('file'), (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  if (!req.file) return res.status(400).json({ error: 'No file provided' });

  const id = randomUUID();
  stmts.insertFile.run(id, req.file.originalname.slice(0, 255), req.file.mimetype, req.file.size, req.file.filename, Date.now());

  const roomId = Number(req.body.room_id) || 0;
  if (roomId) {
    const result = stmts.insertMessage.run(roomId, userId, '', id, req.file.originalname, req.file.mimetype, req.file.size, Date.now(), null, 'file');
    broadcastToRoom(roomId, { type: 'message', id: Number(result.lastInsertRowid), room_id: roomId, user_id: userId, content: '', attachment_filename: id, attachment_original_name: req.file.originalname, attachment_mime_type: req.file.mimetype, attachment_size: req.file.size, created_at: Date.now(), message_type: 'file', username: (stmts.findUserById.get(userId)).username });
  }

  res.json({ id, size: req.file.size, name: req.file.originalname });
});

// File download
app.get('/api/uploads/:id', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const row = stmts.getFile.get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  const filePath = path.join(UPLOADS_DIR, row.stored_path);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File missing' });
  res.setHeader('Content-Type', row.mime_type);
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(row.original_name)}"`);
  res.sendFile(filePath);
});

// DMs: List contacts
app.get('/api/dms/contacts', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  res.json(stmts.getDMContacts.all(userId, userId));
});

// DMs: Get conversation
app.get('/api/dms/:userId', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const otherId = Number(req.params.userId);
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Number(req.query.offset) || 0;
  res.json(stmts.getDMs.all(userId, otherId, otherId, userId, limit, offset));
});

// DMs: Send
app.post('/api/dms/:userId', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });

  const rl = rateLimit(`dm:${userId}`, 60000, 60);
  if (!rl.allowed) return res.status(429).json({ error: 'Sending too fast.' });

  const parsed = dmSchema.safeParse({ ...req.body, recipient_id: Number(req.params.userId) });
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map(i => i.message).join('; ') });

  const result = stmts.insertDM.run(userId, parsed.data.recipient_id, parsed.data.content || '', null, null, null, null, Date.now(), parsed.data.reply_to_id || null);
  res.json({ id: Number(result.lastInsertRowid), sender_id: userId, recipient_id: parsed.data.recipient_id, content: parsed.data.content, created_at: Date.now() });
});

// Admin: List users
app.get('/api/admin/users', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const user = stmts.findUserById.get(userId);
  if (!user || !user.is_admin) return res.status(403).json({ error: 'Admin access required' });
  res.json(stmts.getAllUsers.all());
});

// Admin: Disable/enable user
app.patch('/api/admin/users/:id', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const admin = stmts.findUserById.get(userId);
  if (!admin || !admin.is_admin) return res.status(403).json({ error: 'Admin access required' });
  const targetId = Number(req.params.id);
  const { is_disabled, is_admin: promoteAdmin } = req.body;
  if (typeof is_disabled === 'number') stmts.disableUser.run(is_disabled, targetId);
  if (typeof promoteAdmin === 'number') stmts.promoteAdmin.run(promoteAdmin, targetId);
  res.json({ ok: true });
});

// Admin: Delete room
app.delete('/api/admin/rooms/:id', (req, res) => {
  const userId = authMiddleware(req);
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const admin = stmts.findUserById.get(userId);
  if (!admin || !admin.is_admin) return res.status(403).json({ error: 'Admin access required' });
  stmts.deleteRoom.run(Number(req.params.id));
  res.json({ ok: true });
});

// Serve built frontend
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR, { maxAge: '1d', index: false }));
  // SPA fallback for all non-API routes
  app.use((req, res, next) => {
    if (!req.path.startsWith('/api/') && !req.path.startsWith('/ws')) {
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    } else {
      next();
    }
  });
}

// Error handler
app.use((err, _req, res, _next) => {
  console.error('Unhandled error:', err.message);
  if (res.headersSent) return;
  if (err.type === 'entity.too.large' || err.status === 413) return res.status(413).json({ error: 'Payload too large' });
  res.status(500).json({ error: 'Internal server error' });
});

// ─── WebSocket ────────────────────────────────────────────────────────────
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_WS_PAYLOAD });

const wsRooms = new Map(); // roomId -> Set<{ ws, userId, username }>
const wsUsers = new Map(); // ws -> { userId, username, rooms: Set<roomId> }

function broadcastToRoom(roomId, payload) {
  const members = wsRooms.get(roomId);
  if (!members) return;
  const data = JSON.stringify(payload);
  for (const m of members) {
    if (m.ws.readyState === WebSocket.OPEN) m.ws.send(data);
  }
}

wss.on('connection', (ws) => {
  const clientInfo = { userId: null, username: null, rooms: new Set() };
  wsUsers.set(ws, clientInfo);

  ws.on('message', (rawData) => {
    let msg;
    try { msg = JSON.parse(rawData.toString()); } catch { ws.close(1003, 'Bad JSON'); return; }

    if (msg.type === 'auth') {
      const cookies = {};
      (msg.cookie || '').split(';').forEach(c => { const [k, ...v] = c.trim().split('='); if (k) cookies[k] = v.join('='); });
      const sid = cookies[SESSION_COOKIE];
      const userId = getSessionUser(sid);
      if (!userId) { ws.send(JSON.stringify({ type: 'error', error: 'Not authenticated' })); return; }
      const user = stmts.findUserById.get(userId);
      if (!user) { ws.send(JSON.stringify({ type: 'error', error: 'User not found' })); return; }
      clientInfo.userId = userId;
      clientInfo.username = user.username;
      ws.send(JSON.stringify({ type: 'auth_ok', userId, username: user.username, is_admin: user.is_admin }));
      return;
    }

    if (!clientInfo.userId) { ws.close(1008, 'Not authenticated'); return; }

    if (msg.type === 'join_room') {
      const roomId = Number(msg.room_id);
      if (!roomId) return;
      if (!wsRooms.has(roomId)) wsRooms.set(roomId, new Set());
      const memberSet = wsRooms.get(roomId);
      // Remove old entry if exists
      for (const m of memberSet) { if (m.ws === ws) { memberSet.delete(m); break; } }
      memberSet.add({ ws, userId: clientInfo.userId, username: clientInfo.username });
      clientInfo.rooms.add(roomId);
      broadcastToRoom(roomId, { type: 'presence', room_id: roomId, users: [...memberSet].map(m => ({ id: m.userId, username: m.username })) });
      return;
    }

    if (msg.type === 'leave_room') {
      const roomId = Number(msg.room_id);
      if (!roomId) return;
      const memberSet = wsRooms.get(roomId);
      if (memberSet) {
        for (const m of memberSet) { if (m.ws === ws) { memberSet.delete(m); break; } }
        if (memberSet.size === 0) wsRooms.delete(roomId);
        else broadcastToRoom(roomId, { type: 'presence', room_id: roomId, users: [...memberSet].map(m => ({ id: m.userId, username: m.username })) });
      }
      clientInfo.rooms.delete(roomId);
      return;
    }

    if (msg.type === 'typing') {
      const roomId = Number(msg.room_id);
      if (!roomId) return;
      broadcastToRoom(roomId, { type: 'typing', room_id: roomId, user_id: clientInfo.userId, username: clientInfo.username });
      return;
    }

    if (msg.type === 'chat_message') {
      const roomId = Number(msg.room_id);
      if (!roomId) return;
      const content = String(msg.content || '').slice(0, 4000);
      const result = stmts.insertMessage.run(roomId, clientInfo.userId, content, null, null, null, null, Date.now(), msg.reply_to_id || null, 'message');
      broadcastToRoom(roomId, { type: 'message', id: Number(result.lastInsertRowid), room_id: roomId, user_id: clientInfo.userId, username: clientInfo.username, content, created_at: Date.now(), message_type: 'message' });
      return;
    }

    if (msg.type === 'dm_message') {
      const recipientId = Number(msg.recipient_id);
      if (!recipientId) return;
      const content = String(msg.content || '').slice(0, 4000);
      const result = stmts.insertDM.run(clientInfo.userId, recipientId, content, null, null, null, null, Date.now(), msg.reply_to_id || null);
      // Send to recipient if online
      for (const [otherWs, info] of wsUsers) {
        if (info.userId === recipientId && otherWs.readyState === WebSocket.OPEN) {
          otherWs.send(JSON.stringify({ type: 'dm', id: Number(result.lastInsertRowid), sender_id: clientInfo.userId, sender_name: clientInfo.username, recipient_id: recipientId, content, created_at: Date.now() }));
        }
      }
      ws.send(JSON.stringify({ type: 'dm_sent', id: Number(result.lastInsertRowid), sender_id: clientInfo.userId, recipient_id: recipientId, content, created_at: Date.now() }));
      return;
    }
  });

  ws.on('close', () => {
    const info = wsUsers.get(ws);
    if (info) {
      for (const roomId of info.rooms) {
        const memberSet = wsRooms.get(roomId);
        if (memberSet) {
          for (const m of memberSet) { if (m.ws === ws) { memberSet.delete(m); break; } }
          if (memberSet.size === 0) wsRooms.delete(roomId);
          else broadcastToRoom(roomId, { type: 'presence', room_id: roomId, users: [...memberSet].map(m => ({ id: m.userId, username: m.username })) });
        }
      }
    }
    wsUsers.delete(ws);
  });

  ws.on('error', (err) => console.error('WS error:', err.message));
});

server.listen(PORT, () => console.log(`VaultChat server on :${PORT}`));

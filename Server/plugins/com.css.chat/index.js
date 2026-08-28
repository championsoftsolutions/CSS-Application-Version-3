/**
 * plugins/com.css.chat/index.js
 * CSS V3 Chat Plugin — WhatsApp-style real-time chat
 *
 * Provides:
 *   - REST actions via CHAT.* execute commands
 *   - WebSocket hub at ws://host/ws/chat?app=APP&token=JWT
 *
 * Actions:
 *   CHAT.INIT_DB   — create chat tables in app schema
 *   CHAT.ROOMS     — get rooms for a user
 *   CHAT.DIRECT    — get/create direct room between two users
 *   CHAT.MESSAGES  — get messages in a room
 *   CHAT.SEND      — send a message
 *   CHAT.READ      — mark room as read
 *   CHAT.USERS     — list users for starting chat
 *   CHAT.ONLINE    — get online users
 */

const { WebSocketServer } = require('ws');
const path = require('path');

// Lazy-load jwt — works both in dev and bundled/pkg mode
function getJwt() {
  try { return require('jsonwebtoken'); } catch {}
  // In pkg EXE, try resolving from the bundle's node_modules
  const candidates = [
    path.join(__dirname, '../../node_modules/jsonwebtoken'),
    path.join(path.dirname(process.execPath || ''), 'node_modules/jsonwebtoken'),
  ];
  for (const p of candidates) {
    try { return require(p); } catch {}
  }
  return null;
}

// Lazy-load appQuery from the main server routes
// This avoids circular deps and works regardless of injection
function getAppQuery() {
  try {
    return require(path.join(__dirname, '../../src/routes/appUsers')).appQuery;
  } catch {
    return null;
  }
}

// ── WebSocket hub ─────────────────────────────────────────────────────────────
// Map: appName → Map<username, Set<ws>>
const clients = new Map();

function getAppClients(app) {
  if (!clients.has(app)) clients.set(app, new Map());
  const m = clients.get(app);
  return m;
}

function broadcastToRoom(app, roomId, payload, excludeUser) {
  const ac = getAppClients(app);
  for (const [uname, sockets] of ac) {
    if (uname === excludeUser) continue;
    for (const ws of sockets) {
      if (ws.readyState === 1) ws.send(JSON.stringify(payload));
    }
  }
}

function sendToUser(app, username, payload) {
  const sockets = getAppClients(app).get(username) || new Set();
  for (const ws of sockets) {
    if (ws.readyState === 1) ws.send(JSON.stringify(payload));
  }
}

// ── SQL helpers ───────────────────────────────────────────────────────────────
const CHAT_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS chat_room (
    room_id      SERIAL PRIMARY KEY,
    room_name    VARCHAR(200),
    room_type    VARCHAR(20)  DEFAULT 'direct',
    created_by   VARCHAR(100),
    created_date TIMESTAMPTZ  DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS chat_member (
    member_id  SERIAL PRIMARY KEY,
    room_id    INT REFERENCES chat_room(room_id) ON DELETE CASCADE,
    username   VARCHAR(100),
    joined_at  TIMESTAMPTZ DEFAULT NOW(),
    last_seen  TIMESTAMPTZ,
    UNIQUE(room_id, username)
  )`,
  `CREATE TABLE IF NOT EXISTS chat_message (
    message_id   SERIAL  PRIMARY KEY,
    room_id      INT     REFERENCES chat_room(room_id) ON DELETE CASCADE,
    sender       VARCHAR(100),
    message      TEXT,
    msg_type     VARCHAR(20)  DEFAULT 'text',
    file_url     VARCHAR(500),
    status       VARCHAR(20)  DEFAULT 'sent',
    created_date TIMESTAMPTZ  DEFAULT NOW(),
    edited_at    TIMESTAMPTZ,
    deleted_at   TIMESTAMPTZ
  )`,
  `CREATE TABLE IF NOT EXISTS chat_read (
    room_id    INT,
    username   VARCHAR(100),
    last_read  TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (room_id, username)
  )`,
];

class ChatPlugin {
  constructor(injection) {
    this.injection = injection || {};
    this._wss = null;
  }

  id          = 'com.css.chat';
  name        = 'chat';
  title       = 'CSS Chat';
  description = 'WhatsApp-style real-time chat for CSS Platform V3 users';
  type        = 'in-build';
  version     = '1.0.0';
  isRegRequired = false;

  install()   {}
  uninstall() {}
  start()     {}
  stop()      { if (this._wss) this._wss.close(); }

  // ── Attach WebSocket server to the HTTP server ─────────────────────────────
  attachWSS(httpServer) {
    if (this._wss) {
      console.log('[chat] WSS already attached');
      return;
    }
    this._wss = new WebSocketServer({ server: httpServer, path: '/ws/chat' });
    console.log('[chat] WSS attached to httpServer, listening on /ws/chat');
    this._wss.on('connection', (ws, req) => {
      const url   = new URL(req.url, 'ws://localhost');
      const app   = url.searchParams.get('app');
      const token = url.searchParams.get('token');
      console.log(`[chat] WS connection attempt: app=${app} hasToken=${!!token}`);
      if (!app || !token) return ws.close(1008, 'Missing app/token');

      let username;
      try {
        const jwtLib = getJwt();
        if (!jwtLib) return ws.close(1008, 'JWT library unavailable');
        const payload = jwtLib.verify(token, process.env.JWT_SECRET || 'secret');
        username = payload.username || payload.user;
      } catch { return ws.close(1008, 'Invalid token'); }

      // Register client
      const ac = getAppClients(app);
      if (!ac.has(username)) ac.set(username, new Set());
      ac.get(username).add(ws);
      console.log(`[chat-ws] registered ${username}@${app} users:[${[...ac.keys()]}] mapSize:${clients.size}`)

      // Broadcast online status to all in this app
      broadcastToRoom(app, null,
        { type: 'presence', username, status: 'online' }, username);

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data);
          if (msg.type === 'typing') {
            broadcastToRoom(app, msg.roomId,
              { type: 'typing', roomId: msg.roomId, username, typing: msg.typing },
              username);
          } else if (msg.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong' }));
          }
        } catch {}
      });

      ws.on('close', () => {
        ac.get(username)?.delete(ws);
        if (!ac.get(username)?.size) ac.delete(username);
        broadcastToRoom(app, null,
          { type: 'presence', username, status: 'offline' }, username);
      });

      ws.send(JSON.stringify({ type: 'connected', username }));
      // Also send current user's own online status back so they know connection is live
      ws.send(JSON.stringify({ type: 'presence', username, status: 'online' }));
    });

    console.log('[chat] WebSocket hub ready at /ws/chat');
  }

  // ── Execute actions ────────────────────────────────────────────────────────
  async execute(action, param = {}, ctx = {}) {
    const a   = String(action || '').toUpperCase();
    const app = ctx.app || param.app;

    if (!app) return { status: false, message: 'No application context' };

    // Build query function using appQuery (direct DB access, no injection needed)
    const appQuery = getAppQuery();
    const query = async (sql, values = []) => {
      if (appQuery) return appQuery(app, sql, values);
      // fallback: ctx.pool
      const pool = ctx.pool || (ctx.getPool ? ctx.getPool(app) : null);
      if (!pool) throw new Error('No database pool available');
      return pool.query(sql, values);
    };

    try {
      // ── INIT_DB: create chat tables ────────────────────────────────────────
      if (a === 'CHAT.INIT_DB') {
        for (const sql of CHAT_TABLES_SQL) await query(sql).catch(() => {});
        return { status: true, message: 'Chat tables ready' };
      }

      // ── ROOMS: get rooms for a user ────────────────────────────────────────
      if (a === 'CHAT.ROOMS') {
        const { username } = param;
        const { rows } = await query(`
          SELECT r.room_id, r.room_name, r.room_type, r.created_by,
            (SELECT message FROM chat_message WHERE room_id=r.room_id
             AND deleted_at IS NULL ORDER BY created_date DESC LIMIT 1) AS last_message,
            (SELECT created_date FROM chat_message WHERE room_id=r.room_id
             AND deleted_at IS NULL ORDER BY created_date DESC LIMIT 1) AS last_date,
            (SELECT sender FROM chat_message WHERE room_id=r.room_id
             AND deleted_at IS NULL ORDER BY created_date DESC LIMIT 1) AS last_sender,
            (SELECT COUNT(*)::int FROM chat_message m
             WHERE m.room_id=r.room_id AND m.sender!=$1 AND m.deleted_at IS NULL
             AND m.created_date > COALESCE(
               (SELECT last_read FROM chat_read WHERE room_id=r.room_id AND username=$1),
               '1970-01-01')) AS unread,
            (SELECT STRING_AGG(username,',') FROM chat_member
             WHERE room_id=r.room_id AND username!=$1) AS peers
          FROM chat_room r
          JOIN chat_member m ON m.room_id=r.room_id AND m.username=$1
          ORDER BY last_date DESC NULLS LAST`, [username]);
        return { status: true, data: rows };
      }

      // ── DIRECT: get or create direct room ─────────────────────────────────
      if (a === 'CHAT.DIRECT') {
        const { username, peer } = param;
        const exist = await query(`
          SELECT r.room_id FROM chat_room r
          JOIN chat_member m1 ON m1.room_id=r.room_id AND m1.username=$1
          JOIN chat_member m2 ON m2.room_id=r.room_id AND m2.username=$2
          WHERE r.room_type='direct' LIMIT 1`, [username, peer]);
        if (exist.rows.length) return { status: true, data: exist.rows[0] };
        const r = await query(
          `INSERT INTO chat_room(room_name,room_type,created_by) VALUES($1,'direct',$2) RETURNING room_id`,
          [`${username}↔${peer}`, username]);
        const roomId = r.rows[0].room_id;
        await query(`INSERT INTO chat_member(room_id,username) VALUES($1,$2),($1,$3)`,
          [roomId, username, peer]);
        return { status: true, data: { room_id: roomId } };
      }

      // ── MESSAGES: get messages in a room ───────────────────────────────────
      if (a === 'CHAT.MESSAGES') {
        const { roomId, before, limit = 40 } = param;
        const args = before ? [roomId, limit, before] : [roomId, limit];
        const { rows } = await query(`
          SELECT message_id, room_id, sender, message, msg_type,
                 file_url, status, created_date, edited_at
          FROM chat_message
          WHERE room_id=$1 AND deleted_at IS NULL
            ${before ? 'AND created_date < $3' : ''}
          ORDER BY created_date DESC LIMIT $2`, args);
        return { status: true, data: rows.reverse() };
      }

      // ── SEND: send a message ────────────────────────────────────────────────
      if (a === 'CHAT.SEND') {
        const { roomId, sender, message, msg_type = 'text', file_url } = param;
        const { rows } = await query(
          `INSERT INTO chat_message(room_id,sender,message,msg_type,file_url)
           VALUES($1,$2,$3,$4,$5) RETURNING *`,
          [roomId, sender, message, msg_type, file_url || null]);
        const msg = rows[0];

        // Get room members
        const { rows: members } = await query(
          `SELECT username FROM chat_member WHERE room_id=$1`, [roomId]);

        // Notify room members via WebSocket
        const allClients = [...(getAppClients(app)?.keys() || [])];
        const allApps    = [...clients.keys()];
        const appMap     = clients.get(app);
        console.log(`[chat] SEND app=${app} sender=${sender} wsClients=${JSON.stringify(allClients)} allApps=${JSON.stringify(allApps)} appMapSize=${appMap?.size}`);
        for (const m of members) {
          if (m.username !== sender) {
            console.log(`[chat] sending to ${m.username}`);
            sendToUser(app, m.username, { type: 'message', ...msg });
          }
        }

        return { status: true, data: msg };
      }

      // ── CLEAR: soft-delete all messages in a room for a user ────────────────
      if (a === 'CHAT.CLEAR') {
        const { roomId, username } = param;
        // Set deleted_at for all messages in room — soft delete, DB row preserved
        await query(
          `UPDATE chat_message SET deleted_at = NOW()
           WHERE room_id = $1 AND deleted_at IS NULL`,
          [roomId]);
        // Reset last_read so unread count resets
        await query(
          `INSERT INTO chat_read(room_id, username, last_read) VALUES($1, $2, NOW())
           ON CONFLICT(room_id, username) DO UPDATE SET last_read = NOW()`,
          [roomId, username]);
        return { status: true, message: 'Chat cleared' };
      }

      // ── READ: mark room as read ─────────────────────────────────────────────
      if (a === 'CHAT.READ') {
        const { roomId, username } = param;
        await query(
          `INSERT INTO chat_read(room_id,username,last_read) VALUES($1,$2,NOW())
           ON CONFLICT(room_id,username) DO UPDATE SET last_read=NOW()`,
          [roomId, username]);
        // Notify ALL members (including message senders) so they can update ticks
        const { rows: members } = await query(
          `SELECT username FROM chat_member WHERE room_id=$1`, [roomId]);
        for (const m of members) {
          if (m.username !== username) {
            sendToUser(app, m.username, { type: 'read', roomId: Number(roomId), reader: username });
          }
        }
        return { status: true };
      }

      // ── USERS: list chat-enabled users ──────────────────────────────────────
      if (a === 'CHAT.USERS') {
        const { exclude } = param;
        // Ensure chat column exists before querying
        await query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS chat VARCHAR(1) DEFAULT 'F'`).catch(() => {});
        const { rows } = await query(
          `SELECT username FROM cssusers WHERE isactive='T' AND COALESCE(chat,'F')='T'
           ${exclude ? 'AND username!=$1' : ''} ORDER BY username`,
          exclude ? [exclude] : []);
        return { status: true, data: rows };
      }

      // ── ONLINE: get currently connected users ───────────────────────────────
      if (a === 'CHAT.ONLINE') {
        const online = [...(getAppClients(app)?.keys() || [])];
        return { status: true, data: online };
      }

      return { status: false, message: `Unknown action: ${action}` };
    } catch (err) {
      return { status: false, message: err.message };
    }
  }
}

module.exports = new ChatPlugin();
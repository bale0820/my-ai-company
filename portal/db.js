// 고객 포털 데이터베이스 (SQLite 한 파일 — 저전력 홈서버에서도 가볍게 돈다)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, company TEXT DEFAULT '',
  pw_hash TEXT NOT NULL, created_at INTEGER NOT NULL, disabled INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY, note TEXT DEFAULT '', created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  used_by TEXT, used_at INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id),
  title TEXT NOT NULL, body TEXT NOT NULL, budget TEXT DEFAULT '', deadline TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'received', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  author TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'msg', body TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  owner TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'attachment', name TEXT NOT NULL, mime TEXT NOT NULL,
  size INTEGER NOT NULL, stored TEXT NOT NULL, sha256 TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES files(id), kind TEXT NOT NULL, title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', decided_at INTEGER, decided_name TEXT, comment TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, request_id TEXT, customer_id TEXT,
  at INTEGER NOT NULL, data TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_req_customer ON requests(customer_id);
CREATE INDEX IF NOT EXISTS idx_msg_req ON messages(request_id);
CREATE INDEX IF NOT EXISTS idx_files_req ON files(request_id);
CREATE INDEX IF NOT EXISTS idx_docs_req ON documents(request_id);
`;

function open(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'portal.db'));
  db.exec(SCHEMA);
  return db;
}

const id = (prefix) => `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;
const now = () => Date.now();

module.exports = { open, id, now };

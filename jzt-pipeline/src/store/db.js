'use strict';
/**
 * SQLite 连接与迁移。零外部依赖，使用 Node 内置 node:sqlite。
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

function migrate(db) {
  const sql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(sql);
  return db;
}

/**
 * @param {string} dbPath 文件路径或 ':memory:'
 */
function openDb(dbPath) {
  const p = dbPath || ':memory:';
  if (p !== ':memory:') fs.mkdirSync(path.dirname(p), { recursive: true });
  const db = new DatabaseSync(p);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}

function closeDb(db) {
  try { db.close(); } catch (e) { /* 已关闭 */ }
}

module.exports = { openDb, closeDb, migrate, SCHEMA_PATH };

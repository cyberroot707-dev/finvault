// Емулятор Cloudflare D1 поверх вбудованого node:sqlite — для локальної розробки і тестів без wrangler.
// Повторює API D1 (prepare/bind/first/all/run/batch/exec) і головні ліміти безкоштовного плану,
// щоб помилки, які впадуть у Cloudflare, падали й тут.
import { DatabaseSync } from 'node:sqlite';

const LIMITS = { statement: 100_000, params: 100, value: 2_000_000 };
export const stats = { rowsRead: 0, rowsWritten: 0, queries: 0 };

function convert(v) {
  if (v === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && Buffer.byteLength(v) > LIMITS.value) throw new Error('D1_ERROR: string or blob too big: SQLITE_TOOBIG');
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  return v;
}

const isReader = (sql) => /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
const plain = (row) => (row ? { ...row } : row);

class Statement {
  constructor(db, sql, params = []) {
    if (sql.length > LIMITS.statement) throw new Error('D1_ERROR: statement too long');
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values) {
    if (values.length > LIMITS.params) throw new Error('D1_ERROR: too many SQL variables');
    return new Statement(this.db, this.sql, values.map(convert));
  }

  _prepared() {
    stats.queries++;
    return this.db.prepare(this.sql);
  }

  async first(column) {
    const row = plain(this._prepared().get(...this.params));
    stats.rowsRead += row ? 1 : 0;
    if (!row) return null;
    if (column === undefined) return row;
    if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: Column not found (${column})`);
    return row[column];
  }

  async all() {
    return this._exec();
  }

  async run() {
    return this._exec();
  }

  async raw() {
    const { results } = this._exec();
    return results.map((r) => Object.values(r));
  }

  _exec() {
    const st = this._prepared();
    if (isReader(this.sql)) {
      const results = st.all(...this.params).map(plain);
      stats.rowsRead += results.length;
      return { success: true, results, meta: { changes: 0, rows_read: results.length, rows_written: 0 } };
    }
    const info = st.run(...this.params);
    const changes = Number(info.changes);
    stats.rowsWritten += changes;
    return {
      success: true,
      results: [],
      meta: { changes, last_row_id: Number(info.lastInsertRowid), rows_read: 0, rows_written: changes },
    };
  }
}

export class D1Shim {
  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  }

  prepare(sql) {
    return new Statement(this.db, sql);
  }

  /** Як у D1: усі запити однією транзакцією; помилка → відкат усього. */
  async batch(statements) {
    this.db.exec('BEGIN');
    try {
      const out = statements.map((s) => s._exec());
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  async exec(sql) {
    this.db.exec(sql);
    return { count: sql.split(';').filter((s) => s.trim()).length, duration: 0 };
  }

  close() {
    this.db.close();
  }
}

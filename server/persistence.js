import * as Y from "yjs";
import { AsyncLocalStorage } from "node:async_hooks";
import pool from "./db.js";

const boardContext = new AsyncLocalStorage();
const query = (sql, params) => (boardContext.getStore() || pool).query(sql, params);

// Serialize operations for the same board across server processes.
export async function withBoardLock(boardId, operation) {
  const client = await pool.connect();
  let locked = false;
  let unlockError;
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [boardId]);
    locked = true;
    return await boardContext.run(client, operation);
  } finally {
    try {
      if (locked) await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [boardId]);
    } catch (error) {
      unlockError = error;
      throw error;
    } finally {
      client.release(unlockError);
    }
  }
}

export async function ensureBoard(boardId) {
  await query(`INSERT INTO boards (board_id) VALUES ($1)
    ON CONFLICT (board_id) DO NOTHING`, [boardId]);
}


export async function saveUpdate(boardId, update) {
  const result = await query(
    `WITH inserted_update AS (
      INSERT INTO board_updates (board_id, update_data)
      VALUES ($1, $2)
      RETURNING id
    ),
    updated_board AS (
      UPDATE boards
      SET updated_at = NOW()
      WHERE board_id = $1
    )
    SELECT id FROM inserted_update`,
    [boardId, Buffer.from(update)]
  );

  return result.rows[0].id;
}

export async function saveUpdatesBatch(boardId, updates) {
  if (updates.length === 0) return [];

  const result = await query(
    `WITH inserted_updates AS (
      INSERT INTO board_updates (board_id, update_data)
      SELECT $1, item.update_data
      FROM unnest($2::bytea[]) WITH ORDINALITY
        AS item(update_data, position)
      ORDER BY item.position
      RETURNING id
    ),
    updated_board AS (
      UPDATE boards
      SET updated_at = NOW()
      WHERE board_id = $1
    )
    SELECT id FROM inserted_updates
    ORDER BY id ASC`,
    [
      boardId,
      updates.map((update) => Buffer.from(update)),
    ]
  );

  return result.rows.map((row) => row.id);
}

export async function loadBoard(boardId) {
  await ensureBoard(boardId);
  const doc = new Y.Doc();
  try {
    const snapshots = await query(`SELECT snapshot, last_update_id FROM board_snapshots
      WHERE board_id = $1 ORDER BY last_update_id DESC, id DESC LIMIT 1`, [boardId]);
    let lastUpdateId = "0";
    if (snapshots.rows.length) {
      const snapshot = snapshots.rows[0];
      Y.applyUpdate(doc, new Uint8Array(snapshot.snapshot));
      lastUpdateId = snapshot.last_update_id;
    }
    const updates = await query(`SELECT id, update_data FROM board_updates
      WHERE board_id = $1 AND id > $2 ORDER BY id ASC`, [boardId, lastUpdateId]);
    for (const row of updates.rows) {
      Y.applyUpdate(doc, new Uint8Array(row.update_data));
      lastUpdateId = row.id;
    }
    return { doc, lastUpdateId };
  } catch (error) {
    doc.destroy();
    throw error;
  }
}

export async function loadUpdatesSince(boardId, lastUpdateId) {
  const result = await query(
    `SELECT id, update_data
     FROM board_updates
     WHERE board_id = $1 AND id > $2
     ORDER BY id ASC`,
    [boardId, lastUpdateId]
  );

  return result.rows;
}

export async function saveSnapshot(boardId, doc, lastUpdateId) {
  await ensureBoard(boardId);
  const snapshot = Y.encodeStateAsUpdate(doc);
  const result = await query(`INSERT INTO board_snapshots (board_id, snapshot, last_update_id)
    VALUES ($1, $2, $3) RETURNING id`, [boardId, Buffer.from(snapshot), lastUpdateId]);
  console.log(`Snapshot saved: ${boardId}`);
  return result.rows[0].id;
}

export async function getSnapshots(boardId) {
  const result = await query(`SELECT id, board_id, last_update_id,
    octet_length(snapshot) AS size_bytes, created_at FROM board_snapshots
    WHERE board_id = $1 ORDER BY created_at DESC, id DESC`, [boardId]);
  return result.rows;
}

export async function getSnapshot(boardId, snapshotId) {
  const result = await query(`SELECT id, snapshot, last_update_id, created_at
    FROM board_snapshots WHERE board_id = $1 AND id = $2`, [boardId, snapshotId]);
  return result.rows[0] || null;
}
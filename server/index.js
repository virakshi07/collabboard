import express from "express";
import authRouter from "./auth.js";
import {
  corsOptions,
  isAllowedOrigin,
  validateEnvironment,
  configureHttpSecurity,
  configureSocketSecurity,
} from "./security.js";
import { createServer } from "node:http";
import { Server } from "socket.io";
import * as Y from "yjs";
import { createClient } from "redis";
import { createAdapter } from "@socket.io/redis-adapter";

import pool, { testConnection } from "./db.js";

import {
  loadBoard,
  loadUpdatesSince,
  saveUpdate,
  saveUpdatesBatch,
  saveSnapshot,
  getSnapshots,
  getSnapshot,
  withBoardLock,
} from "./persistence.js";

const app = express();
const httpServer = createServer(app);

validateEnvironment();

const pubClient = createClient({
  url: process.env.REDIS_URL || "redis://127.0.0.1:6379",
});

const subClient = pubClient.duplicate();

for (const client of [pubClient, subClient]) {
  client.on("error", (error) =>
    console.error("Redis error:", error.message)
  );
}

configureHttpSecurity(app);

app.use(express.json({ limit: "100kb" }));
app.use("/api/auth", authRouter);

const io = new Server(httpServer, {
  cors: corsOptions,

  maxHttpBufferSize: 2 * 1024 * 1024,

  allowRequest: (req, callback) => {
    callback(
      null,
      isAllowedOrigin(req.headers.origin)
    );
  },
});

// Existing legacy drawing storage.
const boards = new Map();

// Yjs document storage.
const yDocs = new Map();

// Track database update IDs.
const boardUpdateIds = new Map();

// Track updates since the last snapshot.
const boardUpdateCounts = new Map();

// Sequential database operations for each board.
const boardQueues = new Map();

// Collaborator presence.
const boardPresence = new Map();

// Batch configuration.
const SNAPSHOT_INTERVAL = 50;
const BATCH_DELAY_MS = 5;
const MAX_BATCH_SIZE = 100;

const pendingUpdates = new Map();

const CURSOR_COLORS = [
  "#668eaf",
  "#e77f83",
  "#78a77d",
  "#9678bc",
  "#e6a24c",
  "#d17b52",
];

function isValidBoardId(id) {
  return (
    typeof id === "string" &&
    /^[a-zA-Z0-9_-]{1,80}$/.test(id)
  );
}

function getBoard(id) {
  if (!boards.has(id)) {
    boards.set(id, []);
  }

  return boards.get(id);
}

// Execute board operations sequentially.
function enqueueBoardOperation(boardId, operation) {
  // Seal earlier updates before a join,
  // manual snapshot or restore.
  const batch = pendingUpdates.get(boardId);

  if (batch) {
    pendingUpdates.delete(boardId);
    scheduleBatch(boardId, batch);
  }

  return enqueueLockedOperation(boardId, operation);
}

function enqueueLockedOperation(boardId, operation) {
  const previous =
    boardQueues.get(boardId) || Promise.resolve();

  const next = previous
    .catch(() => {})
    .then(() =>
      withBoardLock(boardId, async () => {
        try {
          return await operation();
        } catch (error) {
          yDocs.get(boardId)?.destroy();
          yDocs.delete(boardId);
          boardUpdateIds.delete(boardId);

          throw error;
        }
      })
    );

  boardQueues.set(boardId, next);

  const cleanup = () => {
    if (boardQueues.get(boardId) === next) {
      boardQueues.delete(boardId);
    }
  };

  next.then(cleanup, cleanup);

  return next;
}

// Execute socket operations sequentially.
function enqueueSocketOperation(socket, operation) {
  const previous =
    socket.data.operationQueue || Promise.resolve();

  const next = previous
    .catch(() => {})
    .then(operation);

  socket.data.operationQueue = next;

  return next;
}

// Load a Yjs document from PostgreSQL.
async function getYDoc(boardId) {
  if (yDocs.has(boardId)) {
    const doc = yDocs.get(boardId);

    const lastUpdateId =
      boardUpdateIds.get(boardId) || "0";

    const updates = await loadUpdatesSince(
      boardId,
      lastUpdateId
    );

    for (const row of updates) {
      Y.applyUpdate(
        doc,
        new Uint8Array(row.update_data)
      );

      boardUpdateIds.set(boardId, row.id);
    }

    return doc;
  }

  const { doc, lastUpdateId } =
    await loadBoard(boardId);

  boardUpdateIds.set(boardId, lastUpdateId);

  if (!boardUpdateCounts.has(boardId)) {
    boardUpdateCounts.set(boardId, 0);
  }

  yDocs.set(boardId, doc);

  console.log(
    `Yjs document loaded from PostgreSQL: ${boardId}`
  );

  return doc;
}

// Keep a batch open while waiting for the local
// queue and PostgreSQL advisory lock.
function persistYjsUpdate(boardId, update, socketId) {
  return new Promise((resolve, reject) => {
    let batch = pendingUpdates.get(boardId);

    if (!batch) {
      batch = {
        updates: [],
        timer: null,
        scheduled: false,
        bytes: 0,
      };

      pendingUpdates.set(boardId, batch);
    }

    // Bound database write and broadcast size.
    if (
      batch.updates.length &&
      batch.bytes + update.byteLength >
        4 * 1024 * 1024
    ) {
      pendingUpdates.delete(boardId);

      scheduleBatch(boardId, batch);

      batch = {
        updates: [],
        timer: null,
        scheduled: false,
        bytes: 0,
      };

      pendingUpdates.set(boardId, batch);
    }

    batch.updates.push({
      update,
      socketId,
      resolve,
      reject,
    });

    batch.bytes += update.byteLength;

    if (batch.updates.length >= MAX_BATCH_SIZE) {
      pendingUpdates.delete(boardId);

      scheduleBatch(boardId, batch);
    } else if (!batch.scheduled && !batch.timer) {
      batch.timer = setTimeout(() => {
        scheduleBatch(boardId, batch);
      }, BATCH_DELAY_MS);
    }
  });
}

// Optimized lock-aware batch processing.
function scheduleBatch(boardId, batch) {
  if (batch.scheduled) return;

  batch.scheduled = true;

  clearTimeout(batch.timer);

  enqueueLockedOperation(boardId, async () => {
    // Detach only after acquiring the lock.
    // Later arrivals form the next batch.
    if (pendingUpdates.get(boardId) === batch) {
      pendingUpdates.delete(boardId);
    }

    const entries = batch.updates;

    const doc = await getYDoc(boardId);

    const base = Y.encodeStateAsUpdate(doc);

    let validEntries = entries;
    let mergedUpdate;
    let trial = new Y.Doc();

    try {
      // Fast path: validate the entire batch
      // on one isolated document.
      try {
        for (const entry of entries) {
          Y.decodeUpdate(entry.update);
        }

        mergedUpdate = Y.mergeUpdates(
          entries.map((entry) => entry.update)
        );

        Y.applyUpdate(trial, base);
        Y.applyUpdate(trial, mergedUpdate);
      } catch {
        // Slow path: isolate malformed updates
        // without contaminating the document.
        trial.destroy();

        trial = new Y.Doc();

        Y.applyUpdate(trial, base);

        validEntries = [];

        for (const entry of entries) {
          const candidate = new Y.Doc();

          try {
            Y.decodeUpdate(entry.update);

            Y.applyUpdate(
              candidate,
              Y.encodeStateAsUpdate(trial)
            );

            Y.applyUpdate(
              candidate,
              entry.update
            );
          } catch (error) {
            candidate.destroy();

            entry.reject(error);

            continue;
          }

          trial.destroy();

          trial = candidate;

          validEntries.push(entry);
        }

        if (!validEntries.length) return;

        mergedUpdate = Y.mergeUpdates(
          validEntries.map((entry) => entry.update)
        );
      }

      // Persist the batch before broadcasting.
      const updateIds = await saveUpdatesBatch(
        boardId,
        validEntries.map((entry) => entry.update)
      );

      // Reuse the validated document instead
      // of applying the same updates twice.
      yDocs.set(boardId, trial);

      const committedDoc = trial;

      trial = null;

      doc.destroy();

      boardUpdateIds.set(
        boardId,
        updateIds[updateIds.length - 1]
      );

      // One merged broadcast for the entire batch.
      io.to(boardId).emit(
        "yjs:update",
        mergedUpdate
      );

      // Acknowledge all successfully persisted updates.
      validEntries.forEach((entry, index) => {
        entry.resolve(updateIds[index]);
      });

      const count =
        (boardUpdateCounts.get(boardId) || 0) +
        validEntries.length;

      boardUpdateCounts.set(boardId, count);

      // Preserve automatic version history.
      if (count >= SNAPSHOT_INTERVAL) {
        try {
          await saveSnapshot(
            boardId,
            committedDoc,
            boardUpdateIds.get(boardId)
          );

          boardUpdateCounts.set(boardId, 0);
        } catch (error) {
          console.error(
            "Snapshot creation failed:",
            error.message
          );
        }
      }
    } finally {
      trial?.destroy();
    }
  }).catch((error) => {
    if (pendingUpdates.get(boardId) === batch) {
      pendingUpdates.delete(boardId);
    }

    for (const entry of batch.updates) {
      entry.reject(error);
    }
  });
}

// Collaborator presence.
function getPresence(boardId) {
  if (!boardPresence.has(boardId)) {
    boardPresence.set(boardId, new Map());
  }

  return boardPresence.get(boardId);
}

function getCollaboratorList(boardId) {
  return Array.from(
    getPresence(boardId).values()
  );
}

async function addCollaborator(socket, boardId) {
  const presence = getPresence(boardId);

  const color =
    CURSOR_COLORS[
      presence.size % CURSOR_COLORS.length
    ];

  const collaborator = {
    userId: socket.id,
    name: `Collaborator ${socket.id.slice(0, 4)}`,
    color,
    x: null,
    y: null,
  };

  presence.set(socket.id, collaborator);

  socket.data.collaborator = collaborator;

  const peers = await io.in(boardId).fetchSockets();

  socket.emit(
    "presence:state",
    peers
      .map((peer) => peer.data.collaborator)
      .filter(Boolean)
  );

  socket.to(boardId).emit(
    "presence:user-joined",
    collaborator
  );
}

function removeCollaborator(socket, boardId) {
  if (!boardId) return;

  const presence = boardPresence.get(boardId);

  if (!presence) return;

  if (presence.has(socket.id)) {
    presence.delete(socket.id);

    socket.to(boardId).emit(
      "presence:user-left",
      {
        userId: socket.id,
      }
    );
  }

  if (presence.size === 0) {
    boardPresence.delete(boardId);
  }

  socket.data.collaborator = null;
}

function leaveCurrentBoard(socket) {
  const previousBoard = socket.data.boardId;

  if (!previousBoard) return;

  removeCollaborator(socket, previousBoard);

  socket.leave(previousBoard);

  socket.data.boardId = null;
}

// Stroke validation.
function isValidStroke(stroke) {
  return (
    stroke &&
    Array.isArray(stroke.points) &&
    stroke.points.length > 0 &&
    stroke.points.every(
      (point) =>
        point &&
        Number.isFinite(point.x) &&
        Number.isFinite(point.y)
    ) &&
    typeof stroke.color === "string" &&
    stroke.color.length <= 30 &&
    Number.isFinite(stroke.width) &&
    stroke.width > 0 &&
    stroke.width <= 100 &&
    typeof stroke.erase === "boolean"
  );
}

function isValidStrokeList(strokes) {
  return (
    Array.isArray(strokes) &&
    strokes.length <= 10000 &&
    strokes.every(isValidStroke)
  );
}

// Health check endpoint.
app.get("/api/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");

    await pubClient.ping();

    res.json({
      status: "ok",
      service: "CollabBoard server",
      database: "connected",
      redis: "connected",
    });
  } catch (error) {
    res.status(503).json({
      status: "error",
      service: "CollabBoard server",
      database: "unknown",
      redis: "unknown",
    });
  }
});

// Get board version history.
app.get(
  "/api/boards/:boardId/history",
  async (req, res) => {
    const { boardId } = req.params;

    if (!isValidBoardId(boardId)) {
      return res.status(400).json({
        message: "Invalid board ID",
      });
    }

    try {
      const snapshots = await getSnapshots(boardId);

      res.json({
        boardId,
        snapshots,
      });
    } catch (error) {
      console.error(
        "History loading failed:",
        error.message
      );

      res.status(500).json({
        message: "Unable to load version history",
      });
    }
  }
);

// Create a manual snapshot.
app.post(
  "/api/boards/:boardId/snapshot",
  async (req, res) => {
    const { boardId } = req.params;

    if (!isValidBoardId(boardId)) {
      return res.status(400).json({
        message: "Invalid board ID",
      });
    }

    try {
      const snapshotId = await enqueueBoardOperation(
        boardId,
        async () => {
          const doc = await getYDoc(boardId);

          const lastUpdateId =
            boardUpdateIds.get(boardId) || "0";

          const id = await saveSnapshot(
            boardId,
            doc,
            lastUpdateId
          );

          boardUpdateCounts.set(boardId, 0);

          return id;
        }
      );

      res.status(201).json({
        success: true,
        snapshotId,
      });
    } catch (error) {
      console.error(
        "Snapshot creation failed:",
        error.message
      );

      res.status(500).json({
        message: "Unable to create snapshot",
      });
    }
  }
);

// Restore a historical snapshot.
app.post(
  "/api/boards/:boardId/history/:snapshotId/restore",
  async (req, res) => {
    const { boardId, snapshotId } = req.params;

    if (
      !isValidBoardId(boardId) ||
      !/^[1-9]\d{0,18}$/.test(snapshotId) ||
      BigInt(snapshotId) > 9223372036854775807n
    ) {
      return res.status(400).json({
        message: "Invalid board or snapshot ID",
      });
    }

    try {
      const result = await enqueueBoardOperation(
        boardId,
        async () => {
          const snapshot = await getSnapshot(
            boardId,
            snapshotId
          );

          if (!snapshot) return null;

          const doc = await getYDoc(boardId);

          const historicalDoc = new Y.Doc();

          const workingDoc = new Y.Doc();

          try {
            Y.applyUpdate(
              historicalDoc,
              new Uint8Array(snapshot.snapshot)
            );

            const historicalStrokes = historicalDoc
              .getArray("strokes")
              .toJSON();

            // Preserve the current version
            // before restoring.
            await saveSnapshot(
              boardId,
              doc,
              boardUpdateIds.get(boardId) || "0"
            );

            // Clone the current document.
            Y.applyUpdate(
              workingDoc,
              Y.encodeStateAsUpdate(doc)
            );

            const stateVector =
              Y.encodeStateVector(doc);

            const strokes =
              workingDoc.getArray("strokes");

            // Replace current drawings
            // with historical drawings.
            workingDoc.transact(() => {
              if (strokes.length > 0) {
                strokes.delete(0, strokes.length);
              }

              if (historicalStrokes.length > 0) {
                strokes.push(historicalStrokes);
              }
            });

            const restoreUpdate =
              Y.encodeStateAsUpdate(
                workingDoc,
                stateVector
              );

            // Persist before broadcasting.
            const updateId = await saveUpdate(
              boardId,
              restoreUpdate
            );

            boardUpdateIds.set(boardId, updateId);

            // Synchronize restored version
            // with all users.
            Y.applyUpdate(doc, restoreUpdate, null);

            io.to(boardId).emit(
              "yjs:update",
              restoreUpdate
            );

            let restoredSnapshotId = null;

            try {
              restoredSnapshotId =
                await saveSnapshot(
                  boardId,
                  doc,
                  updateId
                );

              boardUpdateCounts.set(boardId, 0);
            } catch (error) {
              console.error(
                "Post-restore snapshot failed:",
                error.message
              );
            }

            return {
              updateId,
              restoredSnapshotId,
              strokeCount: historicalStrokes.length,
            };
          } finally {
            historicalDoc.destroy();
            workingDoc.destroy();
          }
        }
      );

      if (!result) {
        return res.status(404).json({
          message: "Snapshot not found",
        });
      }

      res.json({
        success: true,
        restoredFrom: snapshotId,
        ...result,
      });
    } catch (error) {
      console.error(
        "Snapshot restoration failed:",
        error.message
      );

      res.status(500).json({
        message: "Unable to restore snapshot",
      });
    }
  }
);

// Socket.IO connection.
io.on("connection", (socket) => {
  configureSocketSecurity(socket);

  console.log("Connected:", socket.id);

  // Join a whiteboard.
  socket.on("board:join", (boardId) => {
    if (!isValidBoardId(boardId)) return;

    enqueueSocketOperation(socket, async () => {
      if (!socket.connected) return;

      if (socket.data.boardId === boardId) {
        return;
      }

      await enqueueBoardOperation(
        boardId,
        async () => {
          // Load saved board before joining.
          const doc = await getYDoc(boardId);

          if (!socket.connected) return;

          leaveCurrentBoard(socket);

          await socket.join(boardId);

          if (!socket.connected) return;

          socket.data.boardId = boardId;

          // Existing legacy synchronization.
          socket.emit("board:state", {
            boardId,
            strokes: getBoard(boardId),
          });

          // Send the restored Yjs document.
          const initialUpdate =
            Y.encodeStateAsUpdate(doc);

          socket.emit(
            "yjs:sync",
            initialUpdate
          );
        }
      );

      // Presence processing outside
      // the PostgreSQL advisory lock.
      if (
        socket.connected &&
        socket.data.boardId === boardId
      ) {
        await addCollaborator(socket, boardId);

        console.log(
          `${socket.id} joined ${boardId}`
        );
      }
    }).catch((error) => {
      console.error(
        "Board loading failed:",
        error.message
      );

      socket.emit("board:error", {
        message: "Unable to load whiteboard",
      });
    });
  });

  // Receive and persist Yjs updates.
  socket.on("yjs:update", (data, acknowledge) => {
    let update;

    if (data instanceof ArrayBuffer) {
      update = new Uint8Array(data);
    } else if (data instanceof Uint8Array) {
      update = new Uint8Array(data);
    } else if (Array.isArray(data)) {
      update = new Uint8Array(data);
    } else {
      return;
    }

    if (
      update.byteLength === 0 ||
      update.byteLength > 1024 * 1024
    ) {
      return;
    }

    enqueueSocketOperation(socket, async () => {
      const boardId = socket.data.boardId;

      if (!boardId) {
        throw new Error("No active board");
      }

      const updateId = await persistYjsUpdate(
        boardId,
        update,
        socket.id
      );

      if (typeof acknowledge === "function") {
        acknowledge({
          success: true,
          updateId,
        });
      }
    }).catch((error) => {
      console.error(
        "Yjs persistence failed:",
        error.message
      );

      socket.emit("board:error", {
        message: "Unable to save board update",
      });

      if (typeof acknowledge === "function") {
        acknowledge({
          success: false,
          message: "Unable to save update",
        });
      }
    });
  });

  // Receive live cursor positions.
  socket.on("cursor:move", (position) => {
    const boardId = socket.data.boardId;

    if (!boardId || !position) return;

    const { x, y } = position;

    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      x < 0 ||
      x > 1 ||
      y < 0 ||
      y > 1
    ) {
      return;
    }

    const presence = getPresence(boardId);

    const collaborator =
      presence.get(socket.id);

    if (!collaborator) return;

    collaborator.x = x;
    collaborator.y = y;

    socket.to(boardId).emit("cursor:update", {
      userId: collaborator.userId,
      name: collaborator.name,
      color: collaborator.color,
      x,
      y,
    });
  });

  // Hide cursor when leaving the canvas.
  socket.on("cursor:leave", () => {
    const boardId = socket.data.boardId;

    if (!boardId) return;

    const collaborator =
      boardPresence.get(boardId)?.get(socket.id);

    if (collaborator) {
      collaborator.x = null;
      collaborator.y = null;
    }

    socket.to(boardId).emit("cursor:hide", {
      userId: socket.id,
    });
  });

  // Existing local-storage restoration.
  socket.on("board:restore-local", (strokes) => {
    enqueueSocketOperation(socket, async () => {
      const boardId = socket.data.boardId;

      if (
        !boardId ||
        !isValidStrokeList(strokes)
      ) {
        return;
      }

      const currentBoard = getBoard(boardId);

      if (
        currentBoard.length === 0 &&
        strokes.length > 0
      ) {
        boards.set(boardId, strokes);

        io.to(boardId).emit("board:state", {
          boardId,
          strokes,
        });

        console.log(
          `Restored local drawing for ${boardId}`
        );
      }
    }).catch(console.error);
  });

  // Existing legacy drawing events.
  socket.on("board:stroke:add", (stroke) => {
    enqueueSocketOperation(socket, async () => {
      const boardId = socket.data.boardId;

      if (!boardId || !isValidStroke(stroke)) {
        return;
      }

      getBoard(boardId).push(stroke);

      socket.to(boardId).emit(
        "board:stroke:add",
        stroke
      );
    }).catch(console.error);
  });

  // Undo.
  socket.on("board:undo", () => {
    enqueueSocketOperation(socket, async () => {
      const boardId = socket.data.boardId;

      if (!boardId) return;

      const strokes = getBoard(boardId);

      if (strokes.length === 0) return;

      strokes.pop();

      socket.to(boardId).emit("board:undo");
    }).catch(console.error);
  });

  // Clear board.
  socket.on("board:clear", () => {
    enqueueSocketOperation(socket, async () => {
      const boardId = socket.data.boardId;

      if (!boardId) return;

      boards.set(boardId, []);

      socket.to(boardId).emit("board:clear");
    }).catch(console.error);
  });

  // Disconnect.
  socket.on("disconnect", () => {
    enqueueSocketOperation(socket, async () => {
      leaveCurrentBoard(socket);

      console.log("Disconnected:", socket.id);
    }).catch(console.error);
  });
});

const PORT = Number(process.env.PORT || 3001);

// Start server only after database verification.
async function startServer() {
  try {
    await testConnection();

    await Promise.all([
      pubClient.connect(),
      subClient.connect(),
    ]);

    io.adapter(
      createAdapter(pubClient, subClient)
    );

    console.log("Redis adapter connected");

    httpServer.listen(PORT, () => {
      console.log(
        `CollabBoard server running at http://localhost:${PORT}`
      );

      console.log(
        "PostgreSQL persistence enabled"
      );
    });
  } catch (error) {
    console.error(
      "Server startup failed:",
      error.message
    );

    if (pubClient.isOpen) {
      pubClient.destroy();
    }

    if (subClient.isOpen) {
      subClient.destroy();
    }

    await pool.end();

    process.exit(1);
  }
}

startServer();
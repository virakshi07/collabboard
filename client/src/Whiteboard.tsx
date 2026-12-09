import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { io } from "socket.io-client";
import type { Socket } from "socket.io-client";
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import "./Whiteboard.css";

type Snapshot = {
  id: string;
  last_update_id: string;
  size_bytes: number;
  created_at: string;
};

type Tool = "pen" | "eraser";

type Point = {
  x: number;
  y: number;
};

type Stroke = {
  points: Point[];
  color: string;
  width: number;
  erase: boolean;
};

type Collaborator = {
  userId: string;
  name: string;
  color: string;
  x: number | null;
  y: number | null;
};

const COLORS = [
  "#24231f",
  "#668eaf",
  "#e77f83",
  "#78a77d",
  "#9678bc",
  "#e6a24c",
];

const BOARD_ID = "collabboard-demo";
const SERVER_URL =
  import.meta.env.VITE_SERVER_URL || "http://localhost:3001";
  
function redrawCanvas(canvas: HTMLCanvasElement, strokes: Stroke[]) {
  const context = canvas.getContext("2d");
  if (!context) return;

  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;

  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, rect.width, rect.height);

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;

    context.save();
    context.globalCompositeOperation = stroke.erase
      ? "destination-out"
      : "source-over";
    context.strokeStyle = stroke.color;
    context.fillStyle = stroke.color;
    context.lineWidth = stroke.width;
    context.lineCap = "round";
    context.lineJoin = "round";

    const first = stroke.points[0];

    if (stroke.points.length === 1) {
      context.beginPath();
      context.arc(first.x, first.y, stroke.width / 2, 0, Math.PI * 2);
      context.fill();
    } else {
      context.beginPath();
      context.moveTo(first.x, first.y);

      for (let i = 1; i < stroke.points.length; i++) {
        context.lineTo(stroke.points[i].x, stroke.points[i].y);
      }

      context.stroke();
    }

    context.restore();
  }
}

function Whiteboard({ onBack }: { onBack: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const socketRef = useRef<Socket | null>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const activeStrokeRef = useRef<Stroke | null>(null);

  const readyRef = useRef(false);
  const yStrokesRef = useRef<Y.Array<Stroke> | null>(null);

  const lastCursorSentRef = useRef(0);

  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(4);
  const [strokeCount, setStrokeCount] = useState(0);
  const [saveStatus, setSaveStatus] = useState("Connecting...");

  const [collaborators, setCollaborators] = useState<Collaborator[]>([]);
  const [remoteCursors, setRemoteCursors] = useState<Collaborator[]>([]);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyMessage, setHistoryMessage] = useState("");
  const historyLock = useRef(false);
  const synced = saveStatus === "Connected · synced";

  async function historyRequest(path: string, method = "GET") {
    const response = await fetch(
      `${SERVER_URL}/api/boards/${BOARD_ID}/${path}`, { method }
    );
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    return response.json();
  }

  async function runHistory(action: "list" | "save" | "restore", id?: string) {
    if (historyLock.current) return;
    if (action !== "list" && (!synced || activeStrokeRef.current)) return;
    if (action === "restore" && !window.confirm(
      "Restore this version for everyone? The current version will be preserved."
    )) return;
    historyLock.current = true;
    setHistoryBusy(true);
    setHistoryMessage("");
    setHistoryOpen(true);
    try {
      if (action === "save") {
        await historyRequest("snapshot", "POST");
        setHistoryMessage("Version saved.");
      } else if (action === "restore") {
        await historyRequest(`history/${encodeURIComponent(id!)}/restore`, "POST");
        setHistoryMessage("Version restored.");
      }
      const result = await historyRequest("history");
      setSnapshots(result.snapshots);
    } catch (error) {
      setHistoryMessage(error instanceof Error ? error.message : "History request failed.");
    } finally {
      historyLock.current = false;
      setHistoryBusy(false);
    }
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const resizeCanvas = () => {
      const rect = canvas.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;

      canvas.width = Math.round(rect.width * ratio);
      canvas.height = Math.round(rect.height * ratio);

      redrawCanvas(canvas, strokesRef.current);
    };

    const observer = new ResizeObserver(resizeCanvas);
    observer.observe(canvas);
    resizeCanvas();

    const doc = new Y.Doc();
    const sharedStrokes = doc.getArray<Stroke>("strokes");
    const persistence = new IndexeddbPersistence(BOARD_ID, doc);
    const socket = io(SERVER_URL, {
      transports: ["websocket"],
      autoConnect: false,
    });
    socketRef.current = socket;
    yStrokesRef.current = sharedStrokes;
    let disposed = false;
    let joined = false;
    let generation = 0;
    let sending = false;
    let pending: Uint8Array[] = [];
    let retry: ReturnType<typeof setTimeout> | undefined;
    readyRef.current = false;
    setSaveStatus("Loading local board...");

    function updateCanvasFromYjs() {
      const strokes = sharedStrokes.toArray();
      strokesRef.current = activeStrokeRef.current
        ? [...strokes, activeStrokeRef.current]
        : [...strokes];
      setStrokeCount(strokesRef.current.length);
      if (canvasRef.current) {
        redrawCanvas(canvasRef.current, strokesRef.current);
      }
    }

    function toUint8Array(data: Uint8Array | ArrayBuffer | number[]) {
      if (data instanceof Uint8Array) return data;
      if (data instanceof ArrayBuffer) return new Uint8Array(data);
      return new Uint8Array(data);
    }

    // Keep unacknowledged updates until PostgreSQL confirms the write.
    function flush() {
      if (disposed || !joined || !socket.connected || sending) return;
      if (!pending.length) {
        setSaveStatus("Connected · synced");
        return;
      }
      const update = pending[0];
      if (update.byteLength > 900 * 1024) {
        setSaveStatus("Sync blocked · update too large");
        return;
      }
      sending = true;
      const session = generation;
      setSaveStatus("Connected · syncing");
      socket.timeout(10000).emit("yjs:update", update,
        (error: Error | null, response?: { success: boolean }) => {
          if (disposed || session !== generation) return;
          sending = false;
          if (!error && response?.success) {
            pending.shift();
            flush();
          } else {
            setSaveStatus("Sync pending · retrying");
            retry = setTimeout(flush, 2000);
          }
        });
    }

    function onUpdate(update: Uint8Array, origin: unknown) {
      if (origin === "server" || origin === persistence) return;
      pending.push(update);
      if (joined) flush();
      else setSaveStatus("Offline / syncing · local changes");
    }

    sharedStrokes.observe(updateCanvasFromYjs);
    doc.on("update", onUpdate);

    socket.on("connect", () => {
      generation++;
      joined = false;
      sending = false;
      setSaveStatus("Connected · syncing");
      socket.emit("board:join", BOARD_ID);
    });

    socket.on("connect_error", () => {
      setSaveStatus("Offline · local mode");
    });

    socket.on("disconnect", () => {
      generation++;
      joined = false;
      sending = false;
      clearTimeout(retry);
      setSaveStatus("Offline · local mode");
      setCollaborators([]);
      setRemoteCursors([]);
    });

    socket.on("board:error", () => {
      setSaveStatus("Server error · sync pending");
    });

    socket.on("yjs:sync", (data: Uint8Array | ArrayBuffer | number[]) => {
      const serverDoc = new Y.Doc();
      try {
        const update = toUint8Array(data);
        Y.applyUpdate(serverDoc, update);
        Y.applyUpdate(doc, update, "server");
        // The persisted CRDT contains offline edits and deletion history.
        // Rebuild the queue against the server on every reconnect.
        pending = [Y.encodeStateAsUpdate(doc, Y.encodeStateVector(serverDoc))];
        joined = true;
        updateCanvasFromYjs();
        flush();
      } catch (error) {
        console.error("Synchronization failed:", error);
        setSaveStatus("Sync failed");
      } finally {
        serverDoc.destroy();
      }
    });

    socket.on("yjs:update", (data: Uint8Array | ArrayBuffer | number[]) => {
      try {
        Y.applyUpdate(doc, toUint8Array(data), "server");
      } catch (error) {
        console.error("Could not apply collaborator update:", error);
      }
    });

    void persistence.whenSynced.then(() => {
      if (disposed) return;
      readyRef.current = true;
      updateCanvasFromYjs();
      setSaveStatus("Connecting...");
      socket.connect();
    }).catch((error) => {
      if (disposed) return;
      console.error("IndexedDB loading failed:", error);
      setSaveStatus("Local storage unavailable");
    });

    // Initial collaborator list.
    socket.on("presence:state", (users: Collaborator[]) => {
      setCollaborators(users);
      setRemoteCursors(
        users.filter((user) => user.x !== null && user.y !== null)
      );
    });

    // A new collaborator joins.
    socket.on("presence:user-joined", (user: Collaborator) => {
      setCollaborators((previous) => {
        if (previous.some((item) => item.userId === user.userId)) {
          return previous;
        }

        return [...previous, user];
      });
    });

    // A collaborator leaves.
    socket.on("presence:user-left", ({ userId }: { userId: string }) => {
      setCollaborators((previous) =>
        previous.filter((user) => user.userId !== userId)
      );

      setRemoteCursors((previous) =>
        previous.filter((user) => user.userId !== userId)
      );
    });

    // Receive cursor positions.
    socket.on("cursor:update", (cursor: Collaborator) => {
      setRemoteCursors((previous) => {
        const existing = previous.find(
          (user) => user.userId === cursor.userId
        );

        if (existing) {
          return previous.map((user) =>
            user.userId === cursor.userId ? cursor : user
          );
        }

        return [...previous, cursor];
      });
    });

    // Remove a cursor when its owner leaves the board area.
    socket.on("cursor:hide", ({ userId }: { userId: string }) => {
      setRemoteCursors((previous) =>
        previous.filter((user) => user.userId !== userId)
      );
    });

    return () => {
      disposed = true;
      readyRef.current = false;
      clearTimeout(retry);
      observer.disconnect();
      sharedStrokes.unobserve(updateCanvasFromYjs);
      doc.off("update", onUpdate);
      socket.removeAllListeners();
      socket.disconnect();
      void persistence.destroy();
      doc.destroy();
      socketRef.current = null;
      yStrokesRef.current = null;
      activeStrokeRef.current = null;
      strokesRef.current = [];
    };
  }, []);

  function getPoint(
    event: ReactPointerEvent<HTMLCanvasElement>
  ): Point {
    const rect = event.currentTarget.getBoundingClientRect();

    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  // Send normalized cursor coordinates to the backend.
  function sendCursorPosition(
    event: ReactPointerEvent<HTMLCanvasElement>
  ) {
    const socket = socketRef.current;
    if (!socket?.connected) return;

    const now = Date.now();

    // Limit cursor updates to approximately 25 per second.
    if (now - lastCursorSentRef.current < 40) return;

    lastCursorSentRef.current = now;

    const rect = event.currentTarget.getBoundingClientRect();

    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;

    socket.emit("cursor:move", {
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
    });
  }

  function handlePointerDown(
    event: ReactPointerEvent<HTMLCanvasElement>
  ) {
    if (!readyRef.current || activeStrokeRef.current || historyLock.current) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);

    const stroke: Stroke = {
      points: [getPoint(event)],
      color,
      width: tool === "eraser" ? width * 4 : width,
      erase: tool === "eraser",
    };

    strokesRef.current.push(stroke);
    activeStrokeRef.current = stroke;

    redrawCanvas(event.currentTarget, strokesRef.current);
    setStrokeCount(strokesRef.current.length);
    setSaveStatus("Drawing...");
  }

  function handlePointerMove(
    event: ReactPointerEvent<HTMLCanvasElement>
  ) {
    sendCursorPosition(event);

    const stroke = activeStrokeRef.current;
    if (!stroke) return;

    event.preventDefault();
    stroke.points.push(getPoint(event));

    redrawCanvas(event.currentTarget, strokesRef.current);
  }

  function handlePointerLeave() {
    if (socketRef.current?.connected) socketRef.current.emit("cursor:leave");
  }

  function handlePointerUp(
    event: ReactPointerEvent<HTMLCanvasElement>
  ) {
    const stroke = activeStrokeRef.current;
    if (!stroke) return;

    activeStrokeRef.current = null;

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    const sharedStrokes = yStrokesRef.current;

    if (sharedStrokes) {
      sharedStrokes.push([
        {
          ...stroke,
          points: stroke.points.map((point) => ({ ...point })),
        },
      ]);
    }

  }
    function createExportCanvas(): HTMLCanvasElement {
    const source = canvasRef.current;

    if (!source || !readyRef.current) {
      throw new Error("Whiteboard is not ready.");
    }

    if (source.width === 0 || source.height === 0) {
      throw new Error("Whiteboard has no visible area.");
    }

    const exportCanvas = document.createElement("canvas");

    exportCanvas.width = source.width;
    exportCanvas.height = source.height;

    const context = exportCanvas.getContext("2d");

    if (!context) {
      throw new Error("Unable to create export canvas.");
    }

    // White background, including erased areas.
    context.fillStyle = "#ffffff";

    context.fillRect(
      0,
      0,
      exportCanvas.width,
      exportCanvas.height
    );

    // Copy the current whiteboard drawing.
    context.drawImage(source, 0, 0);

    return exportCanvas;
  }

  function getExportFilename(extension: string) {
    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, "-");

    return `collabboard-${timestamp}.${extension}`;
  }

  function exportPNG() {
    try {
      const canvas = createExportCanvas();

      canvas.toBlob((blob) => {
        if (!blob) {
          window.alert("Unable to export PNG.");
          return;
        }

        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");

        link.href = url;
        link.download = getExportFilename("png");

        document.body.appendChild(link);
        link.click();
        link.remove();

        setTimeout(() => {
          URL.revokeObjectURL(url);
        }, 1000);
      }, "image/png");
    } catch (error) {
      console.error("PNG export failed:", error);
      window.alert("Unable to export whiteboard as PNG.");
    }
  }

  async function exportPDF() {
    try {
      const { jsPDF } = await import("jspdf");

      const canvas = createExportCanvas();

      const orientation =
        canvas.width >= canvas.height
          ? "landscape"
          : "portrait";

      const pdf = new jsPDF({
        orientation,
        unit: "mm",
        format: "a4",
        compress: true,
      });

      const pageWidth =
        pdf.internal.pageSize.getWidth();

      const pageHeight =
        pdf.internal.pageSize.getHeight();

      const margin = 10;

      const availableWidth =
        pageWidth - margin * 2;

      const availableHeight =
        pageHeight - margin * 2;

      const scale = Math.min(
        availableWidth / canvas.width,
        availableHeight / canvas.height
      );

      const imageWidth = canvas.width * scale;
      const imageHeight = canvas.height * scale;

      const x = (pageWidth - imageWidth) / 2;
      const y = (pageHeight - imageHeight) / 2;

      pdf.addImage(
        canvas.toDataURL("image/png"),
        "PNG",
        x,
        y,
        imageWidth,
        imageHeight
      );

      pdf.save(getExportFilename("pdf"));
    } catch (error) {
      console.error("PDF export failed:", error);
      window.alert("Unable to export whiteboard as PDF.");
    }
  } 

  function undo() {
    const sharedStrokes = yStrokesRef.current;

    if (historyLock.current || !readyRef.current || !sharedStrokes || sharedStrokes.length === 0) return;

    activeStrokeRef.current = null;

    sharedStrokes.delete(sharedStrokes.length - 1, 1);
  }

  function clearBoard() {
    const sharedStrokes = yStrokesRef.current;

    if (historyLock.current || !readyRef.current || !sharedStrokes || sharedStrokes.length === 0) return;

    if (!window.confirm("Clear everything drawn on this board?")) {
      return;
    }

    activeStrokeRef.current = null;

    sharedStrokes.delete(0, sharedStrokes.length);
  }

  return (
    <main className="workspace-page">
      <header className="workspace-header">
        <button className="workspace-brand" onClick={onBack}>
          <span className="workspace-brand-mark">c</span>
          CollabBoard
        </button>

        <div className="workspace-document">
          <strong>Untitled whiteboard</strong>

          <span className="local-status">
            <i /> {saveStatus}
          </span>
        </div>

        <div className="collaborator-presence">
          <div className="collaborator-avatars">
            {collaborators.slice(0, 5).map((user) => (
              <span
                key={user.userId}
                className="collaborator-avatar"
                style={{ backgroundColor: user.color }}
                title={user.name}
              >
                {user.name.charAt(0).toUpperCase()}
              </span>
            ))}
          </div>

          <span className="collaborator-count">
            {collaborators.length} online
          </span>
        </div>

        <button
          className="workspace-share"
          onClick={() =>
            alert("Real-time sharing is being tested locally first.")
          }
        >
          Share ↗
        </button>
      </header>

      <div className="drawing-toolbar">
        <div className="tool-group">
          <button
            className={`drawing-tool ${tool === "pen" ? "active" : ""}`}
            onClick={() => setTool("pen")}
            title="Pen"
          >
            <span>✎</span> Pen
          </button>

          <button
            className={`drawing-tool ${tool === "eraser" ? "active" : ""}`}
            onClick={() => setTool("eraser")}
            title="Eraser"
          >
            <span>⌫</span> Eraser
          </button>
        </div>

        <span className="toolbar-separator" />

        <div className="color-group" aria-label="Pen color">
          {COLORS.map((item) => (
            <button
              key={item}
              className={`color-swatch ${color === item ? "chosen" : ""}`}
              style={{ backgroundColor: item }}
              onClick={() => {
                setColor(item);
                setTool("pen");
              }}
              aria-label={`Choose color ${item}`}
              title={`Choose color ${item}`}
            />
          ))}
        </div>

        <label className="brush-size">
          <span>Size</span>
          <input
            type="range"
            min="2"
            max="12"
            value={width}
            onChange={(event) => setWidth(Number(event.target.value))}
            aria-label="Brush size"
          />
        </label>

        <div className="toolbar-actions">
                  <button
            className="secondary-tool"
            onClick={exportPNG}
            disabled={strokeCount === 0}
            title="Export whiteboard as PNG"
          >
            Export PNG
          </button>

          <button
            className="secondary-tool"
            onClick={exportPDF}
            disabled={strokeCount === 0}
            title="Export whiteboard as PDF"
          >
            Export PDF
          </button>
          <button className="secondary-tool" onClick={() => void runHistory("list")} disabled={historyBusy}>
            History
          </button>
          <button className="secondary-tool" onClick={() => void runHistory("save")} disabled={!synced || historyBusy}>
            Save version
          </button>
          <button
            className="secondary-tool"
            onClick={undo}
            disabled={strokeCount === 0}
          >
            ↶ Undo
          </button>

          <button
            className="secondary-tool clear-tool"
            onClick={clearBoard}
            disabled={strokeCount === 0}
          >
            Clear
          </button>
        </div>
      </div>

      {historyOpen && (
        <section className="version-history" aria-label="Version history">
          <div className="version-history-header">
            <strong>Version history</strong>
            <button className="secondary-tool" disabled={historyBusy} onClick={() => void runHistory("list")}>Refresh</button>
            <button className="secondary-tool" onClick={() => setHistoryOpen(false)}>Close</button>
          </div>
          <p role="status">{historyBusy ? "Working…" : historyMessage}</p>
          {!synced && <p>Connect and finish syncing to save or restore a version.</p>}
          {!historyBusy && snapshots.length === 0 && <p>No versions available.</p>}
          <div className="version-history-list">
            {snapshots.map((snapshot) => (
              <div className="version-history-item" key={snapshot.id}>
                <div>
                  <strong>Version #{snapshot.id}</strong>
                  <small>{new Date(snapshot.created_at).toLocaleString()} · {snapshot.size_bytes.toLocaleString()} bytes</small>
                </div>
                <button className="secondary-tool" disabled={!synced || historyBusy} onClick={() => void runHistory("restore", snapshot.id)}>Restore</button>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="board-work-area">
        <div className="board-paper">
          <canvas
            ref={canvasRef}
            className={`drawing-canvas ${
              tool === "eraser" ? "using-eraser" : ""
            }`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onPointerLeave={handlePointerLeave}
          />

          {/* Live collaborator cursors */}
          {remoteCursors.map((cursor) => {
            if (cursor.x === null || cursor.y === null) return null;

            return (
              <div
                key={cursor.userId}
                className="collaborator-cursor"
                style={{
                  left: `${cursor.x * 100}%`,
                  top: `${cursor.y * 100}%`,
                }}
              >
                <svg
                  viewBox="0 0 24 24"
                  fill={cursor.color}
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path
                    d="M5 2L19 15L12 16L9 22L5 2Z"
                    stroke="white"
                    strokeWidth="1.3"
                    strokeLinejoin="round"
                  />
                </svg>

                <span
                  className="collaborator-cursor-name"
                  style={{ backgroundColor: cursor.color }}
                >
                  {cursor.name}
                </span>
              </div>
            );
          })}

          {strokeCount === 0 && (
            <div className="canvas-empty-hint">
              <span>✳</span>
              <strong>A blank canvas, full of possibilities.</strong>
              <p>Select the pen and start drawing anywhere.</p>
            </div>
          )}

          <div className="board-status">
            <span>
              <i /> {strokeCount}{" "}
              {strokeCount === 1 ? "stroke" : "strokes"}
            </span>
            <span>100%</span>
          </div>
        </div>
      </div>
    </main>
  );
}

export default Whiteboard;

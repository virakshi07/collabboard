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

type Tool =
  | "select"
  | "pen"
  | "eraser"
  | "rectangle"
  | "ellipse"
  | "line"
  | "arrow"
  | "text" | "sticky" | "hand";

type Point = {
  x: number;
  y: number;
};

type Stroke = {
  id?: string;
  kind?: Tool;
  points: Point[];
  color: string;
  width: number;
  erase: boolean;
  text?: string;
  fontSize?: number;
  name?: string;
  hidden?: boolean;
  locked?: boolean;
  page?: string;
  pageMarker?: boolean;
  fill?: string;
  opacity?: number;
};

type Collaborator = {
  userId: string;
  name: string;
  color: string;
  x: number | null;
  y: number | null;
};

type Drag = {
  stroke: Stroke;
  start: Point;
  current: Point;
  resize?: boolean;
};

const COLORS = [
  "#24231f",
  "#668eaf",
  "#e77f83",
  "#78a77d",
  "#9678bc",
  "#e6a24c",
];

const TOOLS: {
  value: Tool;
  icon: string;
  label: string;
  shortcut: string;
}[] = [
  { value: "hand", icon: "✋", label: "Pan", shortcut: "H" },
  { value: "select", icon: "↖", label: "Select", shortcut: "V" },
  { value: "pen", icon: "✎", label: "Pen", shortcut: "P" },
  { value: "eraser", icon: "⌫", label: "Eraser", shortcut: "E" },
  { value: "rectangle", icon: "□", label: "Rectangle", shortcut: "R" },
  { value: "ellipse", icon: "○", label: "Ellipse", shortcut: "O" },
  { value: "line", icon: "╱", label: "Line", shortcut: "L" },
  { value: "arrow", icon: "↗", label: "Arrow", shortcut: "A" },
  { value: "sticky", icon: "▤", label: "Sticky note", shortcut: "N" },
  { value: "text", icon: "T", label: "Text", shortcut: "T" },
];

const SERVER_URL =
  import.meta.env.VITE_SERVER_URL || "http://localhost:3001";

function sameStroke(a: Stroke, b: Stroke) {
  return a.id && b.id ? a.id === b.id : a === b;
}

function getBounds(stroke: Stroke) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;

  for (const point of stroke.points) {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }

  if (stroke.kind === "text") {
    const size = stroke.fontSize || 24;

    const context = document
      .createElement("canvas")
      .getContext("2d");

    if (context) {
      context.font = `${size}px Inter, sans-serif`;
      right = left + context.measureText(stroke.text || "").width;
    } else {
      right = left + (stroke.text?.length || 1) * size * 0.65;
    }

    bottom = top + size * 1.3;
  }

  return { left, top, right, bottom };
}

function moveStroke(stroke: Stroke, dx: number, dy: number): Stroke {
  return {
    ...stroke,
    points: stroke.points.map((point) => ({
      x: point.x + dx,
      y: point.y + dy,
    })),
  };
}

function paintStrokes(
  context: CanvasRenderingContext2D,
  strokes: Stroke[]
) {
  for (const stroke of strokes) {
    if (!stroke.points.length || stroke.hidden) continue;

    context.save();

    context.globalCompositeOperation = stroke.erase
      ? "destination-out"
      : "source-over";

    context.globalAlpha = stroke.opacity ?? 1;
    context.strokeStyle = stroke.color;
    context.fillStyle = stroke.color;
    context.lineWidth = stroke.width;
    context.lineCap = "round";
    context.lineJoin = "round";

    const first = stroke.points[0];
    const last = stroke.points[stroke.points.length - 1];

    const x = Math.min(first.x, last.x);
    const y = Math.min(first.y, last.y);
    const w = Math.abs(last.x - first.x);
    const h = Math.abs(last.y - first.y);

    switch (stroke.kind) {
      case "sticky":
        context.fillStyle = stroke.fill || "#fbe9a6";
        context.fillRect(x, y, w, h);
        context.fillStyle = stroke.color;
        context.font = `${stroke.fontSize || 16}px Inter, sans-serif`;
        context.textBaseline = "top";
        context.save();
        context.beginPath(); context.rect(x, y, w, h); context.clip();
        context.fillText(stroke.text || "", x + 10, y + 10, Math.max(1, w - 20));
        context.restore();
        break;
      case "rectangle":
        if (stroke.fill) { context.fillStyle = stroke.fill; context.fillRect(x,y,w,h); }
        context.strokeRect(x, y, w, h);
        break;

      case "ellipse":
        context.beginPath();

        context.ellipse(
          x + w / 2,
          y + h / 2,
          w / 2,
          h / 2,
          0,
          0,
          Math.PI * 2
        );

        if (stroke.fill) { context.fillStyle = stroke.fill; context.fill(); }
        context.stroke();
        break;

      case "line":
      case "arrow": {
        context.beginPath();
        context.moveTo(first.x, first.y);
        context.lineTo(last.x, last.y);
        context.stroke();

        if (stroke.kind === "arrow") {
          const angle = Math.atan2(
            last.y - first.y,
            last.x - first.x
          );

          const size = Math.max(12, stroke.width * 3);

          context.beginPath();

          context.moveTo(last.x, last.y);

          context.lineTo(
            last.x - size * Math.cos(angle - Math.PI / 6),
            last.y - size * Math.sin(angle - Math.PI / 6)
          );

          context.moveTo(last.x, last.y);

          context.lineTo(
            last.x - size * Math.cos(angle + Math.PI / 6),
            last.y - size * Math.sin(angle + Math.PI / 6)
          );

          context.stroke();
        }

        break;
      }

      case "text":
        context.font =
          `${stroke.fontSize || 24}px Inter, sans-serif`;

        context.textBaseline = "top";

        context.fillText(
          stroke.text || "",
          first.x,
          first.y
        );

        break;

      default:
        context.beginPath();

        if (stroke.points.length === 1) {
          context.arc(
            first.x,
            first.y,
            stroke.width / 2,
            0,
            Math.PI * 2
          );

          context.fill();
        } else {
          context.moveTo(first.x, first.y);

          for (let i = 1; i < stroke.points.length; i++) {
            context.lineTo(
              stroke.points[i].x,
              stroke.points[i].y
            );
          }

          context.stroke();
        }
    }

    context.restore();
  }
}

type View = { x: number; y: number; zoom: number };
function dragShape(drag: Drag, stroke = drag.stroke): Stroke {
  const dx = drag.current.x - drag.start.x, dy = drag.current.y - drag.start.y;
  if (!drag.resize) return moveStroke(stroke, dx, dy);
  const b = getBounds(stroke), w = b.right-b.left, h = b.bottom-b.top;
  return {...stroke, points: stroke.points.map(p => ({x:b.left+(p.x-b.left)*Math.max(1,w+dx)/Math.max(1,w), y:b.top+(p.y-b.top)*Math.max(1,h+dy)/Math.max(1,h)}))};
}
function redrawCanvas(
  canvas: HTMLCanvasElement,
  strokes: Stroke[],
  selected?: Stroke | null,
  view: View = {x:0,y:0,zoom:1}
) {
  const context = canvas.getContext("2d");

  if (!context) return;

  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;

  context.setTransform(ratio, 0, 0, ratio, 0, 0);

  context.clearRect(0, 0, rect.width, rect.height);

  context.translate(view.x, view.y);
  context.scale(view.zoom, view.zoom);
  paintStrokes(context, strokes);

  if (selected && selected.points.length) {
    const bounds = getBounds(selected);

    context.save();

    context.strokeStyle = "#4285f4";
    context.lineWidth = 1.5;
    context.setLineDash([5, 4]);

    context.strokeRect(
      bounds.left - 6,
      bounds.top - 6,
      bounds.right - bounds.left + 12,
      bounds.bottom - bounds.top + 12
    );

    if (!selected.locked && !selected.hidden && selected.kind !== "text") {
      context.setLineDash([]); context.fillStyle = "white";
      context.fillRect(bounds.right+2,bounds.bottom+2,8,8);
      context.strokeRect(bounds.right+2,bounds.bottom+2,8,8);
    }
    context.restore();
  }
}

function Whiteboard({
  onBack,
  boardId: BOARD_ID,
}: {
  onBack: () => void;
  boardId: string;
}) {
  const [dialog, setDialog] = useState<{title: string; mode: "input" | "confirm" | "notice" | "share"; initial: string; resolve: (value: string | null) => void} | null>(null);
  const [dialogValue, setDialogValue] = useState("");
  const [copied, setCopied] = useState(false);
  const dialogPending = useRef(false);
  function openDialog(title: string, mode: "input" | "confirm" | "notice" | "share", initial = "") {
    if (dialogPending.current) return Promise.resolve(null);
    dialogPending.current = true;
    setDialogValue(initial); setCopied(false);
    return new Promise<string | null>(resolve => setDialog({title, mode, initial, resolve}));
  }
  function closeDialog(value: string | null) {
    dialogPending.current = false;
    dialog?.resolve(value); setDialog(null);
  }
  const ask = (title: string, initial = "") => openDialog(title, "input", initial);
  const confirmAction = async (title: string) => (await openDialog(title, "confirm")) !== null;
  const notify = (title: string) => { void openDialog(title, "notice"); };
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const socketRef = useRef<Socket | null>(null);

  const strokesRef = useRef<Stroke[]>([]);
  const activeStrokeRef = useRef<Stroke | null>(null);

  const readyRef = useRef(false);

  const yStrokesRef = useRef<Y.Array<Stroke> | null>(null);
  const metadataRef = useRef<Y.Map<string> | null>(null);

  const selectedRef = useRef<Stroke | null>(null);
  const dragRef = useRef<Drag | null>(null);

  const undoManagerRef = useRef<Y.UndoManager | null>(null);

  const lastCursorSentRef = useRef(0);

  const pageRef = useRef("main");
  const [page, setPage] = useState("main");
  const viewRef = useRef<View>({x:0,y:0,zoom:1});
  const [zoom, setZoom] = useState(1);
  const panRef = useRef<{x:number;y:number;view:View} | null>(null);
  function pageObjects(items: Stroke[]) { return items.filter(s => !s.pageMarker && (s.page || "main") === pageRef.current); }
  function changeView(view: View) { viewRef.current=view; setZoom(view.zoom); refreshCanvas(); }
  function switchPage(id: string) {
    if (activeStrokeRef.current || dragRef.current || historyLock.current || dialogPending.current) return;
    pageRef.current=id; setPage(id); clearSelection(); changeView({x:0,y:0,zoom:1});
  }
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(4);
  const [fontSize, setFontSize] = useState(24);

  const [strokeCount, setStrokeCount] = useState(0);

  const [saveStatus, setSaveStatus] =
    useState("Connecting...");

  const [boardName, setBoardName] =
    useState("Untitled whiteboard");

  const [shareCopied, setShareCopied] = useState(false);

  const [hasSelection, setHasSelection] = useState(false);

  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const [collaborators, setCollaborators] =
    useState<Collaborator[]>([]);

  const [remoteCursors, setRemoteCursors] =
    useState<Collaborator[]>([]);

  const [historyOpen, setHistoryOpen] = useState(false);

  const [snapshots, setSnapshots] =
    useState<Snapshot[]>([]);

  const [historyBusy, setHistoryBusy] = useState(false);

  const [historyMessage, setHistoryMessage] = useState("");

  const historyLock = useRef(false);

  const [, setLayerRevision] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const synced = saveStatus === "Connected · synced";

  function refreshCanvas() {
    setLayerRevision(n => n + 1);
    const canvas = canvasRef.current;

    if (!canvas) return;

    const shared = pageObjects(yStrokesRef.current?.toArray() || []);
    setStrokeCount(shared.length);

    const drag = dragRef.current;
    let selected = selectedRef.current;
    let strokes = shared;

    if (drag) {
      const moved = dragShape(drag);

      strokes = shared.map((stroke) =>
        sameStroke(stroke, drag.stroke)
          ? moved
          : stroke
      );

      selected = moved;
    }

    if (activeStrokeRef.current) {
      strokes = [...strokes, activeStrokeRef.current];
    }

    redrawCanvas(canvas, strokes, selected, viewRef.current);
  }

  function clearSelection() {
    selectedRef.current = null;
    dragRef.current = null;
    setHasSelection(false);
    refreshCanvas();
  }

  function chooseTool(nextTool: Tool) {
    if (activeStrokeRef.current || dragRef.current) return;

    clearSelection();
    setTool(nextTool);
  }

  async function historyRequest(
    path: string,
    method = "GET"
  ) {
    const response = await fetch(
      `${SERVER_URL}/api/boards/${BOARD_ID}/${path}`,
      { method }
    );

    if (!response.ok) {
      throw new Error(
        `Request failed (${response.status})`
      );
    }

    return response.json();
  }

  async function runHistory(
    action: "list" | "save" | "restore",
    id?: string
  ) {
    if (historyLock.current) return;

    if (
      action !== "list" &&
      (
        !synced ||
        activeStrokeRef.current ||
        dragRef.current
      )
    ) return;

    if (
      action === "restore" &&
      !await confirmAction(
        "Restore this version for everyone? The current version will be preserved."
      )
    ) return;

    historyLock.current = true;

    setHistoryBusy(true);
    setHistoryMessage("");
    setHistoryOpen(true);

    try {
      if (action === "save") {
        await historyRequest("snapshot", "POST");
        setHistoryMessage("Version saved.");
      } else if (action === "restore") {
        clearSelection();

        await historyRequest(
          `history/${encodeURIComponent(id!)}/restore`,
          "POST"
        );

        undoManagerRef.current?.clear();

        setHistoryMessage("Version restored.");
      }

      const result = await historyRequest("history");

      setSnapshots(result.snapshots);
    } catch (error) {
      setHistoryMessage(
        error instanceof Error
          ? error.message
          : "History request failed."
      );
    } finally {
      historyLock.current = false;
      setHistoryBusy(false);
    }
  }

  useEffect(() => {
    const canvas = canvasRef.current;

    if (!canvas) return;

    const doc = new Y.Doc();

    const sharedStrokes = doc.getArray<Stroke>("strokes");

    const metadata = doc.getMap<string>("metadata");

    metadataRef.current = metadata;
    yStrokesRef.current = sharedStrokes;

    const persistence = new IndexeddbPersistence(
      BOARD_ID,
      doc
    );

    const undoManager = new Y.UndoManager(
      sharedStrokes,
      {
        captureTimeout: 0,
      }
    );

    undoManagerRef.current = undoManager;

    function updateUndoState() {
      setCanUndo(undoManager.undoStack.length > 0);
      setCanRedo(undoManager.redoStack.length > 0);
    }

    undoManager.on("stack-item-added", updateUndoState);
    undoManager.on("stack-item-popped", updateUndoState);
    undoManager.on("stack-cleared", updateUndoState);

    function updateBoardName() {
      setBoardName(
        metadata.get("name") || "Untitled whiteboard"
      );
    }

    metadata.observe(updateBoardName);

    updateBoardName();

    function resizeCanvas() {
      const currentCanvas = canvasRef.current;

      if (!currentCanvas) return;

      const rect = currentCanvas.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;

      currentCanvas.width =
        Math.round(rect.width * ratio);

      currentCanvas.height =
        Math.round(rect.height * ratio);

      redrawCanvas(
        currentCanvas,
        pageObjects(strokesRef.current),
        selectedRef.current, viewRef.current
      );
    }

    const observer = new ResizeObserver(resizeCanvas);

    observer.observe(canvas);
    resizeCanvas();

    const socket = io(SERVER_URL, {
      transports: ["websocket"],
      autoConnect: false,
    });

    socketRef.current = socket;

    let disposed = false;
    let joined = false;
    let generation = 0;
    let sending = false;

    let pending: Uint8Array[] = [];

    let retry: ReturnType<typeof setTimeout> | undefined;

    readyRef.current = false;

    setSaveStatus("Loading local board...");

    function updateCanvasFromYjs() {
      setLayerRevision(n => n + 1);
      const all = sharedStrokes.toArray();
      if (pageRef.current !== "main" && !all.some(s=>s.pageMarker && s.id===pageRef.current)) {pageRef.current="main";setPage("main");}
      const strokes = pageObjects(all);

      const selected = selectedRef.current;

      if (selected) {
        const current = strokes.find((stroke) =>
          sameStroke(stroke, selected)
        );

        selectedRef.current = current || null;

        setHasSelection(Boolean(current));

        if (!current) {
          dragRef.current = null;
        }
      }

      strokesRef.current = activeStrokeRef.current
        ? [...strokes, activeStrokeRef.current]
        : [...strokes];

      setStrokeCount(strokesRef.current.length);

      if (canvasRef.current) {
        redrawCanvas(
          canvasRef.current,
          pageObjects(strokesRef.current),
          selectedRef.current, viewRef.current
        );
      }
    }

    function toUint8Array(
      data: Uint8Array | ArrayBuffer | number[]
    ) {
      if (data instanceof Uint8Array) return data;

      if (data instanceof ArrayBuffer) {
        return new Uint8Array(data);
      }

      return new Uint8Array(data);
    }

    // Keep updates until PostgreSQL confirms persistence.
    function flush() {
      if (
        disposed ||
        !joined ||
        !socket.connected ||
        sending
      ) return;

      setPendingCount(pending.length);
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

      socket.timeout(10000).emit(
        "yjs:update",
        update,
        (
          error: Error | null,
          response?: { success: boolean }
        ) => {
          if (
            disposed ||
            session !== generation
          ) return;

          sending = false;

          if (!error && response?.success) {
            pending.shift();
            flush();
          } else {
            setSaveStatus("Sync pending · retrying");

            clearTimeout(retry);

            retry = setTimeout(flush, 2000);
          }
        }
      );
    }

    function onUpdate(
      update: Uint8Array,
      origin: unknown
    ) {
      if (
        origin === "server" ||
        origin === persistence
      ) return;

      pending.push(update);
      setPendingCount(pending.length);

      if (joined) {
        flush();
      } else {
        setSaveStatus(
          "Offline / syncing · local changes"
        );
      }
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

    socket.on(
      "yjs:sync",
      (data: Uint8Array | ArrayBuffer | number[]) => {
        const serverDoc = new Y.Doc();

        try {
          const update = toUint8Array(data);

          Y.applyUpdate(serverDoc, update);

          Y.applyUpdate(doc, update, "server");

          // Rebuild offline updates against the server state.
          pending = [
            Y.encodeStateAsUpdate(
              doc,
              Y.encodeStateVector(serverDoc)
            ),
          ];

          joined = true;

          updateCanvasFromYjs();
          updateBoardName();

          flush();
        } catch (error) {
          console.error(
            "Synchronization failed:",
            error
          );

          setSaveStatus("Sync failed");
        } finally {
          serverDoc.destroy();
        }
      }
    );

    socket.on(
      "yjs:update",
      (data: Uint8Array | ArrayBuffer | number[]) => {
        try {
          Y.applyUpdate(
            doc,
            toUint8Array(data),
            "server"
          );
        } catch (error) {
          console.error(
            "Could not apply collaborator update:",
            error
          );
        }
      }
    );

    void persistence.whenSynced
      .then(() => {
        if (disposed) return;

        readyRef.current = true;

        updateCanvasFromYjs();
        updateBoardName();

        setSaveStatus("Connecting...");

        socket.connect();
      })
      .catch((error) => {
        if (disposed) return;

        console.error(
          "IndexedDB loading failed:",
          error
        );

        setSaveStatus("Local storage unavailable");
      });

    socket.on(
      "presence:state",
      (users: Collaborator[]) => {
        setCollaborators(users);

        setRemoteCursors(
          users.filter(
            (user) =>
              user.x !== null &&
              user.y !== null
          )
        );
      }
    );

    socket.on(
      "presence:user-joined",
      (user: Collaborator) => {
        setCollaborators((previous) => {
          if (
            previous.some(
              (item) => item.userId === user.userId
            )
          ) {
            return previous;
          }

          return [...previous, user];
        });
      }
    );

    socket.on(
      "presence:user-left",
      ({ userId }: { userId: string }) => {
        setCollaborators((previous) =>
          previous.filter(
            (user) => user.userId !== userId
          )
        );

        setRemoteCursors((previous) =>
          previous.filter(
            (user) => user.userId !== userId
          )
        );
      }
    );

    socket.on(
      "cursor:update",
      (cursor: Collaborator) => {
        setRemoteCursors((previous) => {
          const existing = previous.find(
            (user) => user.userId === cursor.userId
          );

          if (existing) {
            return previous.map((user) =>
              user.userId === cursor.userId
                ? cursor
                : user
            );
          }

          return [...previous, cursor];
        });
      }
    );

    socket.on(
      "cursor:hide",
      ({ userId }: { userId: string }) => {
        setRemoteCursors((previous) =>
          previous.filter(
            (user) => user.userId !== userId
          )
        );
      }
    );

    return () => {
      disposed = true;

      readyRef.current = false;

      clearTimeout(retry);

      observer.disconnect();

      metadata.unobserve(updateBoardName);

      sharedStrokes.unobserve(updateCanvasFromYjs);

      doc.off("update", onUpdate);

      undoManager.off(
        "stack-item-added",
        updateUndoState
      );

      undoManager.off(
        "stack-item-popped",
        updateUndoState
      );

      undoManager.off(
        "stack-cleared",
        updateUndoState
      );

      undoManager.destroy();

      socket.removeAllListeners();
      socket.disconnect();

      void persistence.destroy();

      doc.destroy();

      socketRef.current = null;
      yStrokesRef.current = null;
      metadataRef.current = null;
      undoManagerRef.current = null;

      activeStrokeRef.current = null;
      selectedRef.current = null;
      dragRef.current = null;

      strokesRef.current = [];
    };
  }, [BOARD_ID]);

  async function renameBoard() {
    if (
      !readyRef.current ||
      historyLock.current
    ) return;

    const name = await ask(
      "Rename whiteboard",
      boardName
    );

    if (!name?.trim()) return;

    metadataRef.current?.set(
      "name",
      name.trim().slice(0, 100)
    );
  }

  async function shareBoard() {
    const url = new URL(window.location.href);

    url.searchParams.set("room", BOARD_ID);
    url.hash = "";

    const result = await openDialog("Share whiteboard", "share", url.toString());
    if (result === "copied") {
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2000);
    }
  }

  function getPoint(
    event: ReactPointerEvent<HTMLCanvasElement>
  ): Point {
    const rect =
      event.currentTarget.getBoundingClientRect();

    return {
      x: (event.clientX - rect.left - viewRef.current.x)/viewRef.current.zoom,
      y: (event.clientY - rect.top - viewRef.current.y)/viewRef.current.zoom,
    };
  }

  function sendCursorPosition(
    event: ReactPointerEvent<HTMLCanvasElement>
  ) {
    const socket = socketRef.current;

    if (!socket?.connected) return;

    const now = Date.now();

    if (
      now - lastCursorSentRef.current < 40
    ) return;

    lastCursorSentRef.current = now;

    const rect =
      event.currentTarget.getBoundingClientRect();

    const x =
      (event.clientX - rect.left) / rect.width;

    const y =
      (event.clientY - rect.top) / rect.height;

    socket.emit("cursor:move", {
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
    });
  }

  function findStroke(point: Point) {
    const strokes =
      yStrokesRef.current?.toArray() || [];

    return pageObjects(strokes).reverse().find((stroke) => {
      if (
        stroke.hidden || stroke.locked || stroke.erase ||
        !stroke.points.length
      ) return false;

      const bounds = getBounds(stroke);

      const padding = Math.max(
        10,
        stroke.width / 2
      );

      return (
        point.x >= bounds.left - padding &&
        point.x <= bounds.right + padding &&
        point.y >= bounds.top - padding &&
        point.y <= bounds.bottom + padding
      );
    });
  }

  function deleteSelected() {
    const shared = yStrokesRef.current;
    const selected = selectedRef.current;

    if (
      !shared ||
      !selected || selected.locked ||
      historyLock.current ||
      dragRef.current
    ) return;

    const index = shared
      .toArray()
      .findIndex((stroke) =>
        sameStroke(stroke, selected)
      );

    selectedRef.current = null;
    setHasSelection(false);

    if (index >= 0) {
      shared.delete(index, 1);
    }

    refreshCanvas();
  }

  function duplicateSelected() {
    const shared = yStrokesRef.current;
    const selected = selectedRef.current;

    if (
      !shared ||
      !selected || selected.locked ||
      historyLock.current ||
      dragRef.current
    ) return;

    const duplicate: Stroke = {
      ...moveStroke(selected, 20, 20),
      id: crypto.randomUUID(),
    };

    selectedRef.current = null;

    shared.push([duplicate]);

    selectedRef.current = duplicate;

    setHasSelection(true);

    refreshCanvas();
  }

  function replaceSelected(
    changes: Partial<Stroke>
  ) {
    const shared = yStrokesRef.current;
    const selected = selectedRef.current;

    if (
      !shared ||
      !selected ||
      (selected.locked && changes.locked === undefined && changes.hidden === undefined) ||
      historyLock.current ||
      dragRef.current
    ) return;

    const index = shared
      .toArray()
      .findIndex((stroke) =>
        sameStroke(stroke, selected)
      );

    if (index < 0) return;

    const replacement: Stroke = {
      ...selected,
      ...changes,
      id: selected.id || crypto.randomUUID(),
    };

    selectedRef.current = replacement;

    shared.doc?.transact(() => {
      shared.delete(index, 1);
      shared.insert(index, [replacement]);
    });

    selectedRef.current = replacement;

    setHasSelection(true);

    refreshCanvas();
  }

  function changeColor(nextColor: string) {
    setColor(nextColor);

    if (
      tool === "select" &&
      selectedRef.current
    ) {
      replaceSelected({ color: nextColor });
    }
  }

  async function editSelectedText() {
    const selected = selectedRef.current;

    if (selected?.kind !== "text" && selected?.kind !== "sticky") return;

    const text = await ask(
      "Edit text",
      selected.text || ""
    );

    if (!text?.trim()) return;

    replaceSelected({
      text: text.trim().slice(0, 1000),
    });
  }

  async function handlePointerDown(
    event: ReactPointerEvent<HTMLCanvasElement>
  ) {
    if (
      !readyRef.current ||
      activeStrokeRef.current ||
      dragRef.current ||
      historyLock.current
    ) return;

    if (
      event.button !== 0 &&
      event.pointerType === "mouse"
    ) return;

    event.preventDefault();

    event.currentTarget.focus();

    const point = getPoint(event);
    const shared = yStrokesRef.current;

    if (!shared) return;

    if (tool === "hand") { panRef.current={x:event.clientX,y:event.clientY,view:{...viewRef.current}}; event.currentTarget.setPointerCapture(event.pointerId); return; }
    if (tool === "select") {
      const old = selectedRef.current;
      const b = old && getBounds(old);
      const resize = Boolean(old && b && !old.locked && !old.hidden && old.kind !== "text" && Math.abs(point.x-b.right-6)<10 && Math.abs(point.y-b.bottom-6)<10);
      const selected = resize ? old : findStroke(point);

      selectedRef.current = selected || null;

      setHasSelection(Boolean(selected));

      if (selected) {
        event.currentTarget.setPointerCapture(
          event.pointerId
        );

        dragRef.current = {
          stroke: selected,
          start: point,
          current: point, resize,
        };
      }

      refreshCanvas();

      return;
    }

    clearSelection();

    if (tool === "text" || tool === "sticky") {
      const text = await ask(tool === "sticky" ? "Enter note" : "Enter text");

      if (!text?.trim()) return;

      shared.push([
        {
          id: crypto.randomUUID(),
          kind: tool,
          page: pageRef.current,
          points: tool === "sticky" ? [point, {x: point.x + 180, y: point.y + 120}] : [point],
          color,
          width,
          erase: false,
          text: text.trim().slice(0, 1000),
          fontSize,
        },
      ]);

      return;
    }

    event.currentTarget.setPointerCapture(
      event.pointerId
    );

    const stroke: Stroke = {
      id: crypto.randomUUID(),
      kind: tool,
      page: pageRef.current,
      points: [point],
      color,
      width:
        tool === "eraser"
          ? width * 4
          : width,
      erase: tool === "eraser",
    };

    activeStrokeRef.current = stroke;

    strokesRef.current = [
      ...shared.toArray(),
      stroke,
    ];

    setStrokeCount(strokesRef.current.length);

    refreshCanvas();
  }

  function handlePointerMove(
    event: ReactPointerEvent<HTMLCanvasElement>
  ) {
    if (panRef.current) {const p=panRef.current; changeView({...p.view,x:p.view.x+event.clientX-p.x,y:p.view.y+event.clientY-p.y}); return;}
    sendCursorPosition(event);

    const point = getPoint(event);

    const drag = dragRef.current;

    if (drag) {
      drag.current = point;

      refreshCanvas();

      return;
    }

    const stroke = activeStrokeRef.current;

    if (!stroke) return;

    event.preventDefault();

    if (
      stroke.kind === "pen" ||
      stroke.kind === "eraser"
    ) {
      stroke.points.push(point);
    } else {
      const first = stroke.points[0];

      if (
        event.shiftKey &&
        (
          stroke.kind === "rectangle" ||
          stroke.kind === "ellipse"
        )
      ) {
        const size = Math.max(
          Math.abs(point.x - first.x),
          Math.abs(point.y - first.y)
        );

        point.x =
          first.x +
          size * (point.x < first.x ? -1 : 1);

        point.y =
          first.y +
          size * (point.y < first.y ? -1 : 1);
      }

      if (
        event.shiftKey &&
        (
          stroke.kind === "line" ||
          stroke.kind === "arrow"
        )
      ) {
        const dx = point.x - first.x;
        const dy = point.y - first.y;

        const length = Math.hypot(dx, dy);

        const angle =
          Math.round(
            Math.atan2(dy, dx) / (Math.PI / 4)
          ) * (Math.PI / 4);

        point.x =
          first.x + length * Math.cos(angle);

        point.y =
          first.y + length * Math.sin(angle);
      }

      stroke.points = [first, point];
    }

    refreshCanvas();
  }

  function handlePointerUp(
    event: ReactPointerEvent<HTMLCanvasElement>
  ) {
    const shared = yStrokesRef.current;

    panRef.current = null;
    const drag = dragRef.current;
    const stroke = activeStrokeRef.current;

    dragRef.current = null;
    activeStrokeRef.current = null;

    if (
      event.currentTarget.hasPointerCapture(
        event.pointerId
      )
    ) {
      event.currentTarget.releasePointerCapture(
        event.pointerId
      );
    }

    if (!shared) return;

    if (drag) {
      const dx = drag.current.x - drag.start.x;
      const dy = drag.current.y - drag.start.y;

      const index = shared
        .toArray()
        .findIndex((item) =>
          sameStroke(item, drag.stroke)
        );

      if (
        index >= 0 &&
        (dx !== 0 || dy !== 0)
      ) {
        const current = shared.get(index);

        const moved: Stroke = {
          ...dragShape(drag, current),
          id: current.id || crypto.randomUUID(),
        };

        selectedRef.current = moved;

        shared.doc?.transact(() => {
          shared.delete(index, 1);
          shared.insert(index, [moved]);
        });

        selectedRef.current = moved;

        setHasSelection(true);
      }

      refreshCanvas();

      return;
    }

    if (stroke) {
      shared.push([
        {
          ...stroke,
          points: stroke.points.map(
            (point) => ({ ...point })
          ),
        },
      ]);
    }

    refreshCanvas();
  }

  function handlePointerCancel(
    event: ReactPointerEvent<HTMLCanvasElement>
  ) {
    panRef.current = null;
    activeStrokeRef.current = null;
    dragRef.current = null;

    if (
      event.currentTarget.hasPointerCapture(
        event.pointerId
      )
    ) {
      event.currentTarget.releasePointerCapture(
        event.pointerId
      );
    }

    strokesRef.current =
      yStrokesRef.current?.toArray() || [];

    setStrokeCount(strokesRef.current.length);

    refreshCanvas();
  }

  function handlePointerLeave() {
    if (socketRef.current?.connected) {
      socketRef.current.emit("cursor:leave");
    }
  }

  function undo() {
    if (
      historyLock.current ||
      !readyRef.current ||
      activeStrokeRef.current ||
      dragRef.current
    ) return;

    clearSelection();

    undoManagerRef.current?.undo();
  }

  function redo() {
    if (
      historyLock.current ||
      !readyRef.current ||
      activeStrokeRef.current ||
      dragRef.current
    ) return;

    clearSelection();

    undoManagerRef.current?.redo();
  }

  async function clearBoard() {
    const shared = yStrokesRef.current;

    if (
      historyLock.current ||
      !readyRef.current ||
      !shared ||
      shared.length === 0 ||
      activeStrokeRef.current ||
      dragRef.current
    ) return;

    if (
      !await confirmAction(
        "Clear unlocked objects on this page?"
      )
    ) return;

    clearSelection();

    shared.doc?.transact(()=>{for(let i=shared.length-1;i>=0;i--) {const s=shared.get(i);if(!s.pageMarker && (s.page||"main")===pageRef.current && !s.locked) shared.delete(i,1);}});
  }

  function createExportCanvas(): HTMLCanvasElement {
    const source = canvasRef.current;

    if (!source || !readyRef.current) {
      throw new Error("Whiteboard is not ready.");
    }

    if (
      source.width === 0 ||
      source.height === 0
    ) {
      throw new Error(
        "Whiteboard has no visible area."
      );
    }

    const drawing = document.createElement("canvas");

    drawing.width = source.width;
    drawing.height = source.height;

    const drawingContext =
      drawing.getContext("2d");

    if (!drawingContext) {
      throw new Error(
        "Unable to create drawing canvas."
      );
    }

    const ratio = window.devicePixelRatio || 1;

    drawingContext.setTransform(
      ratio,
      0,
      0,
      ratio,
      0,
      0
    );

    // Export actual board content without selection outlines.
    paintStrokes(
      drawingContext,
      pageObjects(yStrokesRef.current?.toArray() || [])
    );

    const exportCanvas =
      document.createElement("canvas");

    exportCanvas.width = source.width;
    exportCanvas.height = source.height;

    const context =
      exportCanvas.getContext("2d");

    if (!context) {
      throw new Error(
        "Unable to create export canvas."
      );
    }

    context.fillStyle = "#ffffff";

    context.fillRect(
      0,
      0,
      exportCanvas.width,
      exportCanvas.height
    );

    context.drawImage(drawing, 0, 0);

    return exportCanvas;
  }

  function getExportFilename(extension: string) {
    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, "-");

    const name =
      boardName
        .trim()
        .replace(/[^a-zA-Z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "") ||
      "collabboard";

    return `${name}-${timestamp}.${extension}`;
  }

  function exportPNG() {
    try {
      const canvas = createExportCanvas();

      canvas.toBlob((blob) => {
        if (!blob) {
          notify("Unable to export PNG.");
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

      notify(
        "Unable to export whiteboard as PNG."
      );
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

      notify(
        "Unable to export whiteboard as PDF."
      );
    }
  }

  const allLayers = yStrokesRef.current?.toArray() || [];
  const layers = pageObjects(allLayers);
  const pages = [{id:"main",name:"Page 1"}, ...allLayers.filter(s=>s.pageMarker && s.id).map(s=>({id:s.id!,name:s.name || "Page"}))];
  async function addPage() {
    if(!readyRef.current || historyLock.current) return;
    const name=await ask("New page",`Page ${pages.length+1}`); if(!name?.trim()) return;
    const id=crypto.randomUUID(); yStrokesRef.current?.push([{id,name:name.trim().slice(0,100),pageMarker:true,points:[],color:"#24231f",width:1,erase:false}]); switchPage(id);
  }
  function reorder(stroke: Stroke, direction: number) {
    if(stroke.locked || historyLock.current || dragRef.current || activeStrokeRef.current) return;
    const shared=yStrokesRef.current; if(!shared) return;
    const all=shared.toArray(), i=all.findIndex(s=>sameStroke(s,stroke));
    const j=all.findIndex(s=>sameStroke(s,layers[layers.findIndex(s=>sameStroke(s,stroke))+direction] || stroke));
    if(i<0 || j<0 || i===j) return;
    shared.doc?.transact(()=>{shared.delete(i,1);shared.insert(j,[{...stroke,id:stroke.id||crypto.randomUUID()}]);});
  }
  const selected = selectedRef.current;
  const bounds = selected ? getBounds(selected) : null;
  function selectLayer(stroke: Stroke) {
    if (historyLock.current || activeStrokeRef.current || dragRef.current) return;
    setTool("select"); selectedRef.current = stroke; setHasSelection(true); refreshCanvas();
  }
  function resizeSelected(axis: "x" | "y", size: number) {
    if (!selected || !bounds || !Number.isFinite(size) || size < 1) return;
    const start = axis === "x" ? bounds.left : bounds.top;
    const old = axis === "x" ? bounds.right - bounds.left : bounds.bottom - bounds.top;
    if (selected.kind === "text" || old <= 0) return;
    replaceSelected({points: selected.points.map(p => ({...p, [axis]: start + (p[axis] - start) * size / old}))});
  }
  return (
    <main
      className="workspace-page"
      tabIndex={0}
      onKeyDown={(event) => {
        if (dialogPending.current) return;
        if (
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLTextAreaElement ||
          event.target instanceof HTMLSelectElement ||
          event.altKey
        ) return;

        const key = event.key.toLowerCase();

        if (event.ctrlKey || event.metaKey) {
          if (key === "z") {
            event.preventDefault();

            if (event.shiftKey) {
              redo();
            } else {
              undo();
            }
          }

          if (key === "y") {
            event.preventDefault();
            redo();
          }

          if (key === "d" && hasSelection) {
            event.preventDefault();
            duplicateSelected();
          }

          return;
        }

        const nextTool = TOOLS.find(
          (item) =>
            item.shortcut.toLowerCase() === key
        );

        if (nextTool) {
          chooseTool(nextTool.value);
        }

        if (
          key === "delete" ||
          key === "backspace"
        ) {
          if (hasSelection) {
            event.preventDefault();
            deleteSelected();
          }
        }

        if (key === "escape") {
          clearSelection();
        }
      }}
    >
      <header className="workspace-header">
        <button
          className="workspace-brand"
          onClick={onBack}
        >
          <span className="workspace-brand-mark">
            c
          </span>

          CollabBoard
        </button>

        <div className="workspace-document">
          <button
            className="board-name"
            onClick={renameBoard}
            title="Rename whiteboard"
          >
            {boardName} ✎
          </button>

          <span className="local-status">
            <i /> {saveStatus}
          </span>
        </div>

        <div className="collaborator-presence">
          <div className="collaborator-avatars">
            {collaborators
              .slice(0, 5)
              .map((user) => (
                <span
                  key={user.userId}
                  className="collaborator-avatar"
                  title={user.name}
                  style={{
                    backgroundColor: user.color,
                  }}
                >
                  {user.name
                    .charAt(0)
                    .toUpperCase()}
                </span>
              ))}
          </div>

          <span className="collaborator-count">
            {collaborators.length} online
          </span>
        </div>

        <button
          className="workspace-share"
          onClick={() => void shareBoard()}
        >
          {shareCopied
            ? "Link copied ✓"
            : "Share ↗"}
        </button>
      </header>

      <div className="drawing-toolbar">
        <div className="tool-group">
          {TOOLS.map((item) => (
            <button
              key={item.value}
              className={`drawing-tool ${
                tool === item.value
                  ? "active"
                  : ""
              }`}
              onClick={() =>
                chooseTool(item.value)
              }
              title={`${item.label} (${item.shortcut})`}
              aria-pressed={tool === item.value}
            >
              <span>{item.icon}</span>

              {item.label}
            </button>
          ))}
        </div>

        <div className="toolbar-separator" />

        <div className="color-group">
          {COLORS.map((item) => (
            <button
              key={item}
              className={`color-swatch ${
                color === item
                  ? "chosen"
                  : ""
              }`}
              style={{
                backgroundColor: item,
              }}
              title={item}
              aria-label={`Color ${item}`}
              onClick={() => changeColor(item)}
            />
          ))}
        </div>

        <input
          className="custom-color"
          type="color"
          value={color}
          title="Custom color"
          aria-label="Custom color"
          onChange={(event) =>
            changeColor(event.target.value)
          }
        />

        <label className="brush-size">
          Size

          <input
            type="range"
            min="2"
            max="12"
            value={width}
            onChange={(event) =>
              setWidth(
                Number(event.target.value)
              )
            }
          />
        </label>

        {tool === "text" && (
          <label className="brush-size">
            Font size

            <select
              value={fontSize}
              onChange={(event) =>
                setFontSize(
                  Number(event.target.value)
                )
              }
            >
              {[12, 16, 20, 24, 32, 48, 64].map(
                (size) => (
                  <option
                    key={size}
                    value={size}
                  >
                    {size}px
                  </option>
                )
              )}
            </select>
          </label>
        )}

        {tool === "select" && (
          <div className="tool-group">
            <button
              className="secondary-tool"
              disabled={!hasSelection}
              onClick={duplicateSelected}
              title="Duplicate (Ctrl+D)"
            >
              Duplicate
            </button>

            <button
              className="secondary-tool"
              disabled={!hasSelection}
              onClick={editSelectedText}
            >
              Edit text
            </button>

            <button
              className="secondary-tool clear-tool"
              disabled={!hasSelection}
              onClick={deleteSelected}
            >
              Delete selected
            </button>
          </div>
        )}

        <div className="toolbar-actions">
          <button
            className="secondary-tool"
            disabled={strokeCount === 0}
            onClick={exportPNG}
          >
            Export PNG
          </button>

          <button
            className="secondary-tool"
            disabled={strokeCount === 0}
            onClick={() => void exportPDF()}
          >
            Export PDF
          </button>

          <button
            className="secondary-tool"
            disabled={historyBusy}
            onClick={() => {
              if (historyOpen) {
                setHistoryOpen(false);
              } else {
                void runHistory("list");
              }
            }}
          >
            History
          </button>

          <button
            className="secondary-tool"
            disabled={!synced || historyBusy}
            onClick={() =>
              void runHistory("save")
            }
          >
            Save version
          </button>

          <button
            className="secondary-tool"
            disabled={!canUndo || historyBusy}
            onClick={undo}
            title="Undo (Ctrl+Z)"
          >
            ↶ Undo
          </button>

          <button
            className="secondary-tool"
            disabled={!canRedo || historyBusy}
            onClick={redo}
            title="Redo (Ctrl+Shift+Z)"
          >
            ↷ Redo
          </button>

          <button
            className="secondary-tool clear-tool"
            disabled={
              strokeCount === 0 ||
              historyBusy
            }
            onClick={clearBoard}
          >
            Clear
          </button>
        </div>
      </div>

      {historyOpen && (
        <section className="version-history">
          <div className="version-history-header">
            <strong>Version history</strong>

            <button
              className="secondary-tool"
              disabled={historyBusy}
              onClick={() =>
                void runHistory("list")
              }
            >
              Refresh
            </button>

            <button
              className="secondary-tool"
              disabled={historyBusy}
              onClick={() =>
                setHistoryOpen(false)
              }
            >
              Close
            </button>
          </div>

          <p role="status">
            {historyBusy
              ? "Working…"
              : historyMessage}
          </p>

          {!synced && (
            <p>
              Connect and finish syncing to save
              or restore a version.
            </p>
          )}

          {!historyBusy &&
            snapshots.length === 0 && (
              <p>No versions available.</p>
            )}

          <div className="version-history-list">
            {snapshots.map((snapshot) => (
              <div
                className="version-history-item"
                key={snapshot.id}
              >
                <div>
                  <strong>
                    Version #{snapshot.id}
                  </strong>

                  <small>
                    {new Date(
                      snapshot.created_at
                    ).toLocaleString()}

                    {" · "}

                    {snapshot.size_bytes.toLocaleString()}

                    {" bytes"}
                  </small>
                </div>

                <button
                  className="secondary-tool"
                  disabled={
                    !synced || historyBusy
                  }
                  onClick={() =>
                    void runHistory(
                      "restore",
                      snapshot.id
                    )
                  }
                >
                  Restore
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {saveStatus.includes("Offline") && <div className="sync-banner">Offline: changes saved locally when local storage is available. {pendingCount} queued updates.</div>}
      {saveStatus.includes("syncing") && pendingCount > 0 && <div className="sync-banner">Syncing {pendingCount} queued updates…</div>}
      <div className="design-workspace">
        <aside className="design-sidebar">
          <div className="page-heading"><h3>Pages</h3><button className="secondary-tool" onClick={()=>void addPage()}>+</button></div>
          {pages.map(p=><button key={p.id} className={`page-choice ${page===p.id?"layer-active":""}`} onClick={()=>switchPage(p.id)}>{p.name}</button>)}
          <h3>Layers</h3>
          {layers.length === 0 && <p>No objects yet.</p>}
          {layers.map((stroke, index) => ({stroke,index})).reverse().map(({stroke,index}) => (
            <div key={stroke.id || index} className={`layer-row ${selected && sameStroke(selected,stroke) ? "layer-active" : ""}`}>
              <button onClick={() => selectLayer(stroke)}>{stroke.hidden ? "◌" : "◉"} {stroke.name || `${stroke.kind || "pen"} ${index+1}`}</button>
              <button title="Rename layer" onClick={async () => {selectLayer(stroke); const name = await ask("Layer name",stroke.name || stroke.kind || "Pen"); if(name?.trim()) replaceSelected({name:name.trim().slice(0,100)});}}>✎</button>
              <button title={stroke.locked?"Unlock layer":"Lock layer"} onClick={()=>{selectLayer(stroke);replaceSelected({locked:!stroke.locked});}}>{stroke.locked?"🔒":"🔓"}</button>
              <button title="Bring forward" onClick={()=>reorder(stroke,1)}>↑</button><button title="Send backward" onClick={()=>reorder(stroke,-1)}>↓</button>
              <button title="Toggle visibility" onClick={() => {selectLayer(stroke); replaceSelected({hidden:!stroke.hidden});}}>◉</button>
            </div>
          ))}
        </aside>
      <div className="board-work-area">
        <div className="board-paper">
          <canvas
            ref={canvasRef}
            tabIndex={0}
            aria-label="Collaborative whiteboard canvas"
            className={`drawing-canvas using-${tool}`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onPointerLeave={handlePointerLeave}
            onDoubleClick={() => {
              if (tool === "select") {
                editSelectedText();
              }
            }}
          />

          {(page === "main" && zoom === 1 && viewRef.current.x === 0 && viewRef.current.y === 0 ? remoteCursors : []).map((cursor) => {
            if (
              cursor.x === null ||
              cursor.y === null
            ) return null;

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
                  style={{
                    backgroundColor: cursor.color,
                  }}
                >
                  {cursor.name}
                </span>
              </div>
            );
          })}

          {strokeCount === 0 && (
            <div className="canvas-empty-hint">
              <span>✳</span>

              <strong>
                A blank canvas, full of possibilities.
              </strong>

              <p>
                Select a tool and start creating
                anywhere.
              </p>
            </div>
          )}

          <div className="board-status">
            <span>
              <i /> {strokeCount}{" "}

              {strokeCount === 1
                ? "object"
                : "objects"}
            </span>

            <div className="zoom-controls"><button onClick={()=>changeView({...viewRef.current,zoom:Math.max(.25,zoom/1.25)})}>−</button><button title="Reset view" onClick={()=>changeView({x:0,y:0,zoom:1})}>{Math.round(zoom*100)}%</button><button onClick={()=>changeView({...viewRef.current,zoom:Math.min(4,zoom*1.25)})}>+</button></div>
          </div>
        </div>
      </div>
      <aside className="design-sidebar design-properties">
        <h3>Design</h3>
        {selected && bounds ? <>
          <p>{selected.name || selected.kind || "Pen"}</p>
          <h4>Position &amp; size</h4>
          <div className="property-grid">
            {(["x","y","w","h"] as const).map(axis => {
              const value = axis === "x" ? bounds.left : axis === "y" ? bounds.top : axis === "w" ? bounds.right-bounds.left : bounds.bottom-bounds.top;
              return <label key={axis}>{axis.toUpperCase()}<input key={`${axis}-${value}`} type="number" defaultValue={Math.round(value)} onBlur={e => {const n=Number(e.target.value); if(!Number.isFinite(n)) return; if(axis === "w" || axis === "h") resizeSelected(axis === "w" ? "x" : "y",n); else replaceSelected({points:moveStroke(selected,axis === "x" ? n-bounds.left : 0,axis === "y" ? n-bounds.top : 0).points});}} onKeyDown={e => {if(e.key === "Enter") e.currentTarget.blur();}} /></label>;
            })}
          </div>
          <h4>Fill</h4><input type="color" value={selected.fill || "#fbe9a6"} onChange={e=>replaceSelected({fill:e.target.value})}/><button className="secondary-tool" onClick={()=>replaceSelected({fill:""})}>Reset fill</button>
          <h4>Stroke</h4><input type="color" value={selected.color} onChange={e=>replaceSelected({color:e.target.value})}/>
          <label>Width <input type="number" min={1} max={50} value={selected.width} onChange={e=>replaceSelected({width:Math.max(1,Math.min(50,Number(e.target.value)))})}/></label>
          <h4>Opacity</h4><input type="range" min={0} max={100} value={Math.round((selected.opacity ?? 1)*100)} onChange={e=>replaceSelected({opacity:Number(e.target.value)/100})}/>
          {(selected.kind === "text" || selected.kind === "sticky") && <button className="secondary-tool" onClick={editSelectedText}>Edit text</button>}
        </> : <p>Select an object to edit its properties.</p>}
      </aside>
      </div>
      {dialog && <div className="cb-modal-backdrop" onPointerDown={e => { if(e.target === e.currentTarget) closeDialog(null); }}>
        <form className="cb-modal" role="dialog" aria-modal="true" aria-labelledby="cb-dialog-title" onKeyDown={e => { e.stopPropagation(); if(e.key === "Escape") { e.preventDefault(); closeDialog(null); } }} onSubmit={e => { e.preventDefault(); closeDialog(dialog.mode === "input" ? dialogValue : "ok"); }}>
          <div className="cb-modal-heading"><h2 id="cb-dialog-title">{dialog.title}</h2><button type="button" aria-label="Close dialog" onClick={() => closeDialog(null)}>×</button></div>
          {dialog.mode === "input" && <textarea autoFocus aria-label={dialog.title} value={dialogValue} onChange={e => setDialogValue(e.target.value)} maxLength={1000} placeholder="Type here…" />}
          {dialog.mode === "share" && <><p>Anyone with this link can join your board.</p><input autoFocus readOnly aria-label="Invitation link" value={dialog.initial} onFocus={e => e.target.select()} /></>}
          <div className="cb-modal-actions">
            <button type="button" onClick={() => closeDialog(null)}>{dialog.mode === "notice" || dialog.mode === "share" ? "Close" : "Cancel"}</button>
            {dialog.mode === "share" ? <button type="button" className="cb-primary" onClick={async () => {try {await navigator.clipboard.writeText(dialog.initial); setCopied(true); setShareCopied(true); window.setTimeout(() => setShareCopied(false), 2000);} catch {setCopied(false);}}}>{copied ? "Copied ✓" : "Copy link"}</button> : dialog.mode !== "notice" && <button autoFocus={dialog.mode === "confirm"} className={dialog.mode === "confirm" ? "cb-danger" : "cb-primary"} type="submit" disabled={dialog.mode === "input" && !dialogValue.trim()}>{dialog.mode === "confirm" ? "Confirm" : "Save"}</button>}
          </div>
        </form>
      </div>}
    </main>
  );
}

export default Whiteboard;
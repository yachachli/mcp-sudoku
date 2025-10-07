import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

// ---------- types & host bridge ----------
type Grid = number[]; // length 81, 0 = empty
type ToolOutput = {
  boardId?: string;
  difficulty?: "easy" | "medium" | "hard" | "evil";
  puzzle?: Grid;
  current?: Grid;
  createdAt?: string;
  status?: "playing" | "complete" | "conflict";
  message?: string;
};
type Notes = (number[])[]; // per-cell list of candidate numbers (1..9)

const oai = (window as any).openai || {};
function useToolData() {
  const toolOutput = (oai?.toolOutput ?? {}) as ToolOutput;
  const widgetState = (oai?.widgetState ?? null) as any;
  return (widgetState || toolOutput) as ToolOutput & { notes?: Notes; startedAt?: number; elapsed?: number; notesMode?: boolean };
}

// ---------- sudoku helpers (client-side only) ----------
const row = (i: number) => Math.floor(i / 9);
const col = (i: number) => i % 9;
const rowIdxs = (r: number) => Array.from({ length: 9 }, (_, k) => r * 9 + k);
const colIdxs = (c: number) => Array.from({ length: 9 }, (_, k) => k * 9 + c);
const boxIdxs = (r: number, c: number) => {
  const r0 = Math.floor(r / 3) * 3, c0 = Math.floor(c / 3) * 3;
  return Array.from({ length: 9 }, (_, k) => (r0 + Math.floor(k / 3)) * 9 + (c0 + (k % 3)));
};

// Compute conflict set *without* knowing the solution by checking duplicates in
// row/col/box for any nonzero entries.
function computeConflicts(current: Grid): Set<number> {
  const bad = new Set<number>();
  // rows
  for (let r = 0; r < 9; r++) {
    const idxs = rowIdxs(r);
    const seen = new Map<number, number[]>();
    for (const i of idxs) {
      const v = current[i];
      if (v === 0) continue;
      const arr = seen.get(v) || [];
      arr.push(i);
      seen.set(v, arr);
    }
    for (const arr of seen.values()) if (arr.length > 1) arr.forEach(i => bad.add(i));
  }
  // cols
  for (let c = 0; c < 9; c++) {
    const idxs = colIdxs(c);
    const seen = new Map<number, number[]>();
    for (const i of idxs) {
      const v = current[i];
      if (v === 0) continue;
      const arr = seen.get(v) || [];
      arr.push(i);
      seen.set(v, arr);
    }
    for (const arr of seen.values()) if (arr.length > 1) arr.forEach(i => bad.add(i));
  }
  // boxes
  for (let br = 0; br < 3; br++) for (let bc = 0; bc < 3; bc++) {
    const idxs = boxIdxs(br * 3, bc * 3);
    const seen = new Map<number, number[]>();
    for (const i of idxs) {
      const v = current[i];
      if (v === 0) continue;
      const arr = seen.get(v) || [];
      arr.push(i);
      seen.set(v, arr);
    }
    for (const arr of seen.values()) if (arr.length > 1) arr.forEach(i => bad.add(i));
  }
  return bad;
}

function formatTime(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

// ---------- UI ----------
function Cell({
  i, value, clue, selected, notes, conflict, onSelect
}: {
  i: number; value: number; clue: boolean; selected: boolean;
  notes: number[]; conflict: boolean; onSelect: (index: number) => void;
}) {
  const thickRight = (i % 3 === 2) ? "2px solid #999" : "1px solid #ddd";
  const thickBottom = (Math.floor(i / 9) % 3 === 2) ? "2px solid #999" : "1px solid #ddd";
  const bg = clue ? "#f7f7f7" : (selected ? "#e8f0ff" : conflict ? "#ffecec" : "white");
  return (
    <button
      onClick={() => onSelect(i)}
      disabled={clue}
      style={{
        width: 40, height: 40,
        borderRight: thickRight, borderBottom: thickBottom,
        borderTop: "1px solid #ddd", borderLeft: "1px solid #ddd",
        background: bg, borderRadius: 6,
        fontSize: 16, fontWeight: clue ? 700 : 500,
        cursor: clue ? "not-allowed" : "pointer",
        padding: 0, position: "relative",
      }}
      aria-label={`r${Math.floor(i/9)+1} c${(i%9)+1}`}
    >
      {value !== 0 ? (
        value
      ) : notes.length ? (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, 1fr)",
            gridTemplateRows: "repeat(3, 1fr)",
            fontSize: 9, lineHeight: "12px", width: "100%", height: "100%"
          }}
        >
          {Array.from({ length: 9 }, (_, k) => k + 1).map(n => (
            <div key={n} style={{ opacity: notes.includes(n) ? 1 : 0.15, textAlign: "center" }}>{n}</div>
          ))}
        </div>
      ) : null}
    </button>
  );
}

function Keypad({ onPick, notesMode }: { onPick: (n: number) => void; notesMode: boolean }) {
  const keys = [1,2,3,4,5,6,7,8,9,0];
  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
      {keys.map((n) => (
        <button
          key={n}
          onClick={() => onPick(n)}
          style={{
            width: 34, height: 34, border: "1px solid #ccc", borderRadius: 8,
            background: notesMode ? (n===0 ? "white" : "#fff9e6") : "white"
          }}
          aria-label={n === 0 ? (notesMode ? "Clear notes" : "Clear") : (notesMode ? `Toggle note ${n}` : `Place ${n}`)}
          title={n === 0 ? (notesMode ? "Clear notes" : "Clear") : (notesMode ? `Toggle note ${n}` : `Place ${n}`)}
        >
          {n === 0 ? "⌫" : n}
        </button>
      ))}
    </div>
  );
}

function App() {
  const initial = useToolData();
  const [boardId, setBoardId] = useState(initial.boardId || "");
  const [puzzle, setPuzzle] = useState<Grid>(initial.puzzle || Array(81).fill(0));
  const [current, setCurrent] = useState<Grid>(initial.current || (initial.puzzle || Array(81).fill(0)).slice());
  const [status, setStatus] = useState<ToolOutput["status"]>(initial.status || "playing");
  const [msg, setMsg] = useState(initial.message || "");
  const [selected, setSelected] = useState<number | null>(null);

  // notes + timer state (persisted via widgetState)
  const [notesMode, setNotesMode] = useState<boolean>(Boolean((initial as any).notesMode));
  const [notes, setNotes] = useState<Notes>(() => {
    const n = (initial as any)?.notes as Notes | undefined;
    return n && n.length === 81 ? n : Array.from({ length: 81 }, () => []);
  });

  const nowRef = useRef<number>(Date.now());
  const [startedAt, setStartedAt] = useState<number>(() => (initial as any)?.startedAt || Date.now());
  const [elapsed, setElapsed] = useState<number>((initial as any)?.elapsed || 0);
  const tickRef = useRef<number | null>(null);

  // start timer on first move if not already started
  useEffect(() => {
    // if there are any nonzero entries not in the original puzzle, consider started
    const progress = current.some((v, i) => v !== 0 && puzzle[i] === 0);
    if (progress && !tickRef.current) {
      // ensure startedAt exists
      if (!startedAt) setStartedAt(Date.now());
      const base = Date.now();
      tickRef.current = window.setInterval(() => {
        setElapsed(prev => {
          const t = (startedAt || base);
          return Date.now() - t;
        });
      }, 500);
    }
    return () => { /* keep running while component mounted */ };
  }, [current, puzzle, startedAt]);

  // stop timer on complete
  useEffect(() => {
    if (status === "complete" && tickRef.current) {
      window.clearInterval(tickRef.current);
      tickRef.current = null;
    }
  }, [status]);

  // persist lightweight UI state to the host so it restores on refresh
  useEffect(() => {
    oai?.setWidgetState?.({
      __v: 2,
      boardId, puzzle, current, status,
      // serialize notes (array of arrays)
      notes,
      notesMode,
      startedAt,
      elapsed
    });
  }, [boardId, puzzle, current, status, notes, notesMode, startedAt, elapsed]);

  // conflicts recompute as user plays
  const conflicts = useMemo(() => computeConflicts(current), [current]);

  async function placeOrNote(n: number) {
    if (selected == null || !boardId) return;
    const isClue = puzzle[selected] !== 0;
    if (isClue) return;

    if (notesMode && n !== 0) {
      // toggle note
      setNotes(prev => {
        const next = prev.map(arr => arr.slice());
        const arr = next[selected];
        const idx = arr.indexOf(n);
        if (idx >= 0) arr.splice(idx, 1);
        else arr.push(n);
        arr.sort((a,b)=>a-b);
        return next;
      });
      return;
    }

    if (notesMode && n === 0) {
      // clear notes in selected cell
      setNotes(prev => {
        const next = prev.map(arr => arr.slice());
        next[selected] = [];
        return next;
      });
      return;
    }

    // normal move: call tool
    const res = await oai?.callTool?.("make_move", { boardId, cellIndex: selected, value: n });
    const sc = res?.structuredContent || {};
    if (Array.isArray(sc.current)) {
      setCurrent(sc.current);
      // if a value was placed (n != 0), clear notes in that cell
      if (n !== 0) {
        setNotes(prev => {
          const next = prev.map(arr => arr.slice());
          next[selected] = [];
          return next;
        });
      }
    }
    if (sc.status) setStatus(sc.status);
    if (sc.status === "conflict") setMsg("That number conflicts.");
    else if (sc.status === "complete") setMsg("🎉 Completed!");
    else setMsg("");
  }

  const header = useMemo(() => {
    const diff = initial.difficulty || "easy";
    const title = initial.message || `New ${diff} game`;
    return title;
  }, [initial]);

  return (
    <div style={{ fontFamily: "system-ui, Segoe UI, Roboto, Helvetica, Arial, sans-serif", color: "#111" }}>
      {/* top bar */}
      <div style={{ marginBottom: 8, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ fontWeight: 600 }}>{header}</div>
        <div style={{ fontSize: 12, color: "#666" }}>
          {status === "complete" ? "Solved" : "Tap a cell, then a number. Toggle Notes to pencil candidates."}
        </div>
        <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          <div style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600 }} aria-live="polite" title="Elapsed time">
            ⏱ {formatTime(elapsed)}
          </div>
          <button
            style={{
              border: "1px solid #ddd", borderRadius: 999, padding: "6px 10px",
              background: notesMode ? "#fff4cc" : "white"
            }}
            onClick={() => setNotesMode(v => !v)}
            aria-pressed={notesMode}
          >
            {notesMode ? "Notes: On" : "Notes: Off"}
          </button>
          <button
            style={{ border: "1px solid #ddd", borderRadius: 999, padding: "6px 10px", background: "white" }}
            onClick={() => oai?.requestDisplayMode?.({ mode: "fullscreen" })}
            title="Fullscreen"
          >
            Fullscreen
          </button>
        </div>
      </div>

      {/* board */}
      <div style={{
        display: "grid",
        gridTemplateColumns: "repeat(9, 40px)",
        gap: 2, border: "2px solid #999", padding: 6, borderRadius: 12
      }}>
        {current.map((v, i) => (
          <Cell
            key={i}
            i={i}
            value={v}
            clue={puzzle[i] !== 0}
            selected={selected === i}
            notes={notes[i] || []}
            conflict={conflicts.has(i)}
            onSelect={setSelected}
          />
        ))}
      </div>

      {/* keypad */}
      <Keypad onPick={placeOrNote} notesMode={notesMode} />

      {/* status */}
      <div style={{ marginTop: 8, fontSize: 12, color: status === "conflict" ? "#b00020" : "#666" }}>
        {status === "conflict" ? "There’s a duplicate in the row/column/box." : msg}
      </div>
    </div>
  );
}

createRoot(document.getElementById("sudoku-root")!).render(<App />);

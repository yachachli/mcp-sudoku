#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readFileSync } from "fs";
import { customAlphabet } from "nanoid";
import { resolve } from "path";

// ---------- Types & helpers ----------
type Cell = number; // 0..9, where 0 = empty
type Grid = Cell[]; // 81 cells

type Difficulty = "easy" | "medium" | "hard" | "evil";
type BoardState = {
  id: string;
  difficulty: Difficulty;
  puzzle: Grid;
  solution: Grid;
  current: Grid;
  createdAt: string;
};

const nanoid = customAlphabet("abcdefghijkmnopqrstuvwxyz23456789", 8);
const BOARDS = new Map<string, BoardState>();

const row = (i: number) => Math.floor(i / 9);
const col = (i: number) => i % 9;

function isSafe(g: Grid, idx: number, n: number): boolean {
  const r = row(idx), c = col(idx);
  for (let k = 0; k < 9; k++) {
    if (g[r * 9 + k] === n || g[k * 9 + c] === n) return false;
  }
  const r0 = Math.floor(r / 3) * 3, c0 = Math.floor(c / 3) * 3;
  for (let rr = 0; rr < 3; rr++) for (let cc = 0; cc < 3; cc++) {
    if (g[(r0 + rr) * 9 + (c0 + cc)] === n) return false;
  }
  return true;
}

function shuffle<T>(a: T[]): T[] { for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; }

function solve(grid: Grid): boolean {
  const idx = grid.indexOf(0);
  if (idx === -1) return true;
  for (const n of shuffle([1,2,3,4,5,6,7,8,9])) {
    if (isSafe(grid, idx, n)) {
      grid[idx] = n;
      if (solve(grid)) return true;
      grid[idx] = 0;
    }
  }
  return false;
}

function generateFull(): Grid {
  const g = Array<Cell>(81).fill(0);
  // seed diagonal boxes with random numbers to speed solving
  for (const b of [0, 4, 8]) {
    const nums = shuffle([1,2,3,4,5,6,7,8,9]);
    let k = 0;
    const r0 = Math.floor(b / 3) * 3, c0 = (b % 3) * 3;
    for (let rr = 0; rr < 3; rr++) for (let cc = 0; cc < 3; cc++) g[(r0 + rr) * 9 + (c0 + cc)] = nums[k++];
  }
  solve(g);
  return g.slice() as Grid;
}

function uniquenessCheck(puzzle: Grid): boolean {
  // count solutions (stop at 2)
  let count = 0;
  const copy = puzzle.slice();
  function dfs(g: Grid): boolean {
    const idx = g.indexOf(0);
    if (idx === -1) { count++; return count > 1; }
    for (let n = 1; n <= 9; n++) {
      if (isSafe(g, idx, n)) {
        g[idx] = n;
        if (dfs(g)) return true;
        g[idx] = 0;
      }
    }
    return false;
  }
  dfs(copy);
  return count === 1;
}

function holesForDifficulty(d: Difficulty): number {
  switch (d) {
    case "easy": return 40;
    case "medium": return 50;
    case "hard": return 56;
    case "evil": return 60;
  }
}

function makePuzzle(solution: Grid, holes: number): Grid {
  const puzzle = solution.slice() as Grid;
  const order = shuffle([...Array(81).keys()]);
  let removed = 0;
  for (const i of order) {
    const tmp = puzzle[i];
    if (tmp === 0) continue;
    puzzle[i] = 0;
    if (!uniquenessCheck(puzzle)) {
      puzzle[i] = tmp; // revert if non-unique
      continue;
    }
    removed++;
    if (removed >= holes) break;
  }
  return puzzle;
}

// ---------- Server ----------
const server = new McpServer({ name: "sudoku-server", version: "1.0.0" });

// Load compiled widget bundle
const widgetPath = resolve(process.cwd(), "../web/dist/sudoku.js");
const SUDOKU_JS = readFileSync(widgetPath, "utf8");

// Register component template (Skybridge HTML)
server.registerResource(
  "sudoku-widget",
  "ui://widget/sudoku.html",
  {},
  async () => ({
    contents: [
      {
        uri: "ui://widget/sudoku.html",
        mimeType: "text/html+skybridge",
        text: `
<div id="sudoku-root"></div>
<script type="module">${SUDOKU_JS}</script>
        `.trim(),
        _meta: {
          "openai/widgetDescription": "Interactive Sudoku board. Click a cell then choose a number to play.",
          "openai/widgetCSP": { connect_domains: [], resource_domains: [] },
          "openai/widgetPrefersBorder": true
        }
      }
    ]
  })
);

// Tool: Get Sudoku (supports daily seeding)
server.registerTool(
  "get_sudoku",
  {
    title: "Get Sudoku",
    description: "Create a Sudoku board by difficulty, optionally stabilized by date (daily).",
    inputSchema: {
      difficulty: z.enum(["easy","medium","hard","evil"]).default("medium").optional(),
      seedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD for a daily puzzle").optional()
    },
    _meta: {
      "openai/outputTemplate": "ui://widget/sudoku.html",
      "openai/toolInvocation/invoking": "Generating Sudoku…",
      "openai/toolInvocation/invoked": "Sudoku ready!",
      "openai/widgetAccessible": true
    }
  },
  async ({ difficulty = "medium", seedDate }: { difficulty?: Difficulty; seedDate?: string }) => {
    // optional deterministic seeding
    if (seedDate) {
      const s = [...(seedDate + "-" + difficulty)].reduce((a, c) => a + c.charCodeAt(0), 0);
      Math.random = (function(seed: number) {
        return function() { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
      })(s);
    }

    const full = generateFull();
    const puzzle = makePuzzle(full, holesForDifficulty(difficulty));
    const id = `${difficulty}-${seedDate ?? nanoid()}`;
    const state: BoardState = {
      id, difficulty, puzzle, solution: full, current: puzzle.slice(), createdAt: new Date().toISOString()
    };
    BOARDS.set(id, state);

    return {
      structuredContent: {
        boardId: id,
        difficulty,
        puzzle: state.puzzle,
        current: state.current,
        createdAt: state.createdAt,
        message: seedDate ? `Daily ${difficulty} for ${seedDate}` : `New ${difficulty} game`
      },
      content: [{ type: "text", text: "Sudoku generated. Play in the component below." }],
      _meta: { solution: state.solution }
    };
  }
);

// Tool: Make a move (component-initiated)
server.registerTool(
  "make_move",
  {
    title: "Place a number",
    description: "Update a cell; validates against the solution; returns updated board state.",
    inputSchema: {
      boardId: z.string(),
      cellIndex: z.number().int().min(0).max(80),
      value: z.number().int().min(0).max(9)
    },
    _meta: {
      "openai/outputTemplate": "ui://widget/sudoku.html",
      "openai/toolInvocation/invoking": "Checking move…",
      "openai/toolInvocation/invoked": "Move applied.",
      "openai/widgetAccessible": true
    }
  },
  async ({ boardId, cellIndex, value }: { boardId: string; cellIndex: number; value: number }) => {
    const state = BOARDS.get(boardId);
    if (!state) {
      return { structuredContent: { error: "Board not found" }, content: [{ type: "text", text: "Board not found." }] };
    }
    if (state.puzzle[cellIndex] !== 0) {
      return {
        structuredContent: { boardId, puzzle: state.puzzle, current: state.current, status: "playing", message: "Cannot change a clue." },
        content: []
      };
    }

    state.current[cellIndex] = value;

    let status: "playing" | "complete" | "conflict" = "playing";
    if (value !== 0 && value !== state.solution[cellIndex]) {
      status = "conflict";
    } else if (state.current.every((v, i) => v === state.solution[i])) {
      status = "complete";
    }

    return {
      structuredContent: {
        boardId,
        difficulty: state.difficulty,
        puzzle: state.puzzle,
        current: state.current,
        status
      },
      content: status === "complete" ? [{ type: "text", text: "🎉 Solved! Nice work." }] : [],
      _meta: { solution: state.solution }
    };
  }
);

// Start over stdio (works great with MCP Inspector).
// For ChatGPT Apps you’ll expose an HTTPS endpoint (e.g., via a small bridge or your hosting stack).
const transport = new StdioServerTransport();
server.connect(transport);

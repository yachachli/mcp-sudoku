#!/usr/bin/env node
import express, { Request, Response } from "express";
import cors from "cors";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { readFileSync } from "fs";
import { resolve } from "path";
import { customAlphabet } from "nanoid";

type Cell = number;
type Grid = Cell[];
type Difficulty = "easy" | "medium" | "hard" | "evil";
type BoardState = { id: string; difficulty: Difficulty; puzzle: Grid; solution: Grid; current: Grid; createdAt: string; };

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
function shuffle<T>(a: T[]): T[] { for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; const tmp = a[i]; a[i] = a[j]; a[j] = tmp as T; } return a; }
function solve(grid: Grid): boolean {
  const idx = grid.indexOf(0);
  if (idx === -1) return true;
  for (const n of shuffle([1,2,3,4,5,6,7,8,9])) {
    if (isSafe(grid, idx, n)) { grid[idx] = n; if (solve(grid)) return true; grid[idx] = 0; }
  }
  return false;
}
function generateFull(): Grid { const g = Array<Cell>(81).fill(0); for (const b of [0,4,8]) { const nums = shuffle([1,2,3,4,5,6,7,8,9]); let k = 0; const r0 = Math.floor(b/3)*3, c0=(b%3)*3; for (let rr=0; rr<3; rr++) for (let cc=0; cc<3; cc++) g[(r0+rr)*9+(c0+cc)] = nums[k++]; } solve(g); return g.slice() as Grid; }
function uniquenessCheck(puzzle: Grid): boolean { let count = 0; const copy = puzzle.slice(); function dfs(g: Grid): boolean { const idx = g.indexOf(0); if (idx === -1) { count++; return count > 1; } for (let n = 1; n <= 9; n++) { if (isSafe(g, idx, n)) { g[idx] = n; if (dfs(g)) return true; g[idx] = 0; } } return false; } dfs(copy); return count === 1; }
function holesForDifficulty(d: Difficulty): number { switch (d) { case "easy": return 40; case "medium": return 50; case "hard": return 56; case "evil": return 60; } }
function makePuzzle(solution: Grid, holes: number): Grid { const puzzle = solution.slice() as Grid; const order = shuffle([...Array(81).keys()]); let removed = 0; for (const i of order) { const tmp = puzzle[i]; if (tmp === 0) continue; puzzle[i] = 0; if (!uniquenessCheck(puzzle)) { puzzle[i] = tmp; continue; } removed++; if (removed >= holes) break; } return puzzle; }

function createServer(): McpServer {
  const server = new McpServer({ name: "sudoku-server", version: "1.0.0" });
  const widgetPath = resolve(process.cwd(), "../web/dist/sudoku.js");
  const SUDOKU_JS = readFileSync(widgetPath, "utf8");
  server.registerResource(
    "sudoku-widget",
    "ui://widget/sudoku.html",
    {},
    async () => ({
      contents: [
        { uri: "ui://widget/sudoku.html", mimeType: "text/html+skybridge", text: `\n<div id="sudoku-root"></div>\n<script type="module">${SUDOKU_JS}</script>\n`.trim(), _meta: { "openai/widgetDescription": "Interactive Sudoku board. Click a cell then choose a number to play.", "openai/widgetCSP": { connect_domains: [], resource_domains: [] }, "openai/widgetPrefersBorder": true } }
      ]
    })
  );
  server.registerTool(
    "get_sudoku",
    {
      title: "Get Sudoku",
      description: "Create a Sudoku board by difficulty, optionally stabilized by date (daily).",
      inputSchema: { difficulty: z.enum(["easy","medium","hard","evil"]).default("medium").optional(), seedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD for a daily puzzle").optional() },
      _meta: { "openai/outputTemplate": "ui://widget/sudoku.html", "openai/toolInvocation/invoking": "Generating Sudoku…", "openai/toolInvocation/invoked": "Sudoku ready!", "openai/widgetAccessible": true }
    },
    async ({ difficulty = "medium", seedDate }: { difficulty?: Difficulty; seedDate?: string }) => {
      if (seedDate) {
        const s = [...(seedDate + "-" + difficulty)].reduce((a, c) => a + c.charCodeAt(0), 0);
        Math.random = (function(seed: number) { return function() { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; }; })(s);
      }
      const full = generateFull();
      const puzzle = makePuzzle(full, holesForDifficulty(difficulty as Difficulty));
      const id = `${difficulty}-${seedDate ?? nanoid()}`;
      const state: BoardState = { id, difficulty: (difficulty as Difficulty), puzzle, solution: full, current: puzzle.slice(), createdAt: new Date().toISOString() };
      BOARDS.set(id, state);
      return { structuredContent: { boardId: id, difficulty, puzzle: state.puzzle, current: state.current, createdAt: state.createdAt, message: seedDate ? `Daily ${difficulty} for ${seedDate}` : `New ${difficulty} game` }, content: [{ type: "text", text: "Sudoku generated. Play in the component below." }], _meta: { solution: state.solution } };
    }
  );
  server.registerTool(
    "make_move",
    {
      title: "Place a number",
      description: "Update a cell; validates against the solution; returns updated board state.",
      inputSchema: { boardId: z.string(), cellIndex: z.number().int().min(0).max(80), value: z.number().int().min(0).max(9) },
      _meta: { "openai/outputTemplate": "ui://widget/sudoku.html", "openai/toolInvocation/invoking": "Checking move…", "openai/toolInvocation/invoked": "Move applied.", "openai/widgetAccessible": true }
    },
    async ({ boardId, cellIndex, value }: { boardId: string; cellIndex: number; value: number }) => {
      const state = BOARDS.get(boardId);
      if (!state) return { structuredContent: { error: "Board not found" }, content: [{ type: "text", text: "Board not found." }] };
      if (state.puzzle[cellIndex] !== 0) {
        return { structuredContent: { boardId, puzzle: state.puzzle, current: state.current, status: "playing", message: "Cannot change a clue." }, content: [] };
      }
      state.current[cellIndex] = value;
      let status: "playing" | "complete" | "conflict" = "playing";
      if (value !== 0 && value !== state.solution[cellIndex]) status = "conflict";
      else if (state.current.every((v, i) => v === state.solution[i])) status = "complete";
      return { structuredContent: { boardId, difficulty: state.difficulty, puzzle: state.puzzle, current: state.current, status }, content: status === "complete" ? [{ type: "text", text: "🎉 Solved! Nice work." }] : [], _meta: { solution: state.solution } };
    }
  );
  return server;
}

const PORT = process.env.MCP_PORT ? parseInt(process.env.MCP_PORT, 10) : 3000;
const app = express();
app.use(express.json());
app.use(cors({ origin: "*" }));

const transports: Record<string, StreamableHTTPServerTransport> = {};

app.post("/mcp", async (req: Request, res: Response) => {
  const sessionId = req.header("Mcp-Session-Id") || req.header("mcp-session-id") || undefined;
  try {
    let transport: StreamableHTTPServerTransport | undefined;
    if (sessionId && transports[sessionId]) {
      transport = transports[sessionId];
    } else {
      transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), onsessioninitialized: (sid) => { transports[sid] = transport!; } });
      const server = createServer();
      await server.connect(transport);
    }
    await transport.handleRequest(req as any, res as any, req.body);
  } catch (err) {
    console.error("Error handling /mcp:", err);
    if (!res.headersSent) res.status(500).json({ error: "Internal error" });
  }
});

app.get("/mcp", async (req: Request, res: Response) => {
  const sessionId = req.header("Mcp-Session-Id") || req.header("mcp-session-id");
  if (!sessionId || !transports[sessionId]) return res.status(400).send("Missing or invalid session");
  await transports[sessionId].handleRequest(req as any, res as any);
});

app.delete("/mcp", async (req: Request, res: Response) => {
  const sessionId = req.header("Mcp-Session-Id") || req.header("mcp-session-id");
  if (!sessionId || !transports[sessionId]) return res.status(400).send("Missing or invalid session");
  await transports[sessionId].handleRequest(req as any, res as any);
});

app.listen(PORT, () => {
  console.log(`MCP HTTP bridge listening on http://localhost:${PORT}/mcp`);
});



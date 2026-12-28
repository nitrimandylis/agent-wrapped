/**
 * Smallest runnable check: parse real transcripts and assert the numbers are
 * sane, then render every layout to make sure nothing falls off the bottom.
 * Run with `bun run check`.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BLOCKS, monthName } from "./blocks.ts";
import { measureHeight } from "./card.ts";
import { modelCost } from "./ccusage.ts";
import { CANVASES, DETAILS, LAYOUTS, MANIFESTS } from "./layouts.ts";
import { collect, peakHour } from "./parse.ts";
import { quips } from "./quips.ts";
import { score } from "./score.ts";
import { tierFor } from "./themes.ts";

const started = Date.now();
const s = await collect(30);
const elapsed = ((Date.now() - started) / 1000).toFixed(1);

const fmt = (n: number) =>
  n >= 1e9 ? (n / 1e9).toFixed(1) + "B" : n >= 1e6 ? (n / 1e6).toFixed(0) + "M" : String(n);

console.log(`parsed in ${elapsed}s`);
console.log(`window       ${s.since.toISOString().slice(0, 10)} .. ${s.until.toISOString().slice(0, 10)}`);
console.log(`tokens       ${fmt(s.tokens)}`);
console.log(`sessions     ${s.sessions} (${s.interactive} interactive, ${s.headless} headless)`);
console.log(`hours        ${(s.activeMs / 3.6e6).toFixed(0)}h`);
console.log(`active days  ${s.activeDays}/${s.days}`);
console.log(`projects     ${s.projects.length}`);
console.log(`agents       ${s.agentsTotal} spawned, ${s.avgAgents.toFixed(1)} avg/session`);
console.log(`agent types  ${Object.entries(s.agentTypes).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k}:${v}`).join("  ") || "none"}`);
console.log(`peak hour    ${String(peakHour(s.hourly)).padStart(2, "0")}:00`);
console.log(`weekday      ${Math.round((100 * s.weekdayMsgs) / (s.weekdayMsgs + s.weekendMsgs))}%`);
console.log(`titles       ${s.titles.length}`);
console.log(`prompts      ${s.prompts.length}`);
console.log(`models       ${Object.entries(s.models).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${fmt(v)}`).join("  ")}`);

const m = s.mined;
const top = (r: Record<string, number>, n: number) =>
  Object.entries(r).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k}:${v}`).join("  ") || "none";

console.log("");
console.log(`streak       ${m.longestStreak} days`);
console.log(`busiest day  ${m.busiestDay.date} (${m.busiestDay.count} messages)`);
console.log(`longest sesh ${(m.longestSessionMs / 3.6e6).toFixed(1)}h`);
console.log(`after 00:00  ${m.afterMidnight} messages`);
console.log(`tools        ${top(m.tools, 5)}`);
console.log(`bash verbs   ${top(m.bashVerbs, 5)}`);
console.log(`files        ${m.filesTouched} unique paths`);
console.log(`interrupts   ${m.interruptions}`);
console.log(`pushback     ${top(m.pushback, 6)}`);
console.log(`longest ask  ${m.longestPrompt} chars`);
console.log(`top word     "${m.topWord}" x${m.topWordCount}`);

// These are the invariants the card depends on. If any trips, the card lies.
const fail = (msg: string) => {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
};

const userMsgs = s.weekdayMsgs + s.weekendMsgs;

if (s.sessions === 0) fail("no sessions found in window");
if (s.tokens <= 0) fail("no tokens counted");
if (s.activeDays > s.days) fail(`active days ${s.activeDays} exceeds window ${s.days}`);
if (s.avgAgents < 1) fail(`avgAgents ${s.avgAgents} below 1 (every session has at least itself)`);
if (s.hourly.reduce((a, b) => a + b, 0) !== userMsgs) {
  fail("hourly histogram and weekday/weekend split disagree on message count");
}
if (s.activeMs / 3.6e6 > s.days * 24) fail("active hours exceed wall-clock hours in window");
if (s.interactive + s.headless !== s.sessions) {
  fail(`interactive ${s.interactive} + headless ${s.headless} != sessions ${s.sessions}`);
}
if (m.longestStreak > s.activeDays) {
  fail(`streak ${m.longestStreak} exceeds active days ${s.activeDays}`);
}
if (m.afterMidnight > userMsgs) fail(`after-midnight ${m.afterMidnight} exceeds messages ${userMsgs}`);
if (m.busiestDay.count > userMsgs) fail("busiest day exceeds total messages");
if (m.longestSessionMs > s.activeMs) fail("longest session exceeds total active time");

console.log("\nparse invariants hold");

/**
 * Three made-up sessions with known answers. Real transcripts can't catch a
 * miscount, because nobody knows the right number for them. The folder is fixed
 * and overwritten on every run, so there is nothing to clean up.
 */
const root = join(tmpdir(), "agent-wrapped-check");
const firstMinute = Date.now() - 60 * 60 * 1000;
const at = (minute: number) => new Date(firstMinute + minute * 60 * 1000).toISOString();

const said = (minute: number, content: string, extra = {}) => ({
  type: "user",
  timestamp: at(minute),
  entrypoint: "cli",
  message: { content },
  ...extra,
});
const reply = (minute: number, toolId: string) => ({
  type: "assistant",
  timestamp: at(minute),
  requestId: "r1",
  message: {
    id: "m1",
    model: "claude-opus-5-6",
    usage: { input_tokens: 100, output_tokens: 10 },
    content: [{ type: "tool_use", id: toolId, name: "Read", input: {} }],
  },
});
const save = (path: string, entries: object[]) =>
  writeFile(join(root, "project", path), entries.map((e) => JSON.stringify(e)).join("\n"));

await mkdir(join(root, "project", "a", "subagents"), { recursive: true });
await save("a.jsonl", [
  said(0, "typed by you"),
  said(1, "injected text", { isMeta: true }),
  said(2, "summary after compaction", { isCompactSummary: true }),
  reply(3, "t1"), // one reply on two lines: 2 tool calls, tokens counted once
  reply(4, "t2"),
  said(10, "typed again"),
]);
await save("a/subagents/x.jsonl", [said(5, "prompt from Claude to a subagent")]);
await save("b.jsonl", [said(5, "typed in a parallel session"), said(15, "and again")]);
await save("c.jsonl", [said(6, "sent by a script", { entrypoint: "sdk-cli" })]);

const known = await collect(30, root);

const expect = (what: string, got: number, want: number) => {
  if (got !== want) fail(`${what}: got ${got}, expected ${want}`);
};
expect("typed messages", known.weekdayMsgs + known.weekendMsgs, 4);
expect("tool calls", known.mined.tools.Read, 2);
expect("tokens", known.tokens, 110);
expect("interactive sessions", known.interactive, 2);
expect("headless sessions", known.headless, 1);
// Session a runs minutes 0-10 and session b 5-15: 15 minutes, not 20.
expect("active minutes", known.activeMs / 60000, 15);

const usage = {
  modelName: "claude-opus-5-6",
  cost: 0,
  inputTokens: 1e6,
  outputTokens: 1e6,
  cacheReadTokens: 1e6,
  cacheCreationTokens: 2e6,
  cacheCreation1hTokens: 1e6,
};
expect("cost of a model ccusage misses", modelCost(usage) ?? 0, 37.2);
if (modelCost({ ...usage, modelName: "claude-unknown" }) !== null) {
  fail("a model with no price must be reported, not counted as free");
}

if (monthName("2026-09") !== "Sep 2026") fail(`wrong month label: ${monthName("2026-09")}`);

console.log("made-up sessions count correctly");

/**
 * satori clips silently, so a block that doesn't fit just vanishes and the card
 * looks fine. Rendering each combo without a fixed height says what it wanted.
 */
const scored = score(s);
const lines = quips(s, 5);
const base = {
  stats: s,
  scored,
  palette: tierFor(scored.total),
  handle: "check",
  styleName: "Long-Session Specialist",
  // Worst realistic case for wrapping, since a short blurb can only fit better.
  blurb: "ships terminal tools at 2am and calls the resulting mess a design system",
  quips: lines,
  cost: 1204,
  costIsMinimum: true,
  trend: { change: -6, month: "2026-09" },
};

// A first-week user trips none of the interesting thresholds, and an empty quips
// row is a visible hole in every std and full layout.
const thin = { ...s, weekdayMsgs: 4, weekendMsgs: 0, headless: 0, interactive: 3,
  models: { "claude-sonnet-5": 1 }, agentTypes: {},
  mined: { ...s.mined, afterMidnight: 0, interruptions: 0, longestStreak: 1,
    filesTouched: 2, longestPrompt: 40, topWordCount: 1, longestSessionMs: 6e5,
    busiestDay: { date: "2026-08-01", count: 4 }, tools: {}, bashVerbs: {},
    pushback: { no: 0, wrong: 0, actually: 0, still: 0, sorry: 0, again: 0 } } };
if (quips(thin, 3).length === 0) fail("a low-activity user would get an empty quips row");

// A block no manifest names renders nowhere and nobody notices it is missing.
const used = new Set(Object.values(MANIFESTS).flat(2));
const orphans = Object.keys(BLOCKS).filter((name) => !used.has(name));
if (orphans.length > 0) fail(`block(s) in no layout: ${orphans.join(", ")}`);

console.log("");
let overflowed = 0;

for (const layout of LAYOUTS) {
  for (const detail of DETAILS) {
    const wanted = await measureHeight({ ...base, layout, detail });
    const limit = CANVASES[layout].height;
    const ok = wanted <= limit;
    if (!ok) overflowed++;
    console.log(
      `  ${`${layout}/${detail}`.padEnd(14)} ${String(Math.ceil(wanted)).padStart(5)} ${ok ? "<=" : " >"} ${limit}  ${ok ? "ok" : "OVERFLOW"}`,
    );
  }
}

if (overflowed > 0) fail(`${overflowed} layout(s) overflow — drop a block or raise the canvas`);

console.log("\nall 9 layouts fit");

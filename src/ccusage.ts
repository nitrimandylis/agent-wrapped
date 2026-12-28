import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

export type Spend = {
  tokens: number;
  cost: number;
  /** Models we have no price for. When this isn't empty, `cost` is too low. */
  unpriced: string[];
};

/** The fields we read from one model's row in ccusage's daily JSON. */
export type ModelUsage = {
  modelName: string;
  cost: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** All cache writes. The 1-hour ones are included here and listed again below. */
  cacheCreationTokens: number;
  cacheCreation1hTokens?: number;
};

/** US dollars per million tokens. */
type Price = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
};

/**
 * Models too new for ccusage's bundled prices, which report them as $0. Used
 * only while ccusage says $0, so an entry is harmless once ccusage catches up.
 * Source: platform.claude.com/docs/en/about-claude/pricing, 2026-12-28.
 */
const EXTRA_PRICES: Record<string, Price> = {
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2, cacheWrite5m: 5, cacheWrite1h: 8 },
};

/** What a model's tokens cost, or null when its price is unknown. */
export function modelCost(usage: ModelUsage): number | null {
  if (usage.cost > 0) return usage.cost;

  const tokens =
    usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreationTokens;
  if (tokens === 0) return 0;

  const price = EXTRA_PRICES[usage.modelName];
  if (!price) return null;

  const write1h = usage.cacheCreation1hTokens ?? 0;
  const write5m = usage.cacheCreationTokens - write1h;
  const total =
    usage.inputTokens * price.input +
    usage.outputTokens * price.output +
    usage.cacheReadTokens * price.cacheRead +
    write5m * price.cacheWrite5m +
    write1h * price.cacheWrite1h;
  return total / 1e6;
}

/**
 * ccusage owns the model-to-price table, apart from EXTRA_PRICES above. `--offline` uses
 * its bundled pricing, which keeps this tool free of runtime network calls.
 */
export async function spend(windowDays: number): Promise<Spend | null> {
  const since = new Date(Date.now() - windowDays * 864e5)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, "");

  let bin: string;
  try {
    const require = createRequire(import.meta.url);
    const pkg = require.resolve("ccusage/package.json");
    bin = join(pkg, "..", "src", "cli.js");
  } catch {
    return null;
  }

  const json = await new Promise<string>((resolve) => {
    const child = spawn(
      process.execPath,
      [bin, "daily", "--json", "--offline", "--since", since],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.on("error", () => resolve(""));
    child.on("close", () => resolve(out));
  });

  try {
    const parsed = JSON.parse(json);
    let tokens = 0;
    let cost = 0;
    const unpriced = new Set<string>();
    for (const row of parsed.daily ?? []) {
      tokens += row.totalTokens ?? 0;
      for (const usage of row.modelBreakdowns as ModelUsage[]) {
        const dollars = modelCost(usage);
        if (dollars === null) unpriced.add(usage.modelName);
        else cost += dollars;
      }
    }
    return { tokens, cost, unpriced: [...unpriced] };
  } catch {
    return null; // ccusage changed its output shape; fall back to our own count
  }
}

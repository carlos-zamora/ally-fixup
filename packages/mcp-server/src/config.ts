/**
 * Project configuration (§4.12): optional `a11y-fixup.config.json` at the repo
 * root. Every setting has a default; per-run overrides are merged on top and the
 * effective settings are recorded in the run and the report.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export const ConfigSchema = z.object({
  grouping: z
    .object({
      strategy: z.enum(["rule-component", "rule-file"]).default("rule-component"),
      maxFilesPerGroup: z.number().int().min(1).default(5),
      maxChangedLinesPerGroup: z.number().int().min(1).default(150),
    })
    .prefault({}),
  verify: z
    .object({
      mode: z.enum(["auto", "isolated", "integration"]).default("auto"),
      windowsIsolatedMaxGroups: z.number().int().min(0).default(10),
      webVerifyServers: z.number().int().min(1).default(1),
      finalFullScan: z.boolean().default(true),
      /** Time to let a dev server hot-reload after applying a fix, before re-scanning. */
      reloadWaitMs: z.number().int().min(0).default(1500),
    })
    .prefault({}),
  scan: z
    .object({
      wcagLevel: z.enum(["A", "AA", "AAA"]).default("AA"),
      includeBestPractices: z.boolean().default(true),
      screenshots: z.boolean().default(false),
      browser: z.enum(["chromium", "firefox", "webkit"]).default("chromium"),
    })
    .prefault({}),
  locate: z
    .object({
      /** Below this, the orchestrator asks the fixer to confirm the mapping by reading code. */
      minConfidence: z.number().min(0).max(1).default(0.6),
    })
    .prefault({}),
  checks: z
    .object({
      /** Override detected commands, e.g. { "test": "npm run test:unit" }. Empty string disables a check. */
      commands: z.record(z.string(), z.string()).default({}),
      timeoutMs: z.number().int().min(1000).default(600_000),
    })
    .prefault({}),
  windowsSidecarPath: z.string().nullable().default(null),
});

export type Config = z.infer<typeof ConfigSchema>;
export type ConfigOverrides = DeepPartial<Config>;
type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

export const CONFIG_FILE = "a11y-fixup.config.json";

/** Removes // and /* *\/ comments outside strings so the file can be JSONC. */
export function stripJsonComments(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const next = text[i + 1];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += next ?? "";
        i++;
      } else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += c;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

function deepMerge<T>(base: T, over: unknown): T {
  if (over === undefined || over === null || typeof over !== "object" || Array.isArray(over)) {
    return (over === undefined ? base : (over as T));
  }
  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    const b = result[k];
    result[k] = b && typeof b === "object" && !Array.isArray(b) ? deepMerge(b, v) : v;
  }
  return result as T;
}

export async function loadConfig(root: string, overrides?: ConfigOverrides): Promise<Config> {
  let fileConfig: unknown = {};
  try {
    const text = await readFile(path.join(root, CONFIG_FILE), "utf8");
    fileConfig = JSON.parse(stripJsonComments(text));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(`Could not read ${CONFIG_FILE}: ${(err as Error).message}`);
    }
  }
  return ConfigSchema.parse(deepMerge(fileConfig, overrides ?? {}));
}

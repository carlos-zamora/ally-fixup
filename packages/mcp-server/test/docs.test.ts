/**
 * README.md, CLAUDE.md and .wt.json must describe the repository as it is: every
 * command they mention exists, every path they name exists, and every root npm
 * script has a Windows Terminal snippet.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const scripts = Object.keys(JSON.parse(read("package.json")).scripts as Record<string, string>);
const readme = read("README.md");
const claude = read("CLAUDE.md");
const wt = JSON.parse(read(".wt.json")) as { $version: string; snippets: { name: string; description: string; input: string }[] };

/** Drops ```jsonc blocks: they show settings for the user's project, not ours. */
const withoutConfigExamples = (md: string) => md.replace(/```jsonc[\s\S]*?```/g, "");
const npmRuns = (text: string) => [...text.matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]!);
const runsScript = (text: string, s: string) =>
  new RegExp(`npm run ${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w:-])`).test(text) || (s === "test" && /\bnpm test\b/.test(text));

/** Places a bare file name in CLAUDE.md's Layout may be relative to. */
const BASES = ["", "packages/mcp-server/src", "packages/mcp-server/src/pipeline", "packages/engine-web/src", "packages/engine-windows/src", "agents-src"];
const existsSomewhere = (p: string) => BASES.some((b) => existsSync(path.join(ROOT, b, p)));
const looksLikePath = (t: string) => !/[<>{}*()\s]/.test(t) && !t.startsWith("@") && (t.includes("/") || /\.(ts|mjs|md|cs|json)$/.test(t));

describe("docs and snippets", () => {
  it("only mention npm scripts that exist", () => {
    const mentioned = [...npmRuns(withoutConfigExamples(readme)), ...npmRuns(claude), ...wt.snippets.flatMap((s) => npmRuns(s.input))];
    expect(mentioned.length).toBeGreaterThan(0);
    expect(mentioned.filter((s) => !scripts.includes(s))).toEqual([]);
  });

  it("give every root npm script a .wt.json snippet", () => {
    expect(scripts.filter((s) => !wt.snippets.some((snip) => runsScript(snip.input, s)))).toEqual([]);
  });

  it("keep .wt.json well-formed", () => {
    expect(wt.$version).toBe("1.0.0");
    for (const s of wt.snippets) {
      expect(s.name).toMatch(/^a11y-fixup: \S/);
      expect(typeof s.description).toBe("string");
      expect(s.description.length).toBeGreaterThan(0);
      expect(typeof s.input).toBe("string");
    }
    expect(new Set(wt.snippets.map((s) => s.name)).size).toBe(wt.snippets.length);
  });

  it("name only paths that exist in CLAUDE.md's Layout", () => {
    const layout = claude.split(/^## Layout$/m)[1]!.split(/^## /m)[0]!;
    const paths = [...layout.matchAll(/`([^`]+)`/g)].map((m) => m[1]!).filter(looksLikePath);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((p) => !existsSomewhere(p))).toEqual([]);
  });

  it("name only paths that exist in the README's path table and links", () => {
    const pathTable = readme.split(/^\| Path \| What \|$/m)[1]!.split(/\n\n/)[0]!;
    const table = [...pathTable.matchAll(/^\| (`[^|]+`) \|/gm)].flatMap((m) => [...m[1]!.matchAll(/`([^`]+)`/g)].map((x) => x[1]!));
    const links = [...readme.matchAll(/\]\(([^)#]+)(#[^)]*)?\)/g)].map((m) => m[1]!).filter((l) => !/^[a-z]+:/i.test(l));
    expect(table.length).toBeGreaterThan(0);
    expect([...table, ...links].filter((p) => !existsSync(path.join(ROOT, p)))).toEqual([]);
  });

  it("name only paths that exist in .wt.json (build outputs: their package)", () => {
    const paths = wt.snippets.flatMap((s) => [...s.input.matchAll(/(?:^|\s)(\.?\/?[\w.-]+\/[\w./-]*)/g)].map((m) => m[1]!)).filter(looksLikePath);
    const missing = paths
      .map((p) => p.replace(/^\.\//, "").replace(/\/(bin|dist)\/.*$/, ""))
      .filter((p) => !existsSync(path.join(ROOT, p)));
    expect(missing).toEqual([]);
  });
});

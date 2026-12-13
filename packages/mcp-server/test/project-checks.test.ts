/**
 * run_project_checks in a fix worktree: failures that also happen on the base are
 * pre-existing and do not block, new failures do, and nothing a check leaves
 * behind (build output, formatter edits) can end up in the fix commit.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FixGroup } from "../src/model.js";
import { startRun } from "../src/pipeline/context.js";
import { cleanupRunTool, gitCommitFixTool, prepareFixWorktreeTool } from "../src/pipeline/fix.js";
import { runProjectChecksTool } from "../src/pipeline/verify.js";
import { changedPaths } from "../src/git.js";
import { loadRun, updateRun } from "../src/runStore.js";
import { git, removeRepo, tempRepo } from "./helpers.js";

const node = JSON.stringify(process.execPath); // quoted for the shell
const files = {
  "index.html": "<!doctype html>\n<html>\n<body><button></button></body>\n</html>\n",
  "README.md": "# app\n",
  // build: writes output that the project does not ignore
  "build.mjs": 'import { mkdirSync, writeFileSync } from "node:fs"; mkdirSync("dist", { recursive: true }); writeFileSync("dist/out.js", "built");\n',
  // format: rewrites a tracked file
  "format.mjs": 'import { writeFileSync } from "node:fs"; writeFileSync("README.md", "# app (formatted)\\n");\n',
  // lint: broken on the base already
  "lint.mjs": 'console.error("12 problems"); process.exit(1);\n',
  // test: fails only when the page says BROKEN
  "test.mjs": 'import { readFileSync } from "node:fs"; process.exit(readFileSync("index.html", "utf8").includes("BROKEN") ? 1 : 0);\n',
  "a11y-fixup.config.json": JSON.stringify({ checks: { commands: { build: `${node} build.mjs`, format: `${node} format.mjs`, lint: `${node} lint.mjs`, test: `${node} test.mjs` } } }, null, 2),
};

function group(id: string): FixGroup {
  return { id, ruleId: "button-name", ruleIds: ["button-name"], tool: "axe-core", component: "index.html", files: ["index.html"], findingIds: [], class: "auto", wcag: ["4.1.2"], mappingConfidence: 0.9 };
}

describe("run_project_checks", () => {
  let root: string;
  let runId: string;

  beforeAll(async () => {
    root = tempRepo(files);
    runId = (await startRun({ root })).run.id;
    await updateRun(root, runId, (r) => {
      r.groups = [group("FG-01"), group("FG-02")];
      r.groupState = { "FG-01": { notes: [] }, "FG-02": { notes: [] } };
    });
  });
  afterAll(async () => {
    await cleanupRunTool({ root, runId });
    removeRepo(root);
  });

  it("marks failures that also happen on the base as pre-existing, and cleans up after the checks", async () => {
    const prep = await prepareFixWorktreeTool({ root, runId, groupId: "FG-01" });
    writeFileSync(path.join(prep.worktree, "index.html"), files["index.html"].replace("<button></button>", '<button aria-label="Open cart"></button>'));

    const res = await runProjectChecksTool({ root, runId, groupId: "FG-01" });
    const byName = Object.fromEntries(res.results.map((r) => [r.name, r]));
    expect(byName.build).toMatchObject({ passed: true });
    expect(byName.format).toMatchObject({ passed: true });
    expect(byName.lint).toMatchObject({ passed: false, preExisting: true });
    expect(byName.test).toMatchObject({ passed: true });
    expect(res.passed).toBe(true);

    expect(res.cleanedUp?.sort()).toEqual(["README.md", "dist/out.js"]);
    expect([...(await changedPaths(prep.worktree)).keys()]).toEqual(["index.html"]);
    expect(existsSync(path.join(prep.worktree, "dist", "out.js"))).toBe(false); // an empty dist/ may stay; git cannot commit it
    expect(readFileSync(path.join(prep.worktree, "README.md"), "utf8")).toBe("# app\n");
    expect((await loadRun(root, runId)).checkBaseline).toEqual({ lint: false });
  });

  it("commits only the fix", async () => {
    await gitCommitFixTool({ root, runId, groupId: "FG-01", subject: "give the cart button a name", body: "The icon-only button had no name. Add aria-label." });
    expect(git(root, "show", "--name-only", "--format=", `refs/a11y-fixup/${runId}/FG-01`)).toBe("index.html");
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it("reports a failure the fix introduced as blocking", async () => {
    const prep = await prepareFixWorktreeTool({ root, runId, groupId: "FG-02" });
    writeFileSync(path.join(prep.worktree, "index.html"), files["index.html"].replace("<button></button>", "<button>BROKEN</button>"));

    const res = await runProjectChecksTool({ root, runId, groupId: "FG-02", checks: ["lint", "test"] });
    expect(res.results.map((r) => [r.name, r.passed, r.preExisting])).toEqual([["lint", false, true], ["test", false, undefined]]);
    expect(res.passed).toBe(false);
    expect((await loadRun(root, runId)).checkBaseline).toEqual({ lint: false, test: true });
    expect((await loadRun(root, runId)).groupState["FG-02"]!.checks).toHaveLength(2);
  });

  it("explains when there is nothing to run", async () => {
    const r = tempRepo({ "index.html": "<p>x</p>\n" });
    try {
      const id = (await startRun({ root: r })).run.id;
      expect(await runProjectChecksTool({ root: r, runId: id })).toMatchObject({ results: [], note: expect.stringContaining("No project checks") });
    } finally {
      removeRepo(r);
    }
  });
});

#!/usr/bin/env node
/**
 * Licence policy check (§10.1). Fails on strong copyleft (GPL / AGPL / SSPL) in
 * anything we ship: production npm dependencies, NuGet packages of the Windows
 * sidecar, and vendored files. Weak copyleft used unmodified as a separate
 * library (MPL-2.0, e.g. axe-core; LGPL) is allowed. Unknown licences fail
 * unless listed in scripts/license-exceptions.json with a reason.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PERMISSIVE = /^(MIT|MIT-0|ISC|BSD-2-Clause|BSD-3-Clause|0BSD|Apache-2\.0|Unlicense|CC0-1\.0|CC-BY-4\.0|BlueOak-1\.0\.0|Python-2\.0|Zlib|MS-PL|\(MIT OR CC0-1\.0\)|MIT OR Apache-2\.0|Apache-2\.0 OR MIT)$/i;
const WEAK = /^(MPL-2\.0|LGPL-2\.1(-only|-or-later)?|LGPL-3\.0(-only|-or-later)?|EPL-2\.0)$/i;
const STRONG = /\b(A?GPL|SSPL|EUPL|OSL|CC-BY-SA|CC-BY-NC)\b/i;

const exceptionsFile = path.join(root, "scripts", "license-exceptions.json");
const exceptions = existsSync(exceptionsFile) ? JSON.parse(readFileSync(exceptionsFile, "utf8")) : {};

const problems = [];
const weak = [];
let checked = 0;

function judge(name, license, where) {
  checked++;
  const lic = (license ?? "").toString().trim();
  if (exceptions[name]) return;
  if (!lic) problems.push(`${name} (${where}): no licence declared`);
  else if (STRONG.test(lic) && !/^LGPL/i.test(lic) && !/\bOR\b/i.test(lic)) problems.push(`${name} (${where}): ${lic} is strong copyleft`);
  else if (WEAK.test(lic)) weak.push(`${name}: ${lic}`);
  else if (!PERMISSIVE.test(lic) && !lic.split(/\s+OR\s+/i).some((l) => PERMISSIVE.test(l.replace(/[()]/g, "")))) problems.push(`${name} (${where}): unrecognised licence "${lic}"`);
}

// --- npm: production dependency tree of the published packages ------------------------
const tree = JSON.parse(execFileSync("npm", ["ls", "--all", "--omit=dev", "--json", "--long"], { cwd: root, encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024 }));
const seen = new Set();
(function walk(deps) {
  for (const [name, d] of Object.entries(deps ?? {})) {
    const key = `${name}@${d.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (d.path && !name.startsWith("@a11y-fixup/")) {
      let license = d.license;
      if (!license && existsSync(path.join(d.path, "package.json"))) {
        const pj = JSON.parse(readFileSync(path.join(d.path, "package.json"), "utf8"));
        license = pj.license?.type ?? pj.license ?? pj.licenses?.map((l) => l.type).join(" OR ");
      }
      judge(key, license, "npm");
    }
    walk(d.dependencies);
  }
})(tree.dependencies);

// --- NuGet: packages restored for the sidecar --------------------------------------------
const assets = path.join(root, "packages", "engine-windows", "src", "obj", "project.assets.json");
if (existsSync(assets)) {
  const nugetRoot = process.env.NUGET_PACKAGES ?? path.join(os.homedir(), ".nuget", "packages");
  const libs = JSON.parse(readFileSync(assets, "utf8")).libraries ?? {};
  for (const [id, lib] of Object.entries(libs)) {
    if (lib.type !== "package") continue;
    const dir = path.join(nugetRoot, lib.path);
    const nuspec = existsSync(dir) ? readdirSync(dir).find((f) => f.endsWith(".nuspec")) : undefined;
    const text = nuspec ? readFileSync(path.join(dir, nuspec), "utf8") : "";
    const expr = text.match(/<license type="expression">([^<]+)<\/license>/)?.[1];
    const url = text.match(/<licenseUrl>([^<]+)<\/licenseUrl>/)?.[1];
    // <license type="file">: read the shipped licence text.
    const licFile = text.match(/<license type="file">([^<]+)<\/license>/)?.[1];
    let fromFile;
    if (licFile && existsSync(path.join(dir, licFile))) {
      const body = readFileSync(path.join(dir, licFile), "utf8");
      fromFile = /GNU (Affero )?General Public License/i.test(body) && !/Lesser/i.test(body) ? "GPL (from licence file)" : /\bMIT License\b|Permission is hereby granted, free of charge/i.test(body) ? "MIT" : /Apache License,? Version 2\.0/i.test(body) ? "Apache-2.0" : undefined;
    }
    // Microsoft runtime packages use a licence URL to the MIT licence.
    const license = expr ?? fromFile ?? (url && /licenses\/MIT|dotnet\.microsoft\.com\/.*license|go\.microsoft\.com\/fwlink\/\?LinkId=329770/i.test(url) ? "MIT" : url ? `URL ${url}` : undefined);
    judge(`nuget:${id}`, license, "nuget");
  }
} else {
  console.warn("note: sidecar not restored (no project.assets.json); NuGet packages not checked. Run dotnet restore first.");
}

// --- Vendored files: no copyleft headers in our sources --------------------------------------
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
for (const f of files) {
  if (/\.(png|ico|exe|lock)$|package-lock\.json$|check-licenses\.mjs$|docs\//.test(f)) continue;
  const text = readFileSync(path.join(root, f), "utf8");
  if (/GNU (Affero )?General Public License|SPDX-License-Identifier:\s*A?GPL/i.test(text)) problems.push(`${f}: contains a GPL/AGPL licence header`);
}

console.log(`Checked ${checked} packages and ${files.length} files.`);
if (weak.length) console.log(`Weak copyleft, used unmodified as separate libraries (allowed):\n  ${weak.join("\n  ")}`);
if (problems.length) {
  console.error(`\nLicence policy violations:\n  ${problems.join("\n  ")}\n\nAdd a justified entry to scripts/license-exceptions.json only if the licence is actually compatible.`);
  process.exit(1);
}
console.log("Licence policy: OK");

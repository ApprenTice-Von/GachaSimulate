import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import console from "node:console";
import { URL } from "node:url";

const jsonVersion = /^ {2}"version": "([^"]+)"/dgm;
const files = [
  ["package.json", jsonVersion],
  ["src-tauri/tauri.conf.json", jsonVersion],
  [
    "src-tauri/Cargo.toml",
    /^\[package\]\r?\nname = "gachasimulate-tauri"\r?\nversion = "([^"]+)"/dgm,
  ],
  [
    "Cargo.lock",
    /^\[\[package\]\]\r?\nname = "gachasimulate-tauri"\r?\nversion = "([^"]+)"/dgm,
  ],
];

function readVersion([name, pattern]) {
  const path = new URL(`../${name}`, import.meta.url);
  const text = readFileSync(path, "utf8");
  const matches = [...text.matchAll(pattern)];
  if (matches.length !== 1)
    throw new Error(`Expected one application version in ${name}`);
  const version = matches[0][1];
  if (name.endsWith(".json") && JSON.parse(text).version !== version) {
    throw new Error(`Cannot identify top-level version in ${name}`);
  }
  const [start, end] = matches[0].indices[1];
  return { name, path, text, version, start, end };
}

function main(args) {
  const check = args[0] === "--check";
  if (!args.length || args.length > (check ? 2 : 1)) {
    throw new Error(
      "Usage: pnpm run version:sync X.Y.Z or pnpm run version:check [vX.Y.Z]",
    );
  }
  const entries = files.map(readVersion);
  const target = check ? entries[0].version : args[0];
  const prerelease = target.slice(target.indexOf("-") + 1);
  if (
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(
      target,
    ) ||
    prerelease.split(".").some((part) => /^0\d+$/.test(part))
  ) {
    throw new Error(`Invalid application version: ${target}`);
  }
  const changes = entries.filter(({ version }) => version !== target);
  if (check) {
    if (changes.length) {
      const details = changes
        .map(({ name, version }) => `${name} = ${version}`)
        .join(", ");
      throw new Error(
        `Expected ${target} from package.json, found ${details}. Run pnpm run version:sync ${target}`,
      );
    }
    if (args.length === 2 && args[1] !== `v${target}`) {
      throw new Error(`Expected tag v${target}, received ${args[1]}`);
    }
    return;
  }

  for (const { path, name, text, version, start, end } of changes) {
    writeFileSync(path, text.slice(0, start) + target + text.slice(end));
    console.log(`${name}: ${version} -> ${target}`);
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

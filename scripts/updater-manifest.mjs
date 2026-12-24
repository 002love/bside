#!/usr/bin/env node

// Writes latest.json, the file the desktop app and `bside update` read to find the newest release.
//
//   node scripts/updater-manifest.mjs v0.19.0 dist [tauri.conf.json]
//
// The updater refuses the whole file when one entry is broken, so every signature is checked here
// the way the app will check it. Only macOS may be missing: it joins a release that is already out.

import { createHash, createPublicKey, verify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = process.env.GITHUB_REPOSITORY || "002love/bside";

// The updater looks for {os}-{arch}-{kind of installer} first.
const PLATFORMS = {
  "darwin-aarch64-app": "aarch64-macos-app.tar.gz",
  "darwin-x86_64-app": "x86_64-macos-app.tar.gz",
  "linux-x86_64-appimage": "x86_64-linux.AppImage",
  "linux-x86_64-deb": "x86_64-linux.deb",
  "linux-x86_64-rpm": "x86_64-linux.rpm",
  // Installed by src-tauri/src/arch.rs, the updater itself does not know this kind.
  "linux-x86_64-pacman": "x86_64-linux.pkg.tar.zst",
  "windows-x86_64-msi": "x86_64-windows.msi",
  "windows-x86_64-nsis": "x86_64-windows-setup.exe",
};

// Its name has no version, see scripts/arch-package.sh.
const UNVERSIONED = new Set(["linux-x86_64-pacman"]);

// Built last. The app offers a Mac no version without its entry, see src/update/mod.rs.
const MAY_FOLLOW_LATER = new Set(["darwin-aarch64-app", "darwin-x86_64-app"]);

// What comes before the 32 bytes of an Ed25519 key in the DER format Node reads.
const ED25519_DER_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const TRUSTED_COMMENT = "trusted comment: ";

function unwrap(base64) {
  return Buffer.from(base64, "base64").toString("utf8").split("\n");
}

function readPublicKey(configPath) {
  const pubkey = JSON.parse(fs.readFileSync(configPath, "utf8")).plugins?.updater?.pubkey;
  if (!pubkey) {
    throw new Error(`${configPath} has no public key for updates`);
  }
  const raw = Buffer.from(unwrap(pubkey)[1] ?? "", "base64");
  if (raw.length !== 42) {
    throw new Error(`The public key in ${configPath} is not a minisign key`);
  }
  return {
    id: raw.subarray(2, 10),
    key: createPublicKey({
      key: Buffer.concat([ED25519_DER_PREFIX, raw.subarray(10)]),
      format: "der",
      type: "spki",
    }),
  };
}

// The format is minisign's: https://jedisct1.github.io/minisign/#signature-format
function checkSignature(signature, content, publicKey, version) {
  const [, signed = "", comment = "", signedComment = ""] = unwrap(signature);
  const raw = Buffer.from(signed, "base64");
  if (raw.length !== 74 || !comment.startsWith(TRUSTED_COMMENT)) {
    throw new Error("is not a signature");
  }
  if (!raw.subarray(2, 10).equals(publicKey.id)) {
    throw new Error("was made with another key than the one in the app");
  }
  const bytes = raw.subarray(10);
  const hashed = raw.subarray(0, 2).toString() === "ED";
  const message = hashed ? createHash("blake2b512").update(content).digest() : content;
  if (!verify(null, message, publicKey.key, bytes)) {
    throw new Error("does not belong to this file");
  }
  const trusted = comment.slice(TRUSTED_COMMENT.length).trimEnd();
  const commentMessage = Buffer.concat([bytes, Buffer.from(trusted)]);
  if (!verify(null, commentMessage, publicKey.key, Buffer.from(signedComment, "base64"))) {
    throw new Error("has a comment that was changed");
  }
  if (!trusted.split("\t").includes(`version:${version}`)) {
    throw new Error(`was not made for version ${version}: ${trusted}`);
  }
}

function readPlatform(tag, dist, name, publicKey) {
  const file = path.join(dist, name);
  for (const needed of [file, `${file}.sig`]) {
    if (!fs.existsSync(needed)) {
      throw new Error(`${needed} is missing`);
    }
  }
  const signature = fs.readFileSync(`${file}.sig`, "utf8").trim();
  try {
    checkSignature(signature, fs.readFileSync(file), publicKey, tag.slice(1));
  } catch (err) {
    throw new Error(`${file}.sig ${err.message}`);
  }
  return { signature, url: `https://github.com/${REPO}/releases/download/${tag}/${name}` };
}

function main([tag = "", dist = "", configPath]) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || !dist) {
    throw new Error("Usage: updater-manifest.mjs vX.Y.Z <folder with the release files>");
  }
  const publicKey = readPublicKey(
    configPath ?? fileURLToPath(new URL("../src-tauri/tauri.conf.json", import.meta.url)),
  );

  const platforms = {};
  const problems = [];
  for (const [platform, suffix] of Object.entries(PLATFORMS)) {
    const name = UNVERSIONED.has(platform) ? `bside-${suffix}` : `bside-${tag}-${suffix}`;
    if (MAY_FOLLOW_LATER.has(platform) && !fs.existsSync(path.join(dist, name))) {
      console.log(`${platform} is not built yet`);
      continue;
    }
    try {
      platforms[platform] = readPlatform(tag, dist, name, publicKey);
    } catch (err) {
      problems.push(`${platform}: ${err.message}`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`No latest.json for ${tag}:\n  ${problems.join("\n  ")}`);
  }

  const manifest = {
    version: tag.slice(1),
    notes: `What is new: https://github.com/${REPO}/releases/tag/${tag}`,
    pub_date: new Date().toISOString(),
    platforms,
  };
  const target = path.join(dist, "latest.json");
  fs.writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Wrote ${target} for ${Object.keys(platforms).length} platforms`);
}

try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

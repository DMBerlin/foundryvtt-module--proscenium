#!/usr/bin/env node
// Validate module.json and enforce identical key sets across every language declared in it.
import { readFileSync } from "node:fs";

const readJson = path => JSON.parse(readFileSync(path, "utf8"));

function flattenKeys(obj, prefix = "", out = new Set()) {
  for ( const [key, value] of Object.entries(obj) ) {
    const path = prefix ? `${prefix}.${key}` : key;
    if ( value && (typeof value === "object") && !Array.isArray(value) ) flattenKeys(value, path, out);
    else out.add(path);
  }
  return out;
}

const manifest = readJson("module.json");
const languages = manifest.languages ?? [];
if ( !languages.length ) {
  console.error("module.json declares no languages");
  process.exit(1);
}

const [reference, ...others] = languages.map(({ lang, path }) => ({ lang, keys: flattenKeys(readJson(path)) }));
let failed = false;
for ( const other of others ) {
  const missing = [...reference.keys].filter(k => !other.keys.has(k));
  const extra = [...other.keys].filter(k => !reference.keys.has(k));
  if ( missing.length || extra.length ) {
    failed = true;
    console.error(`i18n mismatch ${reference.lang} -> ${other.lang}`);
    if ( missing.length ) console.error(`  missing in ${other.lang}: ${missing.join(", ")}`);
    if ( extra.length ) console.error(`  only in ${other.lang}: ${extra.join(", ")}`);
  }
}
if ( failed ) process.exit(1);
console.log(`i18n OK (${reference.keys.size} keys, ${languages.length} languages)`);

#!/usr/bin/env node
/**
 * 手動 CLI（debug 用）：跑一次 boot → 可選 custom YAML → 可選 deploy → 打字。
 * 預設不快取；每次都是乾淨的 MEMFS，不會寫 repo。
 *
 *   node tests/engine/run.mjs --keys zong
 *   node tests/engine/run.mjs --custom /tmp/rime-fuzzy-official.yaml --keys zong
 *   node tests/engine/run.mjs --no-deploy --keys ni
 *   node tests/engine/run.mjs --custom fuzzy.yaml --schema luna_quanpin --keys zong --dump-schema
 */
import fs from 'node:fs';
import path from 'node:path';
import { createEngine } from './harness.mjs';

function parseArgs(argv) {
  const opts = {
    keys: 'ni',
    custom: null,
    customName: 'luna_pinyin.custom.yaml',
    deploy: true,
    schema: 'luna_pinyin',
    dumpSchema: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`missing value for ${arg}`);
      return next;
    };
    if (arg === '--keys') opts.keys = value();
    else if (arg === '--custom') opts.custom = path.resolve(value());
    else if (arg === '--custom-name') opts.customName = value();
    else if (arg === '--no-deploy') opts.deploy = false;
    else if (arg === '--schema') opts.schema = value();
    else if (arg === '--dump-schema') opts.dumpSchema = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') {
      fs.writeSync(2, '用法: node tests/engine/run.mjs [--keys <a,b>] [--custom <yaml>] [--no-deploy] '
        + '[--schema <id>] [--dump-schema] [--json]\n');
      process.exit(0);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (!/^(default|[a-z0-9_]+)\.custom\.yaml$/.test(opts.customName)) {
    throw new Error(`invalid --custom-name: ${opts.customName}`);
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const result = { ok: false };
let engine = null;
try {
  engine = await createEngine({ schema: opts.schema });
  result.boot = true;

  if (opts.custom) {
    const content = fs.readFileSync(opts.custom, 'utf8');
    await engine.writeConfig(opts.customName, content);
    result.custom = { source: opts.custom, name: opts.customName, bytes: Buffer.byteLength(content) };
  }

  if (opts.deploy) {
    const startedAt = Date.now();
    result.deploy = await engine.deploy();
    result.deployMs = Date.now() - startedAt;
  }

  result.candidates = {};
  for (const input of opts.keys.split(',').map((key) => key.trim()).filter(Boolean)) {
    result.candidates[input] = await engine.type(input);
  }
  result.schema = engine.schema;
  result.logs = await engine.call('debugLogs').catch(() => []);
  if (opts.dumpSchema) result.effectiveSchema = engine.dumpSchema(opts.schema);
  result.ok = true;
} catch (error) {
  result.error = error && error.stack ? error.stack : String(error);
  process.exitCode = 1;
} finally {
  engine?.dispose();
}

if (opts.json) {
  fs.writeSync(1, `${JSON.stringify(result, null, 2)}\n`);
} else if (result.ok) {
  const deploy = result.deploy ? `success (${result.deployMs}ms)` : '(skipped)';
  fs.writeSync(1, `schema: ${result.schema}\ndeploy: ${deploy}\n`);
  for (const [input, candidates] of Object.entries(result.candidates)) {
    fs.writeSync(1, `${input}: ${candidates.join(' ')}\n`);
  }
  if (result.logs.length > 0) fs.writeSync(1, `logs:\n${result.logs.join('\n')}\n`);
  if (opts.dumpSchema) fs.writeSync(1, `${result.effectiveSchema ?? '(schema YAML 不存在)'}\n`);
} else {
  fs.writeSync(2, `${result.error}\n`);
}

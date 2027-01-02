/**
 * 引擎層 smoke test：不開 Chrome，直接在 Node 載入 librime WASM。
 *
 * 整個檔案只 boot、deploy 各一次（node --test 每個檔案一個 process），
 * 三條 test 共用同一份 deploy 結果。引擎只寫 MEMFS，不產生暫存檔。
 *
 * 官方模糊音 patch 來自 public/engine/prelude/pinyin.yaml 的 usage：
 *   luna_pinyin.custom.yaml → speller/algebra.__patch: [pinyin:/zh_z_bufen]
 * 開啟 zh/z 互換後，zong 應該也能命中 zhong 的「中」。
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createEngine } from './harness.mjs';

const FUZZY_YAML = `# 官方朙月拼音模糊音：zh, ch, sh => z, c, s（雙向）
patch:
  speller/algebra:
    __patch:
      - pinyin:/zh_z_bufen
`;

const DEFAULT_YAML = `# 三個內建方案的 schema_list（部署時一起編譯）
patch:
  schema_list:
    - schema: luna_pinyin
    - schema: luna_pinyin_fluency
    - schema: luna_quanpin
`;

const SCHEMAS = ['luna_pinyin', 'luna_pinyin_fluency', 'luna_quanpin'];

let engine;
let deploy;
let deployMs;
let redeploy;
let redeployMs;
let zong;
let ni;

before(async () => {
  engine = await createEngine();
  // 先寫 custom YAML，再 deploy 一次：deploy 會把 patch 併進 build/。
  await engine.writeConfig('luna_pinyin.custom.yaml', FUZZY_YAML);
  await engine.writeConfig('default.custom.yaml', DEFAULT_YAML);
  const startedAt = Date.now();
  deploy = await engine.deploy();
  deployMs = Date.now() - startedAt;
  console.log(`[engine] deploy ${deploy && deploy.status} in ${deployMs}ms`);
  // 沒有改任何輸入時，第二次 deploy 應該直接被 worker 的指紋比對跳過。
  const redeployStart = Date.now();
  redeploy = await engine.deploy();
  redeployMs = Date.now() - redeployStart;
  console.log(`[engine] redeploy ${redeploy && redeploy.status} in ${redeployMs}ms`);
  // deploy 會清 session；type() 會自動重新 setIME。
  zong = await engine.type('zong');
  ni = await engine.type('ni');
});

after(() => {
  engine?.dispose();
});

test('deploy 成功，schemas 含三個內建方案', () => {
  assert.equal(deploy.status, 'success');
  const ids = deploy.schemas.map((schema) => schema.id);
  for (const id of SCHEMAS) assert.ok(ids.includes(id), `deploy 結果缺少 ${id}: ${JSON.stringify(ids)}`);
});

test('官方模糊音 patch 生效：zong 命中「中」、ni 命中「你」', () => {
  assert.ok(zong.includes('中'), `zong 候選沒有「中」：${zong.join(' ')}`);
  assert.ok(ni.includes('你'), `ni 候選沒有「你」：${ni.join(' ')}`);
});

test('deploy 產出 luna_pinyin 與 luna_pinyin_fluency 的 prism', () => {
  for (const id of ['luna_pinyin', 'luna_pinyin_fluency']) {
    const file = `/rime/build/${id}.prism.bin`;
    assert.ok(engine.exists(file), `${file} 不存在`);
    assert.ok(engine.stat(file).size > 0, `${file} 是空檔`);
  }
});

test('重複 deploy 且輸入沒變時直接跳過，不重編字典', () => {
  assert.equal(redeploy.skipped, true);
  assert.ok(redeployMs < 2000, `第二次 deploy 花了 ${redeployMs}ms，應該被跳過`);
});

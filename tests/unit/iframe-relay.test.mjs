/**
 * iframe-relay 交握驗證（nonce handshake）的單元測試。
 *
 * 只測純函式：IframeRelay 類別需要瀏覽器環境（window／document），
 * 訊息流本身由 e2e（tests/e2e/iframe-cross-origin.mjs）覆蓋。
 *
 * 執行：node --experimental-strip-types --test tests/unit/iframe-relay.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  childNonceAccepted,
  createRelayNonce,
  handshakeAcceptable,
  parentNonceMatches,
} from '../../src/content/iframe-relay.ts';

test('createRelayNonce：每次都不同且不為空', () => {
  const seen = new Set();
  for (let i = 0; i < 50; i += 1) {
    const nonce = createRelayNonce();
    assert.ok(typeof nonce === 'string' && nonce.length > 0, 'nonce 不可為空');
    assert.ok(!seen.has(nonce), 'nonce 不可重複');
    seen.add(nonce);
  }
});

test('childNonceAccepted：來源必須交握過，訊息帶 nonce 時要相符', () => {
  const granted = { id: 'granted-window' };
  const unknown = { id: 'unknown-window' };
  const nonces = new Map([[granted, 'nonce-1']]);

  // 交握過＋帶相符 nonce：通過。
  assert.equal(childNonceAccepted(nonces, granted, 'nonce-1'), true);
  // 交握過但不帶 nonce（例如 e2e 探針）：來源仍是交握過的 frame，放行。
  assert.equal(childNonceAccepted(nonces, granted, undefined), true);
  assert.equal(childNonceAccepted(nonces, granted, null), true);
  // 交握過但 nonce 不符：拒絕。
  assert.equal(childNonceAccepted(nonces, granted, 'wrong'), false);
  // 沒交握過的來源（攻擊者塞的 srcdoc iframe）：一律拒絕。
  assert.equal(childNonceAccepted(nonces, unknown, 'nonce-1'), false);
  assert.equal(childNonceAccepted(nonces, unknown, undefined), false);
  // source 收成 null／undefined：拒絕。
  assert.equal(childNonceAccepted(nonces, null, undefined), false);
  assert.equal(childNonceAccepted(nonces, undefined, 'nonce-1'), false);
  // 空對照表：全拒。
  assert.equal(childNonceAccepted(new Map(), granted, undefined), false);
});

test('parentNonceMatches：select／page 必須來自 parent 且帶交握 nonce', () => {
  const parent = { id: 'parent-window' };
  const attacker = { id: 'attacker-window' };

  // 已交握＋來自 parent＋nonce 相符：通過。
  assert.equal(parentNonceMatches(parent, parent, 'nonce-9', 'nonce-9'), true);
  // 未交握（parentNonce 尚未到位）：即使來自 parent 也拒收——
  // 這就是「未持 nonce 的 select 拒絕」。
  assert.equal(parentNonceMatches(parent, parent, null, 'anything'), false);
  assert.equal(parentNonceMatches(parent, parent, null, undefined), false);
  // 交握過但 nonce 不符／沒帶：拒絕。
  assert.equal(parentNonceMatches(parent, parent, 'nonce-9', 'wrong'), false);
  assert.equal(parentNonceMatches(parent, parent, 'nonce-9', undefined), false);
  // 來源不是 parent（攻擊者父頁偽造 select）：拒絕。
  assert.equal(parentNonceMatches(parent, attacker, 'nonce-9', 'nonce-9'), false);
  // source 收成 null：拒絕。
  assert.equal(parentNonceMatches(parent, null, 'nonce-9', 'nonce-9'), false);
});

test('handshakeAcceptable：交握只認自己的 parent 且欄位要是合理字串', () => {
  const parent = { id: 'parent-window' };
  const other = { id: 'other-window' };

  assert.equal(handshakeAcceptable(parent, parent, 'nonce-1', 'https://parent.test'), true);
  // srcdoc／沙箱父頁的 origin 是 'null' 字串：照樣可交握（postUp 會退回 '*'）。
  assert.equal(handshakeAcceptable(parent, parent, 'nonce-1', 'null'), true);
  // 來源不是 parent：拒絕。
  assert.equal(handshakeAcceptable(parent, other, 'nonce-1', 'https://parent.test'), false);
  assert.equal(handshakeAcceptable(parent, null, 'nonce-1', 'https://parent.test'), false);
  // nonce／parentOrigin 缺項或型別不對：拒絕。
  assert.equal(handshakeAcceptable(parent, parent, undefined, 'https://parent.test'), false);
  assert.equal(handshakeAcceptable(parent, parent, '', 'https://parent.test'), false);
  assert.equal(handshakeAcceptable(parent, parent, 'nonce-1', undefined), false);
  assert.equal(handshakeAcceptable(parent, parent, 'nonce-1', ''), false);
  // 長得離譜的值：拒絕。
  assert.equal(handshakeAcceptable(parent, parent, 'x'.repeat(129), 'https://parent.test'), false);
  assert.equal(handshakeAcceptable(parent, parent, 'nonce-1', 'x'.repeat(513)), false);
  // 非字串型別：拒絕。
  assert.equal(handshakeAcceptable(parent, parent, 123, 'https://parent.test'), false);
  assert.equal(handshakeAcceptable(parent, parent, 'nonce-1', { origin: true }), false);
});

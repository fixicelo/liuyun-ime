import { browser } from 'wxt/browser';
import {
  classifyEngineSender,
  engineCommandAllowed,
  type EngineSenderContext,
} from '../../src/lib/engine-allowlist';
import { handleEngineRequest, type EngineResponder } from '../../src/lib/engine-host';

/**
 * Chromium 的引擎宿主。真正的工作全部在 `src/lib/engine-host.ts`，
 * 這裡只負責把 runtime 訊息轉進去；Firefox 沒有 offscreen API，
 * 由 background page 直接接手同一組訊息。
 *
 * 收到的訊息不只來自 background 的轉發：任何 extension 頁（options／
 * popup／welcome 直接 callEngine）甚至頁面裡的內容腳本（偽造
 * `target:'offscreen'`）都會直達這裡。所以這裡要自己過 per-context
 * 白名單（src/lib/engine-allowlist.ts），與 entrypoints/background.ts
 * 的路由層各自獨立把關——兩層同一套政策，content／unknown 一律拒收。
 */
browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const request = message as { target?: string; cmd?: unknown };
  if (request?.target !== 'offscreen') return;
  if (typeof request.cmd !== 'string') return;
  const context: EngineSenderContext = classifyEngineSender(sender.url);
  if (!engineCommandAllowed(context, request.cmd)) {
    sendResponse({
      ok: false,
      error: `引擎指令「${request.cmd}」被拒：不允許從 ${context} context 呼叫（sender: ${sender.url ?? '未知來源'}）`,
    });
    return true;
  }
  return handleEngineRequest(message, sendResponse as EngineResponder);
});

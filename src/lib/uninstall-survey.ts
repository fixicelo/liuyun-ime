// 移除擴充功能後由瀏覽器開啟的意見問卷。
//
// Chrome / Edge / Firefox 的 runtime.setUninstallURL() 只會開啟這個網址；
// 擴充功能本身不會送出任何資料，要使用者自己填寫並按「提交」。
export const UNINSTALL_SURVEY_URL =
  'https://docs.google.com/forms/d/e/1FAIpQLSc1Mazg8TfAFYAnW2bilh1m5dRG1T5O1iAXSjGXLcIRA7734w/viewform';

type SetUninstallURL = (url: string) => Promise<unknown> | unknown;

/**
 * 註冊移除後開啟的問卷。未提供 setUninstallURL 的環境可能一呼叫就
 * throw，所以整個流程都吞錯：它是最不重要的一步，不能影響背景啟動。
 *
 * 重新載入背景時可以重複呼叫，setUninstallURL 是 idempotent 的。
 */
export function registerUninstallSurvey(setUninstallURL: SetUninstallURL | undefined): void {
  if (typeof setUninstallURL !== 'function') return;
  try {
    void Promise.resolve(setUninstallURL(UNINSTALL_SURVEY_URL)).catch(() => undefined);
  } catch {
    // 略過：沒有這個 API 也可以正常使用輸入法。
  }
}

//WDwdataSource, w-dwdata家族來源型套件之共用底層(入口): 請求層(傳輸、HTTP之分類、重試與Retry-After、以鍵節制、停抓)、單位層(單位檔、依鍵提交、單位迴圈與鉤子)、同步、選項與路徑之讀取、時鐘; 不含任何特定來源之判斷, 各來源以defineAdapter之鉤子接入
//公開面只匯出下列(設計報告§7.4、X20); 測試輔助(假時鐘、本機假伺服器、netGuard、resetGates、鉤子之契約檢查)在test/tools/, 不由本入口匯出


//請求層
export { parseRetryAfter } from './retryAfter.mjs'
export { createRequester } from './request.mjs'


//單位層
export { defineAdapter, fixedOffsetClock } from './adapter.mjs'
export { runSave, runDownload, runRead } from './units.mjs'


//同步
export { createSync } from './sync.mjs'


//選項
export {
    RUN_KEYS, SAVE_KEYS,
    readerOf, rejectOpt, rejectProxy, readRun, toEndpoint, readEndpoint, readEndpoints, readFdWrite, readFdRead, readDay, readDayRange, readRefetch, checkName, checkTimes, showCode, showId
} from './opts.mjs'


//時鐘
export { realTimers } from './timers.mjs'

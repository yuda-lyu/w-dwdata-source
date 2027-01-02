# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

## 索引

| 檔 | 內容 |
|---|---|
| `rulebook_contract.md` | 底層之契約:公開面、單位檔、鉤子、使用端回呼、寫入目標之路徑、選項、變異驗證(SRC-API、SRC-STORE、SRC-ADP、SRC-CB、SRC-PATH、SRC-OPT),各條附站點全集、測試檔與盤點指令 |
| `rulebook_request.md` | 請求層(請求之檢測與快照、分類、重試與 Retry-After、以鍵節制與冷卻、本體上限、轉址、時鐘注入、觀察事件、來源自訂之分類名、用盡重試而不停抓;SRC-REQ-1～14)、同步(`createSync`;SRC-SYNC-1) |
| `rulebook_unit.md` | 單位迴圈與提交(迴圈、補回與守門、空回應、失敗與停抓、依鍵提交、寫前驗、`obtain`、結果物件、紀錄與事件、讀取與下載、設定不合、縮減之解除、開放中之表頭更新;SRC-UNIT-1～14) |
| `rulebook_users.md` | 各使用端(家族之來源型套件)與鉤子之對應、遷移注意事項 |

## 通則(跨各類)

- **G-1 本套件不含任何特定來源之判斷**:來源之語意(請求之組成與分頁、本體分類、解析與逐列檢核、單位切法與交易日曆、完整性、空回應分類、開放中與公布寬限、資料集登錄、入口與其 JSDoc、各執行參數之預設、領域加值函數)一律留在各來源套件,經 `defineAdapter` 之鉤子接入.守門:`test/unit-exports.test.mjs`〈src不含任何特定來源之名稱〉.
- **G-2 只依 wsemi**(Level 4);工具函數先查 wsemi 有無等價者(本輪查核見 `state.md`〈L0e〉).
- **G-3 測試輔助隨包發布**:`test/tools/`(假時鐘、本機假伺服器、`netGuard`、`resetGates`、鉤子之契約檢查、玩具來源)供使用端之測試深層取用;不由入口匯出.`netGuard` 之攔截用 w-package-tools 之 `installNetGuard`(1.1.51 起;晚於 1.0.28),本檔只保留使用端所用之 `install`、`uninstall` 兩個名稱,不自寫攔截;使用端須自有該開發依賴.測試:`unit-netGuard`;變異 N213.
- **G-4 測試之計時一律以事件與假時鐘**(dspec〈計時器相關函數之觀察回調與測試〉P1、P5):`test/tools/fakeTimers.mjs` 之 `traceAdvance` 依 `wait`、`retry` 事件推進;防懸置上限用真實計時器.不得以固定等待後斷言.
- **G-5 日期處理用 wsemi 之日期函數,不自寫曆法運算**(使用者2026-12-03裁示,第846項;dayjs 由 wsemi 統一提供,本套件不宣告亦不直接 `import`).站點與判定——**已用 wsemi**:`src/retryAfter.mjs` 之 `toMs`(`istime` 驗日期與時分,秒 60 另驗)、`src/opts.mjs` 與 `src/units.mjs` 之日期檢測(`isday`)、`src/adapter.mjs` 之 `fixedOffsetClock`(`dayOf` 為 `date2dayTZ(ms + 時差, 'UTC')`,`midnightOf` 為 `timeTZ2ms` 之 UTC 時刻減時差,`isday` 驗日;原載「固定時差換算 wsemi 無對應」→ 改,晚於 1.0.25:時差併入毫秒後以 UTC 換算即可表達,3,664 個時刻乘 6 種時差與原寫法逐值相同)、`test/tools/toyAdapters.mjs` 之日與月列舉(`getTimeBetween`)與下月(`addMonth`);**刻意保留(wsemi 無對應;晚於 1.0.25 逐條重核,wsemi 1.9.129 之 `src` 無 Retry-After、HTTP-date 或 RFC 9110 之函數)**:`year850` 之取 `now` 之 UTC 年(RFC 9110 之兩位數年世紀規則,屬協定邏輯)、HTTP-date 之格式解析(正規式);**非曆法運算**:取得時刻之 `toISOString`、取現在(`timers`).盤點:`git grep -nE "Date\.UTC|setUTC|getUTC|Date\.parse|86400000|from 'dayjs" -- src test/tools`.測試:`unit-retryAfter`〈第846項〉二案、`unit-adapter`〈fixedOffsetClock之邊界〉〈玩具來源之日期輔助〉〈月單位玩具來源之開放中判定〉;變異 D01~D11.

## 破壞性變更紀錄

- 1.0.0(新建):由家族來源型套件之骨架(第一個採用者之 `src/core/`,未發布)移出並一般化.相對該骨架之不相容處見 `rulebook_users.md`〈自骨架遷移〉.
- 晚於 1.0.23(ds1728;改前、改後與使用端之改法見 README〈Breaking changes〉):請求之 `method`、`headers`、`body` 無法照送者回 `invalidRequest`(SRC-REQ-9);`runDownload` 遇缺 `attempts` 之失敗回 `obtainError`(SRC-UNIT-11);`datasets`、`refetchDays` 之空洞拒收、設定之訊息指明該鍵(SRC-UNIT-12);一輪開始前停止者不執行該輪(SRC-SYNC-1);標頭名不分大小寫(SRC-REQ-12).
- 晚於 1.0.24(dw1798;改前、改後與使用端之改法見 README〈Breaking changes〉,各使用端之跟改見 `rulebook_users.md`〈晚於 1.0.24 之影響〉):已存之檔不合格而來源回無資料者一律記 `unrepaired`(SRC-UNIT-2、-3、-6);補回表頭而有舊鍵缺席之單位其後各輪仍重取並回報(SRC-UNIT-14);`syncDone` 之回調內 `run()` 與停止後再 `run()` 之語意(SRC-SYNC-1);`attempt` 之回調內停止者不送出(SRC-REQ-7);資料根目錄拒絕純空白與純空白之路徑段(SRC-UNIT-12、SRC-OPT-6);`onTrace` 不是函數者警告(SRC-OPT-4);冷卻中而未送出之紀錄同鍵至多一列(SRC-UNIT-10).新增之選項:`settings.exact`、`endpointExact`(SRC-OPT-5、SRC-UNIT-12).
- 晚於 1.0.25(sn1902;改前、改後與使用端之改法見 README〈Breaking changes〉,各使用端之跟改見 `rulebook_users.md`〈晚於 1.0.25 之影響〉):寫入目標之路徑拒 Windows 保留名與以點、空白結尾之段(SRC-PATH-1);鉤子可為 `async`、須同步之回呼給成 `async` 者拒(SRC-CB-1~4);帶帳密之網址不送出(SRC-REQ-9、-6);`checkName` 拒純空白(SRC-OPT-6);`rejectProxy` 於 `opt` 無效時拋錯(SRC-OPT-3);設定之讀取拋錯為固定訊息、陣列元素為存取器者拒(SRC-OPT-9);表頭帶 BOM 者可讀(SRC-STORE-2);`dayOf` 只收年份 0000~9999(SRC-ADP-2).
- 晚於 1.0.26(fh1951;改前、改後與使用端之改法見 README〈Breaking changes〉):回空而歸為 `outOfWindow` 或 0 鍵之 `transient` 之已存單位亦記 `missing`(SRC-UNIT-3);`dayOf` 只收數值(SRC-ADP-2);`runSave`、`runDownload` 之設定讀取拋錯者改為該鍵之訊息(SRC-OPT-9);停止後才登記之 `onStop` 回呼之同步拋錯不外流(SRC-SYNC-1).
- 晚於 1.0.27(ds1788;改前、改後與使用端之改法見 README〈Breaking changes〉,各使用端之跟改見 `rulebook_users.md`〈晚於 1.0.27 之影響〉):寫入目標 `opt.fdData` 之最末段亦依 Windows 之名稱規則檢測,並拒孤立之代理碼元(SRC-PATH-1).新增之選項:`rootName`(SRC-UNIT-12 ⑦).跟隨轉址不等待原本體之取消(SRC-REQ-6).
- 晚於 1.0.28(改前、改後與使用端之改法見 README〈Breaking changes〉,各使用端之跟改見 `rulebook_users.md`〈晚於 1.0.28 之影響〉):`gate` 事件只在曾等待時送出,`result`、`retry` 事件多 `code`(SRC-REQ-8);根目錄內之 `..` 於 Windows 以外不依字面消去(SRC-PATH-2);讀檔失敗之代碼只為系統與 Node 之錯誤碼(SRC-STORE-2);`netGuard` 須有 w-package-tools(G-3).新增之選項:`settings.kinds`(SRC-REQ-13)、分類之 `halt: 'none'`(SRC-REQ-14).

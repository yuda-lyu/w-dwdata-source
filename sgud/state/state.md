# 狀態

本檔記載當前已開發功能之最新狀態(現況,不寫過程);藍圖見 `sgud/rule/rulebook.md`(索引)、`rulebook_contract.md`、`rulebook_request.md`、`rulebook_unit.md`(底層之契約)、`rulebook_users.md`(各使用端之對應).

## 版本與發布

- `package.json` 之 version 為 1.0.28(發布由使用者之流程,本套件不自行升版).工作樹另含晚於 1.0.28 之改動(行為改變見 README〈Breaking changes〉).只依 wsemi(`^1.9.138`;Level 4;不宣告 dayjs);測試輔助 `netGuard` 另用開發依賴 w-package-tools(1.1.51 起).
- 建置:`toolg/gDistRollup.mjs` 產 `dist/w-dwdata-source.umd.js`(UMD,具名匯出;外部模組 path、fs、zlib、crypto).`npm pack` 之包於乾淨目錄安裝後,UMD 與 `src/WDwdataSource.mjs` 之匯出相同(27 個),`test/tools/` 七個工具(含 `syncStop`)可深層取用,ESM 與 UMD 之 `timeGrace` 讀取與 `runSave` 之拒收一致(2026-12-03 驗,1.0.2 之內容;匯出之名稱其後未變).

## 各功能

| 功能 | 狀態 | 帳本 | 測試 |
|---|---|---|---|
| 公開面(27 個匯出) | 完成 | SRC-API-1、2 | `unit-exports` |
| Retry-After(整數秒、三種 HTTP 日期、多值;日期驗證用 wsemi) | 完成(第846項) | SRC-REQ-3、G-5 | `unit-retryAfter` |
| 請求端(分類、classifyStatus、重試、停抓、本體上限、轉址〔晚於 1.0.27:不等待原本體之取消〕、逾時;請求之檢測與快照、選填為 null 視為未給、紀錄輸出之拋錯不影響請求、標頭名不分大小寫;`gate`、`attempt` 回調內停止者不送出;`timeRetry` 為 0 者不等待;帶帳密之網址不送出;`classify`、`classifyStatus` 回傳 thenable 者拒絕;來源自訂之分類名 `settings.kinds`;`invalidResponse` 帶 `halt: 'none'` 者用盡重試不停抓;`result`、`retry` 事件帶 `code`,`gate` 只在曾等待時送出) | 完成(1.0.24:SRC-REQ-9~12;1.0.25:`gate`、`attempt` 內停止與 `timeRetry`;1.0.26:帳密與 thenable;晚於 1.0.28:後三項) | SRC-REQ-1~14 | `api-request`、`api-requestKinds`、`api-inputs`、`unit-gate` |
| 以鍵節制(間隔取較大者、在途上限、冷卻跨輪、時基分開;同一注入之時鐘跨呼叫共用,他份副本亦共用;排隊中停止即返回) | 完成(1.0.2:R3;1.0.24:排隊中停止) | SRC-REQ-4、7 | `unit-gate`、`api-request`、`api-unitsAdopter` |
| 單位檔(表頭 v2;只有本體為壞檔;只寫表頭;表頭以 wsemi 讀取,帶 BOM 者可讀,占用、無權限與毀損分得開) | 完成(1.0.2:R8、R4;晚於 1.0.25:末項) | SRC-STORE-1、2 | `unit-unitStore`、`api-inputs` |
| 鉤子之定義與驗證、時差時鐘(換算用 wsemi)、契約檢查工具(keysOf 以 codes 為 null 驗、merges 三份本體之鍵形狀) | 完成(1.0.2:R1) | SRC-ADP-1~4 | `unit-adapter`、`api-inputs` |
| 使用端回呼給成 `async` 者:判斷資料之鉤子等待其結果,須立即判定者收到 thenable 即拒並接住其拒絕,回傳不影響結果者只接住其拒絕 | 完成(晚於 1.0.25) | SRC-CB-1~4 | `api-callbacks` |
| 寫入目標之路徑(`fdData`、分桶名;Windows 不能建立之名稱於建夾與連網之前拒絕;讀取之路徑不套;`fdData` 之收拒與 wsemi 建立資料夾之函數相同,含最末段與孤立之代理碼元) | 完成(晚於 1.0.25;晚於 1.0.27:末項) | SRC-PATH-1 | `api-inputs`、`unit-opts` |
| 接於資料根目錄之路徑(一律經 `pathIn`;根目錄內之 `..` 於 Windows 以外不依字面消去) | 完成(晚於 1.0.28;Linux 以真目錄連結驗) | SRC-PATH-2 | `api-unitsPaths` |
| 測試輔助 `netGuard`(攔截用 w-package-tools 之 `installNetGuard`) | 完成(晚於 1.0.28) | G-3 | `unit-netGuard` |
| 單位迴圈、依鍵提交、寫前驗、結果物件(failed 之 request;unrepaired;env.stored 系列;env.shared;請求標籤;isOpen 之 stored 與只更新表頭;obtain 之 fetchedAt;合格之已存資料而回空 transient 者回報縮減,outOfWindow 照舊 unavailable;不合格之已存檔而回空者一律 unrepaired;補回表頭而有舊鍵缺席者其後各輪仍重取;同一資料夾之各種寫法共用一把互斥;冷卻中而未送出者同鍵只印一列) | 完成(1.0.2:R2、R4、R8、R9、R12;第838項①;1.0.25:後四項) | SRC-UNIT-1~14(第838項:SRC-UNIT-3) | `api-units`、`api-unitsAdopter`、`api-unitsRepair`、`api-unitsSettings` |
| 各入口之設定(呼叫時快照、陣列逐元素檢測、網址正規化或照所給〔`endpointExact`〕、資料根目錄拒純空白段、訊息指明該鍵;陣列元素為存取器者不讀而拒;讀取拋錯者指明該鍵;資料根目錄之訊息可由入口給名稱 `rootName`) | 完成(1.0.24;1.0.25:照所給、純空白段;1.0.26:存取器;1.0.27:讀取拋錯;晚於 1.0.27:末項) | SRC-UNIT-12 | `api-unitsSettings`、`api-units`、`api-unitsAdopter`、`api-inputs` |
| 讀取與下載(下載之 invalid 與存檔一致;讀取辨識只有本體之單位;讀取跟隨符號連結與目錄連結;根層無法判定之連結依有無分桶分流;無分桶者不讀子資料夾;下載與存檔之失敗分類共用) | 完成(1.0.2:主控裁示;第838項②與外審 B1、B2;1.0.24:後二項) | SRC-UNIT-11 | `api-units`、`api-unitsAdopter`、`api-unitsSettings` |
| 同步(含測試輔助 `stopAtSyncDone`;一輪開始前停止者不執行該輪;`syncDone` 送出前即放開,回調內 `run()` 立即開新輪;停止後再 `run()` 者於舊輪結束後立即開新輪) | 完成(1.0.2:R11;1.0.24:開始前停止;1.0.25:後二項) | SRC-SYNC-1 | `unit-sync`(含隨機排程 `test/tools/syncSchedule.mjs`)、`api-units` |
| 選項(家族對 dspec 之單一實作;proxy 拒收;timeGrace 非負安全整數;`debug`、`funLog` 最後讀;`onTrace` 非函數者 debug 時警告;端點可照所給;設定之檢查與逐鍵快照用 wsemi 之 `getOptReader`、`chkValues`) | 完成(1.0.2:R5;1.0.25:`debug` 至端點;晚於 1.0.25:末項) | SRC-OPT-1~9 | `unit-opts`、`api-inputs` |
| 文件(R6 逐列檢核在 obtain、R7 計數核對之範例、R10 全史全部重取之寫法) | 完成 | rulebook_users | README、`toyAdapters.mjs` |

- 日期處理(G-5):套件內無自寫曆法運算(rfc850 之世紀規則刻意保留);`test/tools/toyAdapters.mjs` 之日/月列舉亦改用 wsemi.
- 測試:`npm test` 335 案全綠(18 檔,2027-01-03;Linux 容器同日 332 案通過,3 案依平台略過).變異 278 項:本輪新增或受改動影響之 23 項全數殺死;其餘 255 項於先前各輪全數殺死,本輪以 `--check` 核對錨點與語法(278 項皆合).清單 `test/tools/mutations.mjs`,跑器 `test/tools/mutate.mjs`.本套件無瀏覽器 e2e,改動範圍 → 測試檔之對照:任何 `src/`、`test/tools/` 改動一律全跑(數秒).
- 使用端之相容(第838項,2026-12-03):以本輪之包取代三個使用端複本之 `node_modules` 後,日報型 84/84、全史型 78/78、分頁型 83/83(取代前基準同數),無須改其測試;影響見 `rulebook_users.md`〈第838項對使用端之影響〉⑮⑯.第846項同法(改前版/改後版各跑):三者前後皆 84/78/83,使用端無須改動.

## sn1902 修正輪(2026-12-29)

- 盤查所列與任務所附各項:寫入路徑、回呼、選項檢查、表頭讀取、帶帳密之網址皆重現成立並修正;重試等待之溢位與 `syncDone` 回呼內再執行兩項於 1.0.25 已處理,不成立.
- 有效輸入之結果不變:以隨機來源對拍改前改後 1,200 組(4 種子)無一處不同.
- 使用端之影響與以本版跑三者 `unit-*`、`api-*` 之結果見 `rulebook_users.md`〈晚於 1.0.25 之影響〉;刻意不套之同形站點見 SRC-OPT-9、SRC-CB-1~4、SRC-PATH-1.

## fh1951 修正輪(2026-12-31,晚於 1.0.26)

- 時差時鐘之 `dayOf` 先判有限數(SRC-ADP-2);已存資料而資料集無列之單位,回空之每一條路徑皆記入 `missing`(SRC-UNIT-3);設定逐鍵取快照,讀取拋錯者指明該鍵(SRC-OPT-9);停止後才登記之 `onStop` 回呼同步拋錯者不影響該輪(SRC-SYNC-1).
- 只改文件:分桶於單位列出後判定(SRC-PATH-1);`signal.onTrace` 優先於執行參數之 `onTrace`;`recheckMissing` 只重驗 `'unconfirmed'` 記號與資料集無列者.
- 使用端之影響見 `rulebook_users.md`〈晚於 1.0.26 之影響〉(只核對原始碼,未以本版跑其測試).
- 驗證:全套 277 案全綠;改動行之機械變異 71 項,首輪殺死 66 項,補強 `api-unitsRepair` 之案後 4 項轉為殺死,1 項等價(`Symbol` 之說明文字).

## ds1788 修正輪(2027-01-01,晚於 1.0.27)

- `readFdWrite` 之收拒與 wsemi 建立資料夾之函數相同(SRC-PATH-1);`runSave`、`runRead` 可給 `rootName`(SRC-UNIT-12 ⑦);跟隨轉址不等待原本體之取消(SRC-REQ-6);`callLog` 改用 wsemi `pm2resolve`(SRC-REQ-11);變異跑器於植入後先解析語法,另有 `--check`(回饋 #15).
- 只改文件:測試註解所引之帳本檔名改為該條所在分冊(語法樹相同).
- 驗證:全套 283 案全綠;改前改後以 800 組隨機情境與 35 筆名稱對拍,無一處不同;改動行之機械變異 39 項,殺死 38 項,1 項等價.使用端之影響見 `rulebook_users.md`〈晚於 1.0.27 之影響〉.

## 自訂分類與事件之修正輪(2027-01-03,晚於 1.0.28)

- 請求端:來源自訂之分類名(SRC-REQ-13)、分類之 `halt: 'none'`(SRC-REQ-14)、`result` 與 `retry` 事件之 `code`、`gate` 事件只在曾等待時送出(SRC-REQ-8).
- 路徑:接於資料根目錄者一律經 `pathIn`(SRC-PATH-2);互斥之鍵之大小寫摺疊改用 wsemi `foldFileName`(SRC-UNIT-1).
- 改用共用函數:`showCode`(wsemi `strTruncate`、`maskDiagCtrl`)、讀檔失敗之代碼(wsemi `getDiagBriefErr`)、測試輔助 `netGuard`(w-package-tools `installNetGuard`).請求端之連線錯誤碼(`src/request.mjs` 之 `errCode`)與寫檔失敗之代碼(`src/unitStore.mjs` 之 `codeOfError`)未改用:共用函數之代碼清單不含部分 TLS 與連線層代碼(回饋 #17).
- 驗證:改前改後以 4,000 組隨機請求情境、756 筆單位檔路徑、20,037 筆代碼對拍,只有上列各項所述之不同;改動行之機械變異 174 項,首輪殺死 164 項,補案後 5 項轉為殺死,5 項等價;五個使用端以本版原始碼各跑其全套,因本輪改動轉紅 2 案(皆為其測試斷言須更新).使用端之影響見 `rulebook_users.md`〈晚於 1.0.28 之影響〉.

## 已知缺口與待辦

- 經 `env.fetch` 取得之鉤子不能宣告自訂分類:底層建立請求端時不帶 `kinds`,鉤子回傳自訂名者歸 `unknownFormat`;維持現況,有實際需求時再加(回饋 #16、#20).
- 各使用端之正式改用(依 `rulebook_users.md` 之影響表移除權宜;第838項之 ⑮⑯ 為選配之清理)由各使用端之實作輪進行.
- 已知限制(既有,未改):分桶夾名之大小寫別名讀取不列(SRC-UNIT-11);closed、notListed、unconfirmed 而已存資料為 0 鍵者 replace 記 shrunk(nOld 0)、merge 不記(SRC-UNIT-3).刻意維持(2026-12-31):outOfWindow 而已存之檔不合格但可解析者記 `unavailable`,不記 `unrepaired`,亦不納入縮減回報——來源已不提供該單位,無從重取,原檔保留.
- `rulebook_contract.md` 已於 2026-12-30 依類型分冊(`rulebook_request.md`、`rulebook_unit.md`).
- rfc850-date 之兩位數年依年份(非完整時刻)比較 50 年界:恰超過 50 年零數秒者仍取未來之世紀(第846項前後行為相同;`Retry-After` 之實務值遠低於此,未改).
- 檔案符號連結之讀取只以替身驗(本機無建立之權限);真實之檔案符號連結待有權限之環境(Linux 或開發人員模式)重跑 `api-unitsAdopter`〈第838項〉(該案於可建立時自動改用真連結).
- 每輪全驗已存單位(解壓並 `checkStored`)之成本未量測(設計報告 R16);長歷史之使用端改用時量測.

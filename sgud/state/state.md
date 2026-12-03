# 狀態

本檔記載當前已開發功能之最新狀態(現況,不寫過程);藍圖見 `sgud/rule/rulebook.md`(索引)、`rulebook_contract.md`(底層之契約)、`rulebook_users.md`(各使用端之對應).

## 版本與發布

- `package.json` 之 version 為 1.0.4,已發布版即含採用端回饋 R1~R12、下載／讀取之分類與第838項(發布由使用者之流程,本套件不自行升版).工作樹另含第846項(日期處理改用 wsemi;`wsemi` 之相依下限 `^1.9.97`),待發布.只依 wsemi(Level 4;不宣告 dayjs).
- 第846項之 dist 已重建(2026-12-03);`npm pack` 之包於乾淨目錄安裝後:UMD 與 `src/WDwdataSource.mjs` 之匯出相同(27 個),`test/tools/` 七個工具可深層取用,`parseRetryAfter` 之日期結果兩入口一致(見 `exp/experience.md` 同日條).
- 建置:`toolg/gDistRollup.mjs` 產 `dist/w-dwdata-source.umd.js`(UMD,具名匯出;外部模組 path、fs、zlib、crypto).`npm pack` 之包於乾淨目錄安裝後,UMD 與 `src/WDwdataSource.mjs` 之匯出相同(27 個),`test/tools/` 七個工具(含 `syncStop`)可深層取用,ESM 與 UMD 之 `timeGrace` 讀取與 `runSave` 之拒收一致(2026-12-03,1.0.2 之內容).

## 各功能

| 功能 | 狀態 | 帳本 | 測試 |
|---|---|---|---|
| 公開面(27 個匯出) | 完成 | SRC-API-1、2 | `unit-exports` |
| Retry-After(整數秒、三種 HTTP 日期、多值;日期驗證用 wsemi) | 完成(第846項) | SRC-REQ-3、G-5 | `unit-retryAfter` |
| 請求端(分類、classifyStatus、重試、停抓、本體上限、轉址、逾時) | 完成 | SRC-REQ-1~8 | `api-request` |
| 以鍵節制(間隔取較大者、在途上限、冷卻跨輪、時基分開;同一注入之時鐘跨呼叫共用,他份副本亦共用) | 完成(1.0.2:R3) | SRC-REQ-4、7 | `unit-gate`、`api-request`、`api-unitsAdopter` |
| 單位檔(表頭 v2;只有本體為壞檔;只寫表頭) | 完成(1.0.2:R8、R4) | SRC-STORE-1、2 | `unit-unitStore` |
| 鉤子之定義與驗證、時差時鐘、契約檢查工具(keysOf 以 codes 為 null 驗、merges 三份本體之鍵形狀) | 完成(1.0.2:R1) | SRC-ADP-1~4 | `unit-adapter` |
| 單位迴圈、依鍵提交、寫前驗、結果物件(failed 之 request;unrepaired;env.stored 系列;env.shared;請求標籤;isOpen 之 stored 與只更新表頭;obtain 之 fetchedAt;已存資料而回空 transient 者回報縮減,outOfWindow 照舊 unavailable) | 完成(1.0.2:R2、R4、R8、R9、R12;第838項①) | SRC-UNIT-1~14(第838項:SRC-UNIT-3) | `api-units`、`api-unitsAdopter` |
| 讀取與下載(下載之 invalid 與存檔一致;讀取辨識只有本體之單位;讀取跟隨符號連結與目錄連結;根層無法判定之連結依有無分桶分流) | 完成(1.0.2:主控裁示;第838項②與外審 B1、B2) | SRC-UNIT-11 | `api-units`、`api-unitsAdopter` |
| 同步(含測試輔助 `stopAtSyncDone`) | 完成(1.0.2:R11) | SRC-SYNC-1 | `unit-sync`、`api-units` |
| 選項(家族對 dspec 之單一實作;proxy 拒收;timeGrace 非負安全整數) | 完成(1.0.2:R5) | SRC-OPT-1~8 | `unit-opts` |
| 文件(R6 逐列檢核在 obtain、R7 計數核對之範例、R10 全史全部重取之寫法) | 完成 | rulebook_users | README、`toyAdapters.mjs` |

- 日期處理(G-5):套件內無自寫曆法運算(固定時差換算與 rfc850 之世紀規則刻意保留);`test/tools/toyAdapters.mjs` 之日/月列舉亦改用 wsemi.
- 測試:`npm test` 150 案全綠(10 檔).變異 142 項:141 項殺死,N21 為 Windows 上之等價變異(路徑中段為檔時 Windows 回 ENOENT 而非 ENOTDIR;Linux 上方有鑑別力).清單 `test/tools/mutations.mjs`,跑器 `test/tools/mutate.mjs`.本套件無瀏覽器 e2e,改動範圍 → 測試檔之對照:任何 `src/`、`test/tools/` 改動一律全跑(數秒).
- 使用端之相容(第838項,2026-12-03):以本輪之包取代三個使用端複本之 `node_modules` 後,日報型 84/84、全史型 78/78、分頁型 83/83(取代前基準同數),無須改其測試;影響見 `rulebook_users.md`〈第838項對使用端之影響〉⑮⑯.第846項同法(改前版/改後版各跑):三者前後皆 84/78/83,使用端無須改動.

## 已知缺口與待辦

- 各使用端之正式改用(依 `rulebook_users.md` 之影響表移除權宜;第838項之 ⑮⑯ 為選配之清理)由各使用端之實作輪進行.
- 已知限制(既有,未改):分桶夾名之大小寫別名讀取不列(SRC-UNIT-11);closed、notListed、unconfirmed 而已存資料為 0 鍵者 replace 記 shrunk(nOld 0)、merge 不記(SRC-UNIT-3).待主控裁示:outOfWindow 不納入縮減回報(第838項報告〈需裁示〉1).
- rfc850-date 之兩位數年依年份(非完整時刻)比較 50 年界:恰超過 50 年零數秒者仍取未來之世紀(第846項前後行為相同;`Retry-After` 之實務值遠低於此,未改).
- 檔案符號連結之讀取只以替身驗(本機無建立之權限);真實之檔案符號連結待有權限之環境(Linux 或開發人員模式)重跑 `api-unitsAdopter`〈第838項〉(該案於可建立時自動改用真連結).
- 每輪全驗已存單位(解壓並 `checkStored`)之成本未量測(設計報告 R16);長歷史之使用端改用時量測.

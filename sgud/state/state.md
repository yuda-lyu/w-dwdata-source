# 狀態

本檔記載當前已開發功能之最新狀態(現況,不寫過程);藍圖見 `sgud/rule/rulebook.md`(索引)、`rulebook_contract.md`(底層之契約)、`rulebook_users.md`(各使用端之對應).

## 版本與發布

- 已發布 1.0.1(`package.json` 之 version;發布由使用者之流程,本套件不自行升版).工作樹為 1.0.2 之內容(採用端回饋 R1~R12 與外審之修正),待發布.只依 wsemi(Level 4).
- 建置:`toolg/gDistRollup.mjs` 產 `dist/w-dwdata-source.umd.js`(UMD,具名匯出;外部模組 path、fs、zlib、crypto).`npm pack` 之包於乾淨目錄安裝後,UMD 與 `src/WDwdataSource.mjs` 之匯出相同(27 個),`test/tools/` 七個工具(含 `syncStop`)可深層取用,ESM 與 UMD 之 `timeGrace` 讀取與 `runSave` 之拒收一致(2026-12-03,1.0.2 之內容).

## 各功能

| 功能 | 狀態 | 帳本 | 測試 |
|---|---|---|---|
| 公開面(27 個匯出) | 完成 | SRC-API-1、2 | `unit-exports` |
| Retry-After(整數秒、三種 HTTP 日期、多值) | 完成 | SRC-REQ-3 | `unit-retryAfter` |
| 請求端(分類、classifyStatus、重試、停抓、本體上限、轉址、逾時) | 完成 | SRC-REQ-1~8 | `api-request` |
| 以鍵節制(間隔取較大者、在途上限、冷卻跨輪、時基分開;同一注入之時鐘跨呼叫共用,他份副本亦共用) | 完成(1.0.2:R3) | SRC-REQ-4、7 | `unit-gate`、`api-request`、`api-unitsAdopter` |
| 單位檔(表頭 v2;只有本體為壞檔;只寫表頭) | 完成(1.0.2:R8、R4) | SRC-STORE-1、2 | `unit-unitStore` |
| 鉤子之定義與驗證、時差時鐘、契約檢查工具(keysOf 以 codes 為 null 驗、merges 三份本體之鍵形狀) | 完成(1.0.2:R1) | SRC-ADP-1~4 | `unit-adapter` |
| 單位迴圈、依鍵提交、寫前驗、結果物件(failed 之 request;unrepaired;env.stored 系列;env.shared;請求標籤;isOpen 之 stored 與只更新表頭;obtain 之 fetchedAt) | 完成(1.0.2:R2、R4、R8、R9、R12) | SRC-UNIT-1~14 | `api-units`、`api-unitsAdopter` |
| 讀取與下載(下載之 invalid 與存檔一致;讀取辨識只有本體之單位) | 完成(1.0.2:主控裁示) | SRC-UNIT-11 | `api-units`、`api-unitsAdopter` |
| 同步(含測試輔助 `stopAtSyncDone`) | 完成(1.0.2:R11) | SRC-SYNC-1 | `unit-sync`、`api-units` |
| 選項(家族對 dspec 之單一實作;proxy 拒收;timeGrace 非負安全整數) | 完成(1.0.2:R5) | SRC-OPT-1~8 | `unit-opts` |
| 文件(R6 逐列檢核在 obtain、R7 計數核對之範例、R10 全史全部重取之寫法) | 完成 | rulebook_users | README、`toyAdapters.mjs` |

- 測試:`npm test` 138 案全綠(10 檔;連跑 5 次、發布包解開之目錄 1 次).變異 109 項:108 項殺死,N21 為 Windows 上之等價變異(路徑中段為檔時 Windows 回 ENOENT 而非 ENOTDIR;Linux 上方有鑑別力).清單 `test/tools/mutations.mjs`,跑器 `test/tools/mutate.mjs`.
- 使用端之相容:以最終之包取代三個使用端複本之 `node_modules` 後,全史型 71/71、分頁型 77/77 綠;日報型依 `rulebook_users.md`〈1.0.2 對使用端之影響〉①②調整其測試後 79/79;⑬⑭ 無須再改其測試(2026-12-03).

## 已知缺口與待辦

- 各使用端之正式改用 1.0.2(依 `rulebook_users.md` 之影響表移除權宜)由各使用端之實作輪進行.
- 每輪全驗已存單位(解壓並 `checkStored`)之成本未量測(設計報告 R16);長歷史之使用端改用時量測.

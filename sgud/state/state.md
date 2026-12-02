# 狀態

本檔記載當前已開發功能之最新狀態(現況,不寫過程);藍圖見 `sgud/rule/rulebook.md`.

## 版本與發布

- `package.json` 之 version 1.0.0(尚未發布;發布時由使用者之流程升 1.0.1).只依 wsemi(Level 4).
- 建置:`toolg/gDistRollup.mjs` 產 `dist/w-dwdata-source.umd.js`(UMD,具名匯出;外部模組 path、fs、zlib、crypto).`npm pack` 之包於乾淨目錄安裝後,UMD 與 `src/WDwdataSource.mjs` 之匯出相同(27 個),`test/tools/` 可深層取用(2026-12-03).

## 各功能

| 功能 | 狀態 | 帳本 | 測試 |
|---|---|---|---|
| 公開面(27 個匯出) | 完成 | SRC-API-1、2 | `unit-exports` |
| Retry-After(整數秒、三種 HTTP 日期、多值) | 完成 | SRC-REQ-3 | `unit-retryAfter` |
| 請求端(分類、classifyStatus、重試、停抓、本體上限、轉址、逾時) | 完成 | SRC-REQ-1~8 | `api-request` |
| 以鍵節制(間隔取較大者、在途上限、冷卻跨輪、時基分開) | 完成 | SRC-REQ-4 | `unit-gate`、`api-request` |
| 單位檔(表頭 v2:fmt、endpoint、sha256) | 完成 | SRC-STORE-1、2 | `unit-unitStore` |
| 鉤子之定義與驗證、時差時鐘、契約檢查工具 | 完成 | SRC-ADP-1~3 | `unit-adapter` |
| 單位迴圈、依鍵提交(replace、merge)、寫前驗、結果物件 | 完成 | SRC-UNIT-1~12 | `api-units` |
| 同步 | 完成 | SRC-SYNC-1 | `unit-sync`、`api-units` |
| 選項(家族對 dspec 之單一實作;proxy 拒收) | 完成 | SRC-OPT-1~8 | `unit-opts` |

- 測試:`npm test` 104 案全綠(9 檔;連跑 5 次、發布包解開之目錄 1 次);計時相關 4 檔(64 案)單獨連跑 20 次皆綠.變異 53 項全數殺死(清單見 `exp/experience.md`〈2026-12-03 變異〉).
- 內部複審(唯讀子代理)33 條之處置:缺陷 F1~F13 已修並各補測試與變異;F14(縮減之解除)以文件載明手動刪檔之途徑(帳本 SRC-UNIT-13、README);F15、F16 載入 JSDoc 與帳本為已知限制.
- 鉤子之適用驗證(不交付):以全史型原型之解析器與實查夾具寫最小來源轉接,經 `runSave` → `runRead` 存讀往返一致、全史只一請求、第二輪只重取開放中之月(2026-12-03,任務暫存夾).

## 已知缺口與待辦

- 各使用端之正式改用(日報型之第一個採用者、全史型、分頁型)於下一輪;本輪只以玩具來源與暫存夾之轉接驗證鉤子形狀.
- 每輪全驗已存單位(解壓並 `checkStored`)之成本未量測(設計報告 R16);長歷史之使用端改用時量測.
- 公開面另增之 `RUN_KEYS`、`SAVE_KEYS`、`showId` 與冷卻預設值(`timeHaltCooldown` 600000)待主控核可(本輪報告〈需裁示〉).

# 規則帳本:各使用端之對應

使用端為 w-dwdata 家族之來源型套件.本檔記各使用端以何種鉤子形狀接入、遷移時須注意之事;正式改用於各使用端之實作輪進行,本套件不含其來源之邏輯.

## 形狀與對應(1.0.0)

| 使用端之形狀 | commit | 單位與分桶 | obtain 之要點 | 本套件之契約測試(玩具來源) |
|---|---|---|---|---|
| 日報型(每單位一請求、回應原樣為本體) | `replace` | 日;`bucketOf` 取年 | 每單位 `env.fetch` 一次;空回應交 `classifyEmpty`(休市 `closed`、未上市 `notListed`、未公布 `transient`、已過寬限而不明 `unconfirmed`、窗外 `outOfWindow`);交易日曆等輔助資料之快取放 `env.fdSource` 下由來源自理 | `toyAdapters.mjs` 之 `makeDailyAdapter`;`api-units`〈日單位原樣快照〉 |
| 全史型(一請求取全史再分月) | `merge` | 月;無分桶或取年 | 全史只請求一次並存於 `env.cache`(失敗亦快取);全史之最早日須涵蓋來源已知之最早日,否則回 `{ kind: 'invalid' }`(不完整之回應不當成功,H1);本體存該月之來源原列;當月 `isOpen` | `makeMonthlyAdapter`;`api-units`〈月單位一請求取全史再分月〉;另於任務暫存夾以全史型原型之解析器與實查夾具跑通存讀往返(見 `state.md`) |
| 分頁型(一查詢可跨多年、分頁) | `merge` | 年 | 以 `env.needed` 合併相鄰之缺年為一個查詢範圍;分頁與跨頁去重(依列之穩定鍵)在 obtain 內;市場起始前之年為 `notListed`;跨年公布之開放判斷由來源之 `isOpen` 定 | `makeYearlyAdapter`;`api-units`〈年單位相鄰缺年一請求、分頁〉 |
| 只用請求層者 | — | — | `createRequester`(`gateKeyOf` 可設全域鍵;`redirect: 'sameOrigin'`;`classifyStatus` 可依本體判限流或帶 `halt: 'source'`) | `api-request` |

## 自骨架遷移(第一個採用者之 `src/core/`)

- 節制之選項名 `timeInterval` → `timeRequestGap`;各執行參數之預設改由來源以 `readRun(rd, defaults)` 給.
- `opt.proxy` 給了即拒(`rejectProxy`);進度紀錄與同步之錯誤不含資料名稱(`createSync` 之 `label` 只收代號).
- 鉤子:`report` → `dir`(段陣列)與 `bucketOf`;`buildRequest`、`classifyBody` → 單一之 `obtain(unit, env)`(內以 `env.fetch(req, classify)`);`measure` → `keysOf`(依鍵提交);`listUnits` 回之單位不再帶 `parts`;`rowsOf` 多一個 `range` 參數(下載與讀取之逐列裁切由來源做);時區改 `clock`(`fixedOffsetClock(480)`).
- 表頭 v1 → v2(加 `fmt`、`endpoint`、`sha256`,`origin` 改 `endpoint`):舊檔一律視為壞檔重抓;骨架未發布,無既有資料之遷移問題.
- 結果物件:`shrunk` 之欄位改為 `{ nOld, nNew, nLost }`(鍵數);新增 `added`、`changed`、`notInResponse`、`nUnchanged`、`haltedKeys` 與 `status: 'anomaly'`;`haltedSources` 保留.
- 既有家族套件(其他來源型)之遷移另排;不可由來源重建之舊檔,先離線轉換、驗證後再切換,不得先刪.

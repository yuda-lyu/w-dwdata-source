# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

## 2026-12-03 新建(1.0.0)

- **以假時鐘測計時之關鍵:等待一律經 `timers.timeout` 並於開始前發事件**.請求逾時、重試等待、節制等待、同步之間隔皆經注入之 timers;等待前發 `wait`(節制)或 `retry`(重試)事件,測試以 `test/tools/fakeTimers.mjs` 之 `traceAdvance` 依事件把假時鐘推進至「該等待之到期時刻」(不是累加 ms,並行之多個等待才不會重複推進).自動推進之 `sleep`(呼叫即前進)會連帶觸發在途請求之逾時計時器,故不採.
- **可中斷之等待**用 `timeout`＋`cancel`＋`signal.onStop`,不用 `Promise.race(sleep, stop)`:後者於真時鐘下留下未取消之 `setTimeout`,stop 後行程仍被拖住至多 `timeRetryMax`.`api-units`〈同步之stop於重試等待中生效〉以 `clock.pending() === 0` 守住(變異 M30).
- **節制之狀態依時基分開**:假時鐘之冷卻若寫入真時鐘之狀態,會使同行程之他測試被擋;以 `timers.base`(真時鐘為 `'real'`,其餘為物件本身)分表.測試仍須 `beforeEach` 呼叫 `resetGates()`(真時鐘之冷卻在同一行程內跨案有效).
- **測試之競態**:`createSync` 之 stop 測試若讓該輪以 `setImmediate` 自行結束,`waitUntil` 之第一次輪詢(1 毫秒真實計時器)晚於該輪結束,`syncDone` 已發出而誤判為缺陷;改為由測試持有放行函數,stop 後才放行.
- **串流之本體上限**:Node 之 http 伺服器於 `writeHead` 後 `end(body)` 不帶 Content-Length(分塊傳送),可直接測串流計量;要測「讀取中即中止」須另起只 `write` 不 `end` 之伺服器,並以真實計時器之上限防懸置.
- **Git Bash 之 tar 讀 `C:/…` 會報 `Cannot connect to C:`**,加 `--force-local`.
- **merge 之底層守門**:來源之 `mergeBodies` 若丟失舊鍵,底層以「合併後之鍵須恰為新舊之聯集」擋下(`mergeError`,不寫);此條須有「故意寫錯之 mergeBodies」之案才殺得死變異(M19).

- **唯讀複審抓到之形狀**(皆已修):async 之觀察回調經包裝後吃掉回傳值,rejection 成未處理(包裝須 `return onTrace(e)`);無法讀取(被占用)之檔被當壞檔而重抓覆寫,merge 型因此丟舊鍵(改為 `readError` 不寫);端點不符或雜湊不符之舊檔不作守門基準(改為本體仍過 `checkStored` 者作基準);`keysOf` 收空 Set 解析之 parsed 時鍵不全(須取之單位改以 codes 為 null 重驗);`readRun` 允許之整數上限大於請求端者使請求端於迴圈內才拋(改為一致).

## 2026-12-03 變異(53 項全數殺死)

鏡像根:複製 `src`、`test`、`package.json` 至 `./tmp/<案>/mirror`(裸名匯入向上解析至套件之 `node_modules`),逐項替換一處後以 `mocha --parallel "test/*.test.mjs" --timeout 15000` 跑全套(單案行程逾時 30 秒),錨點須恰出現 1 次;改碼後錨點會變(M04、M21、M31 曾因修正而錨點不符,已更新),每次改碼後全部重跑.M27 之全套含以真時鐘真等 Retry-After 之案,逾單案上限,改只跑 `api-request`(以假時鐘斷言)即殺死.

| id | 檔 | 變異(重現之底稿行為或缺陷) | 殺死之案(之一) |
|---|---|---|---|
| M01 | units | replace 只比數量(底稿之 measure;R1 等量換鍵) | 依鍵提交replace |
| M02 | units | merge 不記 notInResponse | merge不刪舊鍵 |
| M03 | units | 不寫前驗(R6) | X12、單月不合格只該月失敗 |
| M04 | units | 位元組相同照寫 | 依鍵提交replace(表頭不變) |
| M05 | unitStore | 不核 SHA-256(R2) | 表頭寫入失敗、X13 |
| M06 | unitStore | 不核端點(R39) | endpoint不同、X13 |
| M07 | units | 忽略 isOpen | 一請求存多個月 |
| M08 | units | recheckMissing 無效(G2) | G2 |
| M09 | units | 單位失敗即停(G3) | G3、限流只停同鍵 |
| M10 | units | 停抓擴及他鍵 | 限流只停同鍵 |
| M11 | gate | 間隔不取較大者(R13) | 同鍵之間隔取前後兩者之較大者 |
| M12 | gate | 無在途上限(R33) | 在途上限1 |
| M13 | retryAfter | 不收 rfc850(R26) | rfc850-date |
| M14 | request | 串流不計量(X10) | 本體上限 |
| M15 | request | 跟隨跨源轉址(X17) | 轉址 |
| M16 | request | 重試等待不可中斷(R12) | stop於重試等待中生效 |
| M17 | sync | stop 不呼叫 onStop | stop |
| M18 | opts | 不拒 proxy(R9) | rejectProxy |
| M19 | units | 不驗合併後之鍵 | 底層守住不刪舊鍵 |
| M20 | units | 無 anomaly(R15) | 依鍵提交replace |
| M21 | request | 不經 classifyStatus(R4) | classifyStatus可見本體 |
| M22 | adapter | 時差無效(X1) | fixedOffsetClock |
| M23 | units | 讀取不依範圍 | runRead(範圍外之記號不列) |
| M24 | sync | 重入 | 上一輪未結束時到點之輪略過 |
| M25 | units | env.needed 為空(X2) | 相鄰缺年一請求 |
| M26 | request | 退避不加倍 | 5xx重試 |
| M27 | request | Retry-After 過長不停抓 | 429帶Retry-After |
| M28 | gate | 冷卻一律等待 | 冷卻 |
| M29 | units | 新單位不記 added(R15) | 首次全存 |
| M30 | timers | stop 時不取消計時器 | 同步之stop於重試等待中生效 |
| M31 | units | 無法讀取當壞檔 | 檔案存在而無法讀取者記readError |
| M32 | units | 壞檔不作守門基準 | 端點改變或雜湊不符之舊檔仍作為基準 |
| M33 | units | 守門時位元組相同不重寫表頭 | X13、端點改變… |
| M34 | units | netFailTimes 無效 | 同鍵連續netFailTimes次連線失敗即停 |
| M35 | units | 執行內不停同來源 | classifyStatus帶halt:source(冷卻為0) |
| M36 | request | 退避無上限 | 退避之上限 |
| M37 | request | 429 重試前不設冷卻 | 同鍵之他呼叫者亦等待 |
| M38 | gate | 在途上限不取最小 | 在途上限不同者取最小 |
| M39 | units | refetchRecent 取最舊 | refetchRecent只重取範圍內最近之單位 |
| M40 | units | recheckMissing 不重取資料集無列者 | 同上 |
| M41 | units | 不驗 changed | mergeBodies之changed含非兩者皆有之鍵 |
| M42 | units | 不驗 keysOf | 鉤子之不合皆歸固定之失敗分類 |
| M43 | units | 讀取不核分桶 | runRead只讀分桶與bucketOf相符之檔 |
| M44 | request | 冷卻無上限 | 冷卻至多24小時 |
| M45 | request | 503 不依 Retry-After | 同上 |
| M46 | request | 無 Location 照跟隨 | 轉址: 無Location者不跟隨 |
| M47 | request | 轉址次數上限改變 | 同上(至多5次) |
| M48 | request | 本體未收完仍交 classifyStatus | 本體未收完者不交classifyStatus |
| M49 | sync | 吃掉回調之回傳值 | async之觀察回調reject不成為未處理之拒絕 |
| M50 | units | rowsOf 錯誤原文外露 | rowsOf拋錯 |
| M51 | units | 舊本體以空 Set 解析 | keysOf收codes為null之parsed |
| M52 | units | 無 stopped 旗標 | stop |
| M53 | units | 第一段不檢 stop | 第一段中途停止即不再讀檔亦不請求 |

# 回饋

任務結束時對自有套件、全域技能、全域設定之調整提案,一條一列(日期、類別、對象、內容、依據).回饋只是紀錄與提案,實際修改走通報管道.

| 日期 | 類別 | 對象 | 內容 | 依據 |
|---|---|---|---|---|
| 2026-12-03 | 全域技能 | role-coder-for-test(references/timer-tests.md) | 假時鐘之推進宜「依等待事件推進至該等待之到期時刻」(`advanceTo(mono + ms)`),不宜「每次 sleep 即累加推進」:後者於並行之多個等待時重複推進,且會連帶觸發在途請求之逾時計時器;另「可中斷之等待」宜以 `timeout`＋`cancel`＋停止訊號實作,`Promise.race(sleep, stop)` 於真時鐘下留下未取消之計時器而拖住行程.建議於計時器之測試一節補此二點與範例(本套件 `test/tools/fakeTimers.mjs` 之 `traceAdvance`). | `test/tools/fakeTimers.mjs`;`test/api-units.test.mjs`〈同步之stop於重試等待中生效〉(`clock.pending() === 0`,變異 M30 殺死) |

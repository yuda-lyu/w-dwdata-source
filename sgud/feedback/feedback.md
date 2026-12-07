# 回饋

任務結束時對自有套件、全域技能、全域設定之調整提案,一條一列(日期、類別、對象、內容、依據).回饋只是紀錄與提案,實際修改走通報管道.

| 日期 | 類別 | 對象 | 內容 | 依據 |
|---|---|---|---|---|
| 2026-12-03 | 全域技能 | role-coder-for-test(references/timer-tests.md) | 假時鐘之推進宜「依等待事件推進至該等待之到期時刻」(`advanceTo(mono + ms)`),不宜「每次 sleep 即累加推進」:後者於並行之多個等待時重複推進,且會連帶觸發在途請求之逾時計時器;另「可中斷之等待」宜以 `timeout`＋`cancel`＋停止訊號實作,`Promise.race(sleep, stop)` 於真時鐘下留下未取消之計時器而拖住行程.建議於計時器之測試一節補此二點與範例(本套件 `test/tools/fakeTimers.mjs` 之 `traceAdvance`). | `test/tools/fakeTimers.mjs`;`test/api-units.test.mjs`〈同步之stop於重試等待中生效〉(`clock.pending() === 0`,變異 M30 殺死) |
| 2026-12-03 | 全域技能 | role-coder-for-test(§10 變異之判讀) | 改碼加入第二道同義之守門(如迴圈拆兩段、各段皆檢 stop)後,原守門之變異會存活:測試只看最終結果(請求數、事件),第二道守門已擋下.建議補一條:結構改動後重跑全部變異;存活者先查「是否有冗餘之守門遮住」,測試改觀察被守門擋下之動作本身(讀檔次數、鉤子之呼叫數),不是加斷言於最終結果. | `test/api-units.test.mjs`〈第一段中途停止即不再讀檔〉;變異 M53 由存活轉殺死 |
| 2026-12-03 | 全域技能 | role-coder-for-test(references/sandbox-run.md 之守門模組) | 範本之解析守門對「全部解析」皆查:經沙箱外之執行器(帶測試鎖之包裝程式等)以 `NODE_OPTIONS` 起沙箱內之 mocha 時,執行器自身先被擋下而測試未跑;宜改為只查「父模組在沙箱內」者.另建議補連線守門之範本並註明:`net.connect` 以正規化之參數陣列呼叫 `Socket.prototype.connect`(第一個參數為陣列),只看物件之 `host` 會漏擋;以文件用之不可路由位址(TEST-NET)探測兩向後才採信.各套件各寫一份之形,宜由自有套件之共用工具提供. | 本套件 1.0.2 補輪之使用端複本驗證(守門重寫兩次,探測紀錄見任務報告) |
| 2026-12-03 | 自有套件 | 共用工具(候選:w-package-tools 或主控之工具夾) | 承上「各套件各寫一份之形」列:第838項再寫一份守門模組與換包腳本(第三次;解析守門只查父模組在複本內、連線守門含正規化參數陣列、`guard loaded` 紀錄、TEST-NET 兩向探測,另含以 robocopy 複製使用端→以 `npm pack` 之包取代 `node_modules/<本套件>`→以複本之根跑 `scripts.test`).建議抽為一支共用工具(參數:使用端根、包之路徑、輸出夾),各底層套件之使用端驗證直接呼叫. | 本輪之 `tmp/sv838/guard.mjs`、`mkcopies.mjs`(已清);1.0.2 補輪同形 |
| 2026-12-03 | 全域技能 | role-coder-for-validate(Step 6 漏做掃描之「改為嚴格」) | 「收嚴＋提示」新增或擴大一種異常回報時,宜先核對該回報所隱含之使用者處置:本套件之 `shrunk`/`notInResponse` 隱含「確認後刪檔重建」,首版把窗外(來源不再提供、刪後無從重取)亦報為縮減,會誘使使用者刪除不可再得之資料;由使用端複本之既有測試才攔下.建議補一句判準:回報之歸類須使其預設處置對每一格皆安全,不安全之格另歸(或維持)可辨識之分類. | `src/units.mjs` 空回應段(窗外段先於已存資料段);使用端複本日報型之 F15 首跑紅、改後綠 |
| 2026-12-03 | 全域技能 | dispatch-codex、dispatch-opencode(外審之派工) | 審查者於主責改碼期間讀檔,同一審查者之第二輪結論針對半途之版本(條目已修或與第一輪相反).建議派審前把被審之檔複製到唯讀之快照夾並令審查者只讀該夾,或於收件時記錄審查開始時之 `git diff` 雜湊以便判讀所見之版本. | 本輪外審 C 之兩輪輸出(`tmp/sv831/review/answer-C.md`,已清) |
| 2026-12-03 | 全域技能 | role-coder-for-test(references/sandbox-run.md) | 使用端複本裝相依時,npm 之新版冷卻期(`min-release-age`)對 lockfile 已釘之版本亦生效,`npm ci` 與 `npm install` 皆以 `ETARGET` 失敗,設定之排除樣式未放行.建議寫明作法:以 robocopy(`/XJ`)複製使用端現有之 `node_modules`,只換被驗之套件,改前版與改後版各跑一次;不放寬冷卻期.且 `npm ci` 失敗前約 3 分半,首次即應改道. | 本輪三個使用端複本之 `ci`、`install` 記錄(任務暫存,已清) |
| 2026-12-03 | 全域技能 | role-handler-for-command-windows | Bash 工具之指令中以雙反斜線寫 Windows 路徑,抵達 shell 時成單反斜線,其後接 `$變數` 者成為字面值而寫到錯之資料夾;robocopy 之離開碼 1(有複製)掩蓋之.建議於〈路徑〉節補此形狀與「帶變數之批次路徑以 node 腳本組裝」. | 本輪複製 `node_modules` 之首跑,寫入字面名 `users$n` 之資料夾後以腳本重做 |
| 2026-12-03 | 自有套件 | wsemi(候選) | 「毫秒 ↔ 固定時差之日期字串」(`dayOf`、`midnightOf`)wsemi 無對應,本套件以內建 `Date` 寫(`fixedOffsetClock`),他套件亦有同形之自寫換算;是否收錄由主控依函數歸屬判定,本套件不先行移動. | `src/adapter.mjs` 之 `fixedOffsetClock`;`rulebook.md` G-5 |

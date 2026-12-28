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

## 2026-12-03 採用端回饋 R1~R12 與外審(1.0.2)

- **修前紅之基準取工作樹之複本,不用 `git archive`**:`git archive` 之輸出依 `.gitattributes`/autocrlf 轉換換行,與工作樹之原位元組不同,變異之錨點與修前鏡像皆對不上;改以修改前把本批之檔複製到 `./tmp/<案>/pre/`(未入版控者與已有未提交改動者亦然).
- **同一注入之時鐘每次呼叫各包一層快照,冷卻即不共用**(R3):節制器依快照之 `base` 分表,快照再傳入時又包一層使 base 變成快照本身.改為已取之快照原樣回傳,且快照之登記置於 `globalThis[Symbol.for('w-dwdata-source.timers.v1')]`(同一行程內本套件之他份副本亦認得;外審 B 指出模組內之 WeakSet 使他份副本之快照分裂).測他份副本以 `import('../src/timers.mjs?copy=b')` 得另一個模組實例.
- **Windows 上「路徑中段為檔」回 ENOENT,不是 ENOTDIR**:把 ENOTDIR 歸不存在之變異(N21)於 Windows 為等價,Linux 上方有鑑別力;報告中標為平台相依之等價,不硬造案.
- **不合格之已存檔之判定之序**(R8):表頭與本體一致而只有端點不同之記號,以表頭之 state 為準(本體過記號之驗即可由新記號取代,不試作資料之基準——否則寬鬆之來源會把記號本體當成 0 鍵之舊資料而永遠 `shrunk`);大小或雜湊不符者表頭不可信,先試作資料之基準(寫到一半之新資料本體不失),不成者保留原檔記 `unrepaired`.兩位外審對「雜湊不符之合格記號」意見相反,採保守者(位元組非當初所寫,寬鬆之記號驗無從證明其內無資料).另:空 Set 驗過而完整解析不過之已存資料亦屬不合格(原只看 readUnit 之 bad).
- **一請求供多單位之快取,表頭之取得時刻要用請求之時刻**(R4):以「本單位開始處理之時刻」記取得時刻,處理中跨過月結束者之月中快照被記為月後取得而永遠略過.`env.fetch` 之結果帶 `fetchedAt`,來源以 `obtain` 回傳帶回,底層取較早者.
- **只更新表頭不得掩蓋待處置之異常**:`notInResponse` 者若照樣把取得時刻前進,開放中之單位即轉為不開放、其後不再回報;改為取得時刻不前進(位元組相同不寫表頭,合併有變者表頭沿用舊時刻).
- **第一段拆兩段(先讀完整報表、再判開放)後,第二段之 stop 檢查遮住第一段之 stop 檢查**:原測試只看請求數與事件,變異「第一段不檢 stop」存活(M53);改以包一層 `checkStored` 計數觀察「不再讀檔」.結構改動後須重跑全部變異,不能只跑新增者.
- **變異使等待懸置者**(冷卻一律等待,M28):全套中以真時鐘之案真等冷卻,單案 15 秒 ×數案逾行程 30 秒而無摘要(UNDECIDED);跑器之清單項加 `mochaTimeout`,只跑以假時鐘斷言之檔並縮短單案上限,使懸置之案於行程逾時前以失敗收場.
- **測試之捕捉要只取第一次**:「第一個單位之 isOpen 所見」之案寫成「值為 null 就再取」,其後之單位終會取到非 null,變異(isOpen 只見已掃描者)因而存活(N32);以 `undefined` 為未取之記號,只取第一次.
- **外審讀到改動中之檔**:審查者於主責改碼期間讀檔,同一審查者之第二輪結論針對的是半途之版本(部分條目已修、另提出與第一輪相反之建議).送審後至收件前宜凍結被審之檔,或於收件時以 `git diff` 對照審查者所見之版本再判讀.

變異(1.0.2 之補充;M01~M53 之錨點隨改碼更新):N01~N22 為 R1~R12,N23~N48 為外審所補之測試;全部 101 項中 100 項殺死,N21 為 Windows 上之等價.

## 2026-12-03 下載與讀取之分類(1.0.2 補輪,主控裁示)

- **讀取改列本體檔後,兩檔齊之單位會被列兩次**:列舉時以鍵去重(`seen`),並以「4 日各 3 列、id 不重複」之絕對數斷言守住;只比對「改前改後之讀取結果相同」測不出(兩者都重複).變異 N51(不去重)殺死.
- **使用端複本之守門須兩向探測後才採信**:①模組解析之守門只管「複本內之模組」所解析者(否則把複本外之執行器本身擋下,測試未跑);②連線之守門要涵蓋 `net.connect` 以正規化之參數陣列呼叫 `Socket.prototype.connect` 之形(第一個參數為陣列),只看物件之 `host` 會漏擋.探測以文件用之不可路由位址(TEST-NET)為外部目標,不對真實主機發連線;另以 `guard loaded` 之紀錄證明每個 worker 皆載入.
- 主控裁示「需裁示」之兩項併入同一版(使用端只連動一次).

## 2026-12-03 第838項:已存資料之單位而本輪回空之回報、讀取時以連結保存之單位

- **新增一種「回報」前,先問使用者看到後之處置是否安全**:`shrunk`/`notInResponse` 隱含「確認來源已刪 → 刪兩檔重建」(SRC-UNIT-13).首版依裁示之字面把一切空回應(含 `outOfWindow`)都報為縮減,日報型使用端之「窗外而只缺表頭之月記 unavailable」案轉紅才察覺:窗外之單位刪後無從重取,報縮減會誘使使用者刪掉不可再得之資料.改為 `outOfWindow` 照舊 `unavailable`,只有 `transient`(及原有三類)納入.
- **Windows 上 junction 之 `Dirent` 為 `isSymbolicLink()`、非 `isDirectory()`**(Node v24.22.1 實測);以 `Dirent` 篩選之列舉會靜默略過整個連結之分桶夾,而經路徑之 `readFile` 跟隨連結(存檔視為已存).本機建檔案符號連結為 EPERM、junction 不需權限:目錄連結以真 junction 測,檔案連結以 `fs.promises.readdir` 之替身(目錄項報為連結、磁碟上為一般檔)測,目標無法判定以 `stat`/`readFile` 之替身拋碼測.`fs.promises` 之方法為 writable、configurable,`units.mjs` 與 `unitStore.mjs` 以 `import fs from 'fs'` 取同一物件,測試內暫換可行(finally 還原).
- **使用端複本之驗收另以其真實鉤子寫只在複本之一次性案,舊版與新版各跑一次對照**:分頁型(當年整年消失)舊 `upToDate`/nPending 1 → 新 `anomaly`/`notInResponse 22`;日報型(年分桶夾改 junction)舊 readData 0 列而存檔 upToDate → 新 45 列同原位.使用端之既有測試皆無涉及之案(全綠不等於涵蓋).
- **外審 sol 抓到之形狀**(皆已修或記載):①把一類併入既有分支時,連帶繼承該分支對「0 鍵」「鍵不合(`|| []`)」之處置——0 鍵之 transient 原計 nPending,併入後毫無計數;鍵不合被當 0 鍵而靜默(改 `invalidKeys`,同 ok 段).②「無法判定即 reject」須限於可能遮住單位之項:根層無關之壞連結使無分桶之報表整份 reject(誤拒),而名稱像單位檔之分桶連結被當單位候選而漏讀(漏讀);以「未給 `bucketOf`(預設之 `NO_BUCKET`)即不可能有分桶夾」分流,名稱不足以判定分桶.③「位元組相同」測不到「以相同位元組重寫」:以 `statSync(…, { bigint: true })` 之 `ino` 與 `mtimeNs` 斷言未重寫(原子寫入換 ino、就地寫入改 mtime).④單位檔兩檔皆為連結時,一檔即可使單位入列,「只剩本體之連結」須另測.
- 變異:N57~N77 為本項(N70~N77 為外審所補);N05、N54、N55 之錨點隨改碼更新.

## 2026-12-03 第846項:日期處理改用 wsemi

- **`istime` 不收秒 60**(它驗牆鐘時刻,經 `Date` 往返),HTTP-date 容許閏秒:先以秒 00 驗日期與時分,秒另驗 ≤ 60.`Date.parse('YYYY-MM-DDTHH:mm:00Z')` 對 0000~0099 年不做兩位數年對映(`Date.UTC` 會),年份須補零至 4 位.
- **舊 `Date.UTC` 往返驗把 0000~0099 年一律判無效**(`Date.UTC(94, …)` 得 1994,往返不等);新版視為有效之過去日期(0).改前改後以 `parseRetryAfter` 隨機對拍(各年份域)界定差異,年份 1000~9999 之 20 萬組零差異.
- **日期字串以拼接組下月(`${y}-${m}`、`${next}-01T…`)比較,邊界年必錯**(`'100-01'`、`'10000-01'`);以「取得時刻之日 ≤ `getMonthLastDay(月)`」比較不需組下月,也沒有字串長度之陷阱(外審指出舊改法 `addMonth` 回 `''` 時之比較).
- **npm 之新版冷卻期(`min-release-age`)對「lockfile 已釘之版本」也生效**,`npm ci`、`npm install` 皆以 `ETARGET` 失敗;`min-release-age-exclude` 之 `wsemi`、`w-*` 未使其放行(本機實測).使用端複本改以 robocopy(`/XJ`)複製其現有 `node_modules`,只換 `node_modules/w-dwdata-source` 為本套件打包版,改前版/改後版各跑一次,不放寬冷卻期.
- **Bash 工具內以雙反斜線寫 Windows 路徑會被收成單反斜線**,`\$n` 遂成字面值而寫到錯之資料夾(robocopy 離開碼 1 仍表示「有複製」,不代表位置對).帶路徑變數之批次一律以 node 腳本組路徑.

## 2026-12-28 ds1728:外審 15 條之修正

- **以[第幾次查詢停止]觸發停止之測試,於新增一道停止檢查後會悄悄改驗別處**:`api-units`〈第一段中途停止〉原以 `stopped: () => ++n > 1` 觸發,互斥取得後多查一次停止,該案即停在新的檢查點而照樣全綠,第一段之檢查遂無案守住(清單變異 M53 由殺死轉為存活才發現).改為於 `listUnits` 返回時設停止旗標.停止之觸發一律用事件或鉤子,不用查詢次數;改動停止檢查之位置後須重跑全部清單變異.
- **呼叫端給之物件跨 `await` 使用者一律先取快照**:入口之檢測在 `await` 之前、讀取在其後時,其間之改動使未驗之值生效(`runRead` 於讀檔後才取 `dataset`、`runSave` 於各單位才取 `endpoints`).做法為入口一次讀出所列各鍵(`snapOf`)、陣列邊檢邊抄(`copyIf`),其後只用快照;參數改名為 `_ctx`、`_req` 使函數內再讀原物件者一眼可見.
- **對呼叫端之陣列用 `every` 驗、再 `Array.from` 抄**,空洞於驗時略過、抄後成為 `undefined`:先抄再驗,或逐索引邊驗邊抄;有個數上限者先查 `length`,再抄.
- **序列化之佇列(前一者完成才輪到)中,後者之停止須自行監看**:只在輪到後檢查停止,等待時間即等於前者之剩餘等待.做法為輪到之 Promise 與停止之 Promise 先到者勝,並記下[已放棄]使輪到時讓過、不佔名額;登記停止失敗者退回原行為(輪到時才檢).取消登記之函數由使用端提供,其拋錯不得改變等待之結果.
- **`Promise.resolve().then(() => runRound(…))` 使開始延後一個微任務**:開始前之觀察回調內停止者,仍會執行該輪;於 `then` 內再核對世代.
- **請求層之靜默改寫**(非 GET/POST 改送 GET、丟棄非字串本體)使錯誤之請求得到看似正常之回應:無法照送者拒收並指明欄位.
- **新舊對拍**以子行程各載入新舊 `src` 跑同一批輸入、輸出 JSON 比對,先植入三種差異(5xx 之重試條件、略過之計數、同步事件之輪次)確認驗得出來才採信 0 差異.

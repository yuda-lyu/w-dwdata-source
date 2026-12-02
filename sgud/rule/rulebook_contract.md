# 規則帳本:底層之契約

每條:規則 → 站點(程式之單一擁有者) → 測試(檔與案名之關鍵字) → 盤點指令.出處標設計報告之條號(X1~X20、R1~R41)與缺陷編號(G1、G2、G3、G13、H1).

## SRC-API 公開面

- **SRC-API-1 入口只匯出公開面**(X20):`src/WDwdataSource.mjs` 之具名匯出恰為——請求層 `parseRetryAfter`、`createRequester`;單位層 `defineAdapter`、`runSave`、`runDownload`、`runRead`、`fixedOffsetClock`;同步 `createSync`;選項 `readerOf`、`rejectOpt`、`rejectProxy`、`readRun`、`toEndpoint`、`readEndpoint`、`readEndpoints`、`readFdWrite`、`readFdRead`、`readDay`、`readDayRange`、`readRefetch`、`checkName`、`checkTimes`、`showCode`;時鐘 `realTimers`;**另增** `RUN_KEYS`、`SAVE_KEYS`(各入口之 `readerOf` 預讀鍵之單一來源,原則 4)與 `showId`(V20 ⑦ 之代號紀錄).`resetGates`、內部函數不匯出.測試:`unit-exports`.盤點:`node --input-type=module -e "import * as m from './src/WDwdataSource.mjs'; console.log(Object.keys(m).sort().join())"`.
- **SRC-API-2 不含特定來源之邏輯**:見 `rulebook.md` G-1.

## SRC-REQ 請求層(`src/request.mjs`、`src/gate.mjs`、`src/retryAfter.mjs`、`src/timers.mjs`)

- **SRC-REQ-1 請求端為工廠**:`createRequester(settings)` 之設定給了而無效即同步拋 `invalid settings.<鍵>: must be …`(不帶值;§5.1 工廠類);`settings.source` 必給(來源層之冷卻).`fetch(req, classify, signal)` 不拋,回 `{ kind, httpStatus, code, attempts, halted, haltScope, key, result, body }`;請求或 classify 不合回 `invalidRequest`(不送出).測試:`api-request`〈不合之請求〉.
- **SRC-REQ-2 分類**(X6):回應先經 `settings.classifyStatus(status, headers, body)`(選用;可見本體,回非 null 者採用,可帶 `halt: 'key' | 'source'`),再經通用之 HTTP 分類(3xx `invalidResponse`、429 `rateLimited`、403 `blocked`、404 `notFound`、400 `badRequest`、5xx `httpError` 重試、連線 `network`/`timeout`),2xx 交 `classify(body, response)`;kind 不在合法集合或拋錯歸 `unknownFormat`;本體未收完(連線中斷)者不交 `classifyStatus`,依通用之分類.測試:`api-request`〈classifyStatus可見本體〉〈classify之kind不合法〉.
- **SRC-REQ-3 重試與 Retry-After**(X14):第 i 次重試前等 `timeRetry*3^(i-1)`(≤ `timeRetryMax`);429 或 503 帶 Retry-After 改等其值並設同鍵冷卻(同鍵之他呼叫者亦等待);429 之 Retry-After 超過 `timeRetryMax` 即停抓不重試,503 者不再重試而不停抓;429/403/invalidResponse 用盡即停抓(key);分類帶 halt 者立即停抓;停抓之冷卻至多 24 小時(`HALT_MAX`).`parseRetryAfter(v, now)`:整數秒與 HTTP 日期三格式(IMF-fixdate、rfc850-date〔兩位數年依 RFC 9110 之 50 年規則〕、asctime-date;名稱區分大小寫;不存在之日期無效),多值取最長,過去為 0,無有效項為 null.測試:`unit-retryAfter`(§2.3 之 13 個輸入全列)、`api-request`〈5xx重試〉〈429帶Retry-After〉〈403用盡〉.
- **SRC-REQ-4 以鍵節制與冷卻**(X16):鍵由 `gateKeyOf(url)`(預設主機);同鍵兩次送出之間隔取前後兩者之 gap 之較大者(起始到起始,R13);同鍵在途上限(預設 1,R33;不同上限者取最小);冷卻(停抓與 Retry-After)記於節制器之 `blockedUntil`,剩餘 ≤ `timeRetryMax` 者等待、超過者回 `notRequested`,行程內跨輪有效、到期解除;來源層冷卻(halt `'source'`)擋同來源之他鍵;狀態在 `globalThis[Symbol.for('w-dwdata-source.gate.v1')]`,依時基分開(真時鐘共用 `'real'`,注入之 timers 各自一份).測試:`unit-gate`(8 案)、`api-request`〈節制〉〈429…冷卻跨輪〉.
- **SRC-REQ-5 本體上限**(X10):`maxBodyBytes`(預設 64 MiB,null 不限)以 content-length 先拒、串流讀取中計量,超過即中止為 `tooLarge`(不重試).測試:`api-request`〈本體上限〉(含不結束之串流,10 秒真實上限防懸置).
- **SRC-REQ-6 轉址政策**(X17):`redirect: 'none'`(預設;3xx 為 `invalidResponse`)或 `'sameOrigin'`(跟隨同源至多 5 次;無 Location 者不跟隨;跨源之目標不連;同一次送出內之跟隨不另經節制,已知限制).測試:`api-request`〈轉址〉〈轉址: 無Location者不跟隨〉.
- **SRC-REQ-7 時鐘按實例注入**(X15):`timers = { now, mono, sleep, timeout, cancel }`(預設 `realTimers`;節制、冷卻、重試以 `mono`,日期與表頭以 `now`);請求逾時、重試等待、節制等待、同步之計時器皆經它;`signal = { stopped(), onStop(cb) }` 於每次送出前與等待中生效(回 `stopped`).測試:`api-request`〈逾時經注入之timers〉〈stop於重試等待中生效〉、`api-units`〈同步之stop於重試等待中生效〉.
- **SRC-REQ-8 觀察事件不含網址與主機**(V20):`wait`(ms、reason)、`gate`、`attempt`、`result`、`retry`、`halt`、`done`.測試:`api-request`〈成功〉.

## SRC-STORE 單位檔(`src/unitStore.mjs`)

- **SRC-STORE-1 兩檔提交**:`<root>/<source>/<dir...>/<bucket?>/<key>.body.gz`(本體 gzip)與 `.head.json`;先本體後表頭,皆原子寫入(wsemi `fsWriteBufferAtomic`、`fsWriteTextAtomic`).表頭 v2:`{ v, source, report, unit, state, fmt, endpoint, fetchedAt, size, sha256 }`.測試:`unit-unitStore`.
- **SRC-STORE-2 讀取之核對**(X3、X13):來源、報表、單位、`fmt`(只表本體之編碼)、`endpoint`(存檔之入口核對;讀取之入口不核)、大小、SHA-256 任一不符即壞檔(`bad`;本體可解壓者附本體,why 為 `endpoint`、`bodySize`、`bodyHash` 等);只有本體者為不存在;檔案存在而無法讀取(被占用、無權限)為 `error`(不是壞檔).表頭寫失敗時舊表頭配新本體即因雜湊不符被重抓(R2).測試:`unit-unitStore`〈表頭寫入失敗〉〈endpoint不同〉、`api-units`〈X13〉.

## SRC-ADP 鉤子(`src/adapter.mjs`)

- **SRC-ADP-1 `defineAdapter` 只收 21 個鉤子**(原則 1):`source`、`dir`、`bucketOf`、`datasets`、`clock`、`fmt`、`commit`、`keysOf`、`listUnits`、`unitKeyOfDay`、`isUnitKey`、`isOpen`、`obtain`、`classifyEmpty`、`checkStored`、`isMissing`、`rowsOf`、`mergeBodies`、`redirect`、`gateKeyOf`、`classifyStatus`.預設:`bucketOf`(null)、`fmt`(`'raw'`)、`isOpen`(false)、`redirect`(`'none'`)、`gateKeyOf`(主機)、`classifyStatus`(無).`mergeBodies` 於 `commit: 'merge'` 必給、`'replace'` 不得給.未列之鍵、存取器、形狀不合即同步拋固定訊息.迴圈只收經 `defineAdapter` 者(WeakSet).測試:`unit-adapter`.
- **SRC-ADP-2 時區**(X1):`clock = { dayOf, midnightOf }`;`fixedOffsetClock(offsetMin)`(-840~840).日光節約之時區由來源自算.測試:`unit-adapter`〈fixedOffsetClock〉.
- **SRC-ADP-3 鉤子之契約檢查**(§7.6、R37):`test/tools/adapterContract.mjs` 之 `checkAdapterContract`(鍵之字典序即時間序、本體可過 checkStored、keysOf 為穩定不重複之字串、merge 之鍵為聯集).測試:`unit-adapter`〈鉤子之契約檢查〉(含三個負對照).

## SRC-UNIT 單位迴圈與提交(`src/units.mjs`)

- **SRC-UNIT-1 迴圈**:列單位(listUnits;鍵經 isUnitKey 且可為檔名一段,依鍵排序去重,不合者記 `invalidUnit`) → 第一段讀既有之檔決定略過或須取 → `env.needed` → 第二段逐單位 `obtain` → 寫前驗 → 依鍵提交 → 記帳.同一報表資料夾以互斥序列化.
- **SRC-UNIT-2 補回與守門**(G1、X13、原則 3):缺、壞(含解壓失敗、大小或雜湊不符、表頭不合、`checkStored` 不合)、只有本體、端點不同者皆重取;其中本體仍過 `checkStored` 者作為依鍵提交之基準(新回應少鍵者不覆蓋,鍵不減者照寫,位元組相同亦重寫以更新表頭);檔案存在而無法讀取者記 `readError`、不重取不覆寫.第一段以空 Set 驗(效能),須取之單位之新舊與合併後本體以 codes 為 null 驗(`keysOf`、`mergeBodies` 收完整之 parsed).測試另見 `api-units`〈檔案存在而無法讀取〉〈端點改變或雜湊不符之舊檔仍作為依鍵提交之基準〉〈keysOf收codes為null之parsed〉.測試:`api-units`〈G1〉〈X13〉、〈單月不合格只該月失敗…刪除中間之月下輪補回〉、〈相鄰缺年一請求〉(刪 2022、2024).
- **SRC-UNIT-3 空回應**(G2):`classifyEmpty` 之五類——`closed`、`notListed`(記號,終態)、`unconfirmed`(記號,記入 missing,`recheckMissing` 重驗)、`transient`(不寫,計 pending)、`outOfWindow`(不寫,記入 unavailable).記號之本體亦經 `checkStored` 驗.測試:`api-units`〈G2〉、〈相鄰缺年…notListed〉.
- **SRC-UNIT-4 失敗政策**(G3):單位失敗記入 failed、續抓他單位;obtain 拋錯為 `obtainError`;`{ kind: 'invalid' }` 只該單位失敗.測試:`api-units`〈G3〉〈單月不合格只該月失敗〉.
- **SRC-UNIT-5 停抓只停同鍵**:停抓之鍵(或 halt `'source'` 之來源)於本次執行其後之單位為 `notRequested`;同鍵連續 `netFailTimes` 次連線失敗亦停;冷卻跨輪(SRC-REQ-4).測試:`api-units`〈限流只停同鍵〉.
- **SRC-UNIT-6 依鍵提交**(X11;G13、H1、R1、R11):`replace`——新鍵集須涵蓋舊鍵集才寫,否則保留舊檔、記入 `shrunk { nOld, nNew, nLost }`(等量換鍵亦然);既有資料而回空亦 `shrunk`.`merge`——`mergeBodies(old, new)` 回 `{ body, changed }`,底層驗合併後之本體過 `checkStored`、其鍵恰為新舊之聯集、`changed` 為兩者皆有之鍵,不合為 `mergeError`(不寫);舊鍵不在新回應者保留並記入 `notInResponse`.兩型皆不自動刪除舊鍵(原則 3).測試:`api-units`〈依鍵提交replace〉〈merge不刪舊鍵〉〈底層守住不刪舊鍵〉〈H1〉.
- **SRC-UNIT-7 寫前驗與不重寫**(X12):新本體不過 `checkStored` 者該單位 `invalidBody`、不寫(不覆蓋既有之檔);新舊本體位元組相同不寫(計 `nUnchanged`).測試:`api-units`〈X12〉〈依鍵提交replace〉(位元組相同).
- **SRC-UNIT-8 `obtain`**(X2):單一取得鉤子;`env = { from, to, now, today, timeGrace, endpoint, fdSource, forceDays, cache(一輪內之 Map), needed, clock, stopped(), fetch(req, classify) }`;`env.fetch` 經底層之節制、重試、停抓與計數.來源以 `env.cache` 達成一請求多單位(全史分月)、以 `env.needed` 合併相鄰缺單位、分頁與跨頁去重留在來源;失敗結果亦應快取(避免每單位重送).開放中之單位(`isOpen`)已存亦每輪重取.測試:`api-units`〈一請求存多個月〉〈H1〉〈相鄰缺年一請求(分頁)、跨頁去重〉〈runDownload: 多月只一請求〉.
- **SRC-UNIT-9 結果物件**(X18):`{ status, stopped, kind, httpStatus, attempts, halted, haltedKeys, haltedSources, datasets, fd, nSaved, nMarked, nSkipped, nUnchanged, nPending, first, last, added, changed, failed, missing, shrunk, notInResponse, unavailable }`;status 依序 `failed` > `anomaly`(shrunk 或 notInResponse) > `saved` > `upToDate`;`added`、`changed` 為 `{ source, report, unit, n }`(replace 之 changed 之 n 為 null);`stopped` 為本輪被停止;`fd`、`haltedKeys` 為結構欄位(含路徑、主機),使用端勿整份印入紀錄;失敗之 kind 另有 `readError`、`invalidUnit`、`listError`、`obtainError`、`invalidBody`、`invalidKeys`、`invalidEmpty`、`mergeError`、`saveError`、`invalid`、`notRequested`、`stopped` 與請求層之分類.測試:`api-units` 各案、〈鉤子之不合皆歸固定之失敗分類〉.
- **SRC-UNIT-13 縮減之解除**:`shrunk`、`notInResponse` 每輪皆報(status 為 `anomaly`),底層不自動刪舊鍵;使用端確認來源合法刪除時,刪除該單位之兩檔後再存檔即以新回應為準(原則 3:刪資料須使用者決定).
- **SRC-UNIT-10 紀錄與事件**(X19、V20 ⑦、〈診斷輸出與遮罩〉):紀錄只含來源代號、報表、單位鍵(`showId`)與代碼(`showCode`);不含資料名稱、儲存路徑、網址與主機;寫檔失敗只印錯誤碼.`unit` 事件 `{ source, report, unit, state, kind }`、`halt` 事件.測試:`api-units`〈X19、V20〉.
- **SRC-UNIT-11 讀取與下載**:`runRead` 依 `unitKeyOfDay(from/to)` 篩鍵、分桶須與 `bucketOf(key)` 相符,`rowsOf(parsed, dataset, { from, to })` 由來源裁切;不合者重讀一次(與進行中之存檔交錯),仍不合 reject 固定訊息(報表與單位鍵,不含路徑);無法讀取 reject `can not read data file`;`rowsOf` 拋錯或非陣列 reject `can not convert rows`(來源之錯誤原文不外露);資料夾不存在回空.`runDownload` 任一單位失敗即 `{ ok: false, rows: null, kind }`(`rowsOf` 不合為 `rowsError`).測試:`api-units`〈runRead…runDownload〉〈存完整之單位,讀取時依範圍裁切〉.
- **SRC-UNIT-12 設定不合即 reject**(V16:Promise 類):`runSave`、`runDownload`、`runRead` 之 groups、settings、ctx 不合即 reject 固定訊息,先於任何連網與寫檔.測試:`api-units`〈設定不合即reject〉.

## SRC-SYNC 同步(`src/sync.mjs`)

- **SRC-SYNC-1**:`createSync(runRound, { timeSyncInterval, label, timers, onTrace })` 為工廠(不合即同步拋);觀察回調之回傳值交回 wsemi `getTrace`(async 回調之 rejection 被接住);run 先排下一輪再立即執行;未結束之輪到點略過(`syncSkip`);失敗只印 `can not sync <label> (<種類> <代碼>)`;`label` 只收代號(不得放資料名稱);stop 遞增世代、取消計時器、呼叫各輪之 `onStop` 回呼,其後不再呼叫觀察回調;`syncDone` 只帶 n、status、kind.測試:`unit-sync`(6 案,以假時鐘推進,取代底稿之 30 毫秒否定窗,R28;含 async 回調 reject 不成為未處理之拒絕).

## SRC-OPT 選項(`src/opts.mjs`;dspec〈輸入參數之檢測機制〉之家族單一實作)

- **SRC-OPT-1 `readerOf(pkg, fn, opt, keys)`**:wsemi `getOptReader` 之快照(V11);pkg、fn 為程式常數,不合即拋.
- **SRC-OPT-2 `rejectOpt`**(V4 丙):有嚴格鍵之入口拒非一般物件之 opt.
- **SRC-OPT-3 `rejectProxy`**(§11 第 655 行「是否連網」;X19;原則 4):`opt.proxy` 給了(含假值、讀取拋錯)即拒,undefined、null 視為未給.
- **SRC-OPT-4 `readRun(rd, defaults)`**(K3、K4、V5;X9):`timeRequestGap`、`timeRequest`、`timeGrace`、`userAgent`(null 為不送)之預設由來源給,`timeSyncInterval` 預設有給才讀;`retryTimes` 3、`timeRetry` 1000、`timeRetryMax` 60000、`netFailTimes` 3、`useShowLog` false 為底層之預設;無效改用預設、`opt.debug` 時經 `funLog` 警告(不帶值).
- **SRC-OPT-5 下載來源**(嚴格鍵):`toEndpoint`(檢查之值即使用之值)、`readEndpoint`(單一來源)、`readEndpoints`(多來源;鍵限已知之來源代號,存取器不讀).
- **SRC-OPT-6 路徑**:`readFdWrite`(寫入目標,嚴格鍵,§11 第 660 行)、`readFdRead`(只讀,K3)、`checkName`(一般參數,wsemi `chkPath` segment).
- **SRC-OPT-7 範圍與重抓**(嚴格鍵):`readDay`、`readDayRange`(起迄先後,原則 4)、`readRefetch`(`refetchDays` 至多 10000 個且元素訊息帶索引、`refetchRecent`、`recheckMissing`)、`checkTimes`(一般參數).
- **SRC-OPT-8 訊息與紀錄**(V19、V20):訊息 `invalid <名稱>: must be <種類>`,不帶輸入值;`showCode`(遠端字串遮罩、40 字)、`showId`(英數與 `.-_`、32 字).
- 測試:`unit-opts`(15 案,含「訊息不含輸入值」之斷言、超出請求端範圍之整數改用預設).盤點:`git grep -n "rd\.\(strict\|int\|strictInt\)\|rd(" -- src/opts.mjs`.

## 變異驗證(鑑別力)

- 腳本為一次性(本輪結案即刪),變異之清單與結果記於 `exp/experience.md`〈2026-12-03 變異〉;要重跑時依該節之清單重寫(鏡像根:複製 `src`、`test`、`package.json` 至 `./tmp/<案>/mirror`,裸名匯入向上解析至套件之 `node_modules`).

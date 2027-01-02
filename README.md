# w-dwdata-source
A shared base for the source packages of the w-dwdata family: requests (transport, HTTP classification, retry with Retry-After, keyed throttling, halting), unit files with keyed commits, the unit loop driven by source hooks, periodic sync, and option reading.

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-dwdata-source.svg?style=flat)](https://npmjs.org/package/w-dwdata-source) 
[![license](https://img.shields.io/npm/l/w-dwdata-source.svg?style=flat)](https://npmjs.org/package/w-dwdata-source) 
[![npm download](https://img.shields.io/npm/dt/w-dwdata-source.svg)](https://npmjs.org/package/w-dwdata-source) 
[![npm download](https://img.shields.io/npm/dm/w-dwdata-source.svg)](https://npmjs.org/package/w-dwdata-source) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-dwdata-source.svg)](https://www.jsdelivr.com/package/npm/w-dwdata-source)

## 定位
w-dwdata家族來源型套件之共用底層(請求、節制、存檔、補抓與同步)

## 何時用 / 不適用
- 適用:開發 w-dwdata 家族之來源套件:以 `defineAdapter` 之鉤子描述一個來源,由 `runSave`、`runDownload`、`runRead` 完成補抓存檔、下載與讀取.
- 適用:自寫之下載程式需要 HTTP 回應分類、依 Retry-After 重試、以鍵節制與停抓(`createRequester`).
- 適用:需定時重跑且不重入之同步工作(`createSync`).
- 不適用:本套件不含任何特定資料來源之判斷;要取得某一來源之資料,改用該來源之套件,例如 `w-dwdata-cftc`、`w-dwdata-fng`、`w-dwdata-twexch`.
- 不適用:只下載單一檔案、不需分單位落檔與補抓者,改用 `w-dwload-file`.

## API 一覽
<!-- wpt:api:start files=WDwdataSource.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| parseRetryAfter | v, [now] | Retry-After標頭之值轉為毫秒：各項為非負整數秒，或HTTP日期之三種格式(IMF-fixdate、rfc850-date、asctime-date；RFC 9110 §5.6.7，名稱區分大小寫；不存在之日期、年份超出0000~9999者為無效)。多個Retry-After被接合為以逗號分隔之一串者依文法逐項解析(日期內之逗號不切開)，略去不合之項、取有效者之最長；全無有效之項(含非字串之輸入)時回傳null。過去之日期為0。 |
| createRequester | settings, settings.source, [settings.timers], [settings.userAgent], [settings.timeRequest], [settings.maxBodyBytes], [settings.redirect], [settings.gateKeyOf], [settings.classifyStatus], [settings.kinds], [settings.retry], [settings.timeRequestGap], [settings.inflight], [settings.timeHaltCooldown], [settings.onTrace], [settings.log] | 建立請求端(工廠；設定給了而無效即同步拋固定訊息，不帶值)。請求端之fetch為底層之唯一請求入口：每次送出(含重試)前經以鍵節制(gateKeyOf，預設為主機；同鍵之間隔取前後兩者之較大者、同鍵在途上限inflight)；冷卻中之鍵或來源，剩餘不超過retry.timeRetryMax者等待，超過者不送出(回傳kind為'notRequested'、halted為true)。 |
| defineAdapter | def | 定義來源之鉤子(工廠類：不合即同步拋固定訊息'invalid def...: must be ...'，不帶值；未列之鍵即拒；選填之鉤子為null者視為未給)。鉤子： |
| fixedOffsetClock | offsetMin | 固定時差之時鐘(無日光節約；日光節約之時區由來源自算)：dayOf(ms)為該時刻於此時差下之日期'YYYY-MM-DD'(ms不是有限數，或日期之年份超出0000~9999者拋錯)，midnightOf(day)為該日00:00之時刻(毫秒；day非有效日期時為NaN)。台北為480，UTC為0。 |
| runSave | groups, settings, [signal] | 依設定補抓並存檔一次：各報表(鉤子)依序經單位迴圈——列單位(listUnits) → 讀既有之檔(readUnit加checkStored；不存在、寫到一半、壞檔、表頭雜湊或端點不符者須重取，其中本體仍過checkStored者作為依鍵提交之基準；檔案存在而無法讀取者記入failed(kind為'readError')、不重取不覆寫) → 決定略過或須取(已存且合格者略過；記號'notListed'、'closed'略過，'unconfirmed'略過並記入missing；opt.refetchDays、refetchRecent所指與isOpen者一律重取；recheckMissing重驗'unconfirmed'記號與資料集無列者；'closed'、'notListed'為終態，不重驗) → 取得(obtain；env.needed為本輪須取之單位鍵) → 寫前驗新本體(checkStored) → 依鍵提交(replace：新鍵集須涵蓋舊鍵集，否則保留舊檔並記入shrunk；merge：以mergeBodies合併，合併後之鍵須恰為新舊之聯集，舊鍵不在新回應者保留並記入notInResponse) → 新舊本體位元組相同不寫(開放中而重取者以新之取得時刻再問isOpen，轉為false者只更新表頭)。已存之檔不合格(寫到一半、缺表頭、雜湊或大小不符、端點不同、完整解析不過；只有端點不同之合格記號除外)而本輪回空為'closed'、'notListed'、'unconfirmed'、'transient'者，不論其本體可否解析：不寫記號、不動原檔，記入failed(kind為'unrepaired')；其中本體仍可解析者只在來源回有資料時作為依鍵提交之基準。合格之已存資料之單位而本輪回空為上列四類者，皆不寫、不動原檔，replace記入shrunk(nNew為0)、merge記入notInResponse(舊鍵數)，status為'anomaly'('transient'亦不只計nPending；unit事件之kind為空回應之類別；已存資料之鍵數為0而'transient'者無可縮減，照舊計nPending；已存本體之keysOf不合者記入failed(kind為'invalidKeys'))。'outOfWindow'(窗外，來源已不提供)不論已存與否皆記入unavailable(非資料之縮減)，只有已存之檔不合格且本體不可解析者記為unrepaired。已存資料而資料集無列(isMissing為true)之單位，本輪回空而歸為上述各類者亦記入missing(記為failed者除外)。單位失敗記入failed、續抓他單位；停抓只停同鍵或同來源。signal停止者於下一個單位前停止(進行中之請求於送出前與重試等待中停止)。給了signal且其帶onTrace(含null)者，觀察回調以signal.onTrace為準而不用settings.run.onTrace：createSync之各輪即是，故createSync之s.onTrace須一併給。 |
| runDownload | adapter, ctx, [signal] | 下載範圍內各單位之資料(不存檔)：依listUnits列單位(fdSource為null)，逐單位經obtain取得(env.needed為全部單位，可一請求取多單位)，以checkStored驗後取rowsOf(parsed, dataset, { from, to })；空回應之單位不產生列；任一單位失敗(含列舉失敗、停抓)即停止並回傳ok為false(kind為該失敗之分類；obtain回 { kind: 'invalid' } 者為'invalid'；請求之分類而缺attempts者非原樣傳回之結果，為'obtainError'；與runSave一致)。設定不合即reject固定訊息；ctx於呼叫時取快照，其後改動不影響本次。給了signal且其帶onTrace(含null)者，觀察回調以signal.onTrace為準而不用ctx.run.onTrace：createSync之各輪即是，故createSync之s.onTrace須一併給。 |
| runRead | adapter, ctx | 讀取已存之單位(不連網；非同步逐檔讀取)：列出&lt;root>/&lt;source>/&lt;dir...>(及其分桶夾)內之表頭檔與本體檔(只有本體之單位亦列入，讀之即為壞檔而reject，不靜默少列；符號連結與目錄連結〔junction〕依其目標判定〔stat跟隨，與存檔經路徑讀取一致〕：目標不存在者略過；無分桶之報表〔未給bucketOf〕不讀根層之子資料夾；目標無法判定者，分桶夾內與根層之單位檔照列〔交讀取判定，讀不到即reject 'can not read data file'〕，根層之其他項於可能有分桶之報表〔給了bucketOf者〕以讀資料夾失敗reject、於無分桶之報表略過)，鍵經isUnitKey、所在之分桶與bucketOf(key)相符、且在範圍內(由unitKeyOfDay(from)至unitKeyOfDay(to))者依鍵遞增讀取並驗(readUnit與checkStored；不核端點)；其他檔與資料夾略過。只檢核範圍內之單位：給了from或to者，範圍外之單位不讀不驗，其檔不合亦不回報(讀取時間不隨歷史增長)；要檢核全部已存之檔者from與to皆給null。不合者重讀一次(避開與進行中之存檔交錯)，仍不合即reject 'invalid data file: must be a complete file written by the save function (save again to fetch it), report[...] unit[...]'；檔案存在而無法讀取reject 'can not read data file: report[...] unit[...] code[...]'；rowsOf拋錯或非陣列reject 'can not convert rows: report[...] unit[...]'(來源之錯誤原文不外露)；讀資料夾失敗reject 'can not read data folder: report[...] code[...]'(不含路徑)；資料夾不存在回傳空結果。state為'data'者取rowsOf(parsed, dataset, { from, to })；資料集無列者與state為'unconfirmed'者記入missing。ctx(含codes為Set者之內容)於呼叫時取快照，其後改動不影響本次。 |
| createSync | runRound, s, s.timeSyncInterval, s.label, [s.timers], [s.onTrace] | 建立定時同步之任務(工廠；設定不合即同步拋固定訊息)。runRound(signal)執行一輪並回傳Promise(resolve值之status與kind供syncDone事件)；signal為 { stopped(), onStop(cb), onTrace }：stopped()於stop後為true(其後再run亦不使舊輪恢復)，onStop(cb)登記stop時之回呼(回傳取消登記之函數；停止後才登記者立即呼叫；cb之拋錯與非同步之拒絕不影響stop與該輪)，onTrace為stop後即不再轉呼叫之觀察回調(未給onTrace時為null)。於runRound內把signal傳給runSave、runDownload者，二者之觀察回調以signal.onTrace為準而不用執行參數之onTrace，故要觀察各輪之存檔或下載者，s.onTrace須一併給。 |
| readerOf | pkg, fn, opt, keys | 入口之讀取函數：以wsemi之getOptReader建立，keys之各鍵於入口預讀為快照(V11)，警告之前綴為'&lt;pkg> &lt;fn>'。debug與funLog不論在keys之何處，皆晚於其他鍵讀取(funLog只在debug為true時讀取)。pkg、fn為程式常數，不合即同步拋。 |
| rejectOpt | rd | 有嚴格鍵之入口於最前拒非一般物件或不可讀之opt(V4丙；即wsemi之rd.assertOpt)：rd.opt為'invalid'或'unreadable'時拋'invalid opt: must be a readable object'；'absent'與'object'不動作。 |
| rejectProxy | rd | 會連網之入口拒opt.proxy(家族之一致處置；dspec §11第655行「是否連網」為K3之例外)：給了(含讀取拋錯；undefined與null視為未給)即拋'invalid opt.proxy: must be absent (proxies are not supported; use NODE_USE_ENV_PROXY=1 with HTTPS_PROXY)'；opt本身非一般物件或不可讀者拋'invalid opt: must be a readable object'。 |
| readRun | rd, defaults | 讀取執行參數(無效改用預設，不拋；opt.debug為true時警告)。defaults為來源所給之預設(工廠類之設定，不合即同步拋)：timeRequestGap、timeRequest、timeGrace、userAgent(null為不送)必給；timeSyncInterval給了(同步之入口)才讀opt.timeSyncInterval。retryTimes(3)、timeRetry(1000)、timeRetryMax(60000)、netFailTimes(3)、useShowLog(false)之預設為底層所定。onTrace給了而不是函數者視為未給(同其他鍵，opt.debug為true時警告)。 |
| toEndpoint | v, [settings], [settings.exact] | 將網址轉為使用之值：須為字串、以http://或https://接主機起首、不含空白、控制字元、反斜線、'?'、'#'、不含帳密且可解析；使用之值取自解析結果(來源加路徑，路徑補結尾之'/')，使檢查之值即使用之值。不合者回傳null。 |
| readEndpoint | rd, def, [settings], [settings.exact] | 讀取單一來源之opt.endpoint(下載來源，嚴格鍵)：未給用def；給了而非合格之網址(見toEndpoint)或讀取拋錯即拋'invalid opt.endpoint: must be an http or https URL without credentials, query, fragment or spaces'。 |
| readEndpoints | rd, defaults, [settings], [settings.exact] | 讀取多來源之opt.endpoint(下載來源，嚴格鍵)：未給時各來源用其預設；給了須為一般物件，其鍵須為已知之來源代號，各值須為合格之網址(資料屬性；存取器不讀)；不合或讀取拋錯即拋'invalid opt.endpoint: must be an object whose keys are among ... and whose values are http or https URLs ...'(只列允許之來源代號，不帶輸入值)。 |
| readFdWrite | rd | 讀取寫入函數之opt.fdData(寫入目標，嚴格鍵；dspec §11第660行)：未給用'./data'；給了而無效或讀取拋錯即拋，不改用預設。無效者：非字串、空字串、純空白、含純空白之路徑段、含NUL、含孤立之代理碼元；於Windows另含任一段(含最末段)為保留名〔如con、nul；帶副檔名者照收〕、以點或空白結尾、含控制字元或&lt;>:"\|?*者。收拒與wsemi建立資料夾之函數相同：fdData之值為資料夾，其下必再建資料夾，建不出者於入口即拒。 |
| readFdRead | rd | 讀取讀取函數之opt.fdData(只供讀取之來源資料夾；dspec §11第660行末句依K3；不檢測Windows保留名與結尾之點、空白)：未給或給了而無效(非字串、空字串、純空白、含純空白之路徑段、含NUL、讀取拋錯)改用'./data'，opt.debug為true時警告。 |
| readDay | rd, key | 讀取決定資料範圍之日期(嚴格鍵)：未給為null；給了而非有效之'YYYY-MM-DD'或讀取拋錯即拋'invalid opt.&lt;key>: must be a date string YYYY-MM-DD'。 |
| readDayRange | rd | 讀取opt.dayStart與opt.dayEnd(嚴格鍵；起迄之先後亦檢，原則4)：迄日早於起日即拋'invalid opt.dayEnd: must be a date string YYYY-MM-DD not earlier than opt.dayStart'。 |
| readRefetch | rd | 讀取重抓之選項(皆為嚴格鍵，給了而無效即拋)：opt.refetchDays(至多10000個'YYYY-MM-DD'之陣列，去重複；元素之訊息帶索引；元素為存取器者不讀而拒)、opt.refetchRecent(非負整數)、opt.recheckMissing(布林)。 |
| checkName | name | 檢測name(資料夾名；一般參數)，無效即拋wsemi之chkPath(name, 'name', { segment: true, nonBlank: true })之訊息(不帶輸入值；純空白者含全形空白)。 |
| checkTimes | timeStart, timeEnd | 檢測必須參數timeStart與timeEnd，無效即拋(固定訊息，不帶輸入值)；timeEnd早於timeStart亦拋。 |
| showCode | code | 遠端之字串(錯誤碼、狀態碼等)供紀錄：控制字元經wsemi之maskDiagCtrl換成?，至多40字元；非字串為'null'(V20⑥：遠端回應文字不在保證內，仍遮罩並截斷)。 |
| showId | v | 紀錄用之代號(V20⑦)：只保留英數與'.'、'-'、'_'(其他字元換成'?')，截斷至32字元；非字串為'null'。供進度紀錄之單位鍵與代號。 |

<!-- wpt:api:end -->

## Installation

### Using npm(ES6 module):
```alias
npm i w-dwdata-source
```

Node.js 18 or later (built-in `fetch`). Runtime dependency: `wsemi` only.

本套件不含任何特定資料來源之判斷;各來源套件以 `defineAdapter` 之鉤子接入,入口函數(`downloadXxx`/`saveXxx`/`syncXxx`/`readXxx`)留在各來源套件.

## 用法
以下範例之 `obtain` 直接回傳本地組出之本體,不連網;實際之來源於 `obtain` 內以 `env.fetch` 請求(完整之入口函數寫法見〈API〉章之 Example).

```alias
import path from 'path'
import { defineAdapter, fixedOffsetClock, runSave, runRead, readerOf, readRun, RUN_KEYS } from 'w-dwdata-source/src/WDwdataSource.mjs'

//一個來源以鉤子描述
let adapter = defineAdapter({
    source: 'demo',
    dir: ['daily'],
    datasets: ['price'],
    clock: fixedOffsetClock(0),
    fmt: 'json',
    commit: 'replace',
    keysOf: (p) => p.rows.map((r) => r.id),
    listUnits: async () => ({ units: [{ key: '2026-01-02' }], failed: [], pending: 0 }),
    unitKeyOfDay: (day) => day,
    isUnitKey: (k) => /^\d{4}-\d{2}-\d{2}$/.test(k),
    obtain: async (unit) => ({ kind: 'ok', body: Buffer.from(JSON.stringify({ day: unit.key, rows: [{ id: unit.key, price: 100 }] })) }),
    classifyEmpty: () => 'unconfirmed',
    checkStored: (body, head, unit) => {
        let p = JSON.parse(body.toString('utf8'))
        return { ok: p.day === unit.key && Array.isArray(p.rows), parsed: p }
    },
    isMissing: (p) => p.rows.length === 0,
    rowsOf: (p) => p.rows,
})

let test = async () => {

    let rd = readerOf('w-dwdata-demo', 'saveDemo', {}, RUN_KEYS)
    let run = readRun(rd, { timeRequestGap: 1000, timeRequest: 30000, timeGrace: 0, userAgent: null })
    let root = path.resolve('./_data', 'demo') //須為絕對路徑
    let settings = { root, endpoints: { demo: 'http://127.0.0.1/' }, from: null, to: null, refetchDays: [], refetchRecent: 0, recheckMissing: false, run }

    //第一次: 取得並存檔
    let r1 = await runSave([{ adapter, datasets: ['price'] }], settings)
    console.log(r1.status, r1.nSaved, r1.nSkipped)
    // => saved 1 0

    //第二次: 已存之單位略過
    let r2 = await runSave([{ adapter, datasets: ['price'] }], settings)
    console.log(r2.status, r2.nSaved, r2.nSkipped)
    // => upToDate 0 1

    //讀取已存之資料(不連網)
    let { rows } = await runRead(adapter, { root, from: null, to: null, dataset: 'price', codes: null })
    console.log(rows)
    // => [ { id: '2026-01-02', price: 100 } ]

}
test()
    .catch((err) => {
        console.log(err)
    })
```

## API

| 層 | 匯出 |
|---|---|
| 請求層 | `parseRetryAfter(v, now)`、`createRequester(settings)` → `{ fetch(req, classify, signal) }` |
| 單位層 | `defineAdapter(def)`、`runSave(groups, settings, signal)`、`runDownload(adapter, ctx, signal)`、`runRead(adapter, ctx)`、`fixedOffsetClock(offsetMin)` |
| 同步 | `createSync(runRound, { timeSyncInterval, label, timers, onTrace })` → `{ run, stop }` |
| 選項 | `readerOf`、`rejectOpt`、`rejectProxy`、`readRun`、`toEndpoint`、`readEndpoint`、`readEndpoints`、`readFdWrite`、`readFdRead`、`readDay`、`readDayRange`、`readRefetch`、`checkName`、`checkTimes`、`showCode`、`showId`、`RUN_KEYS`、`SAVE_KEYS` |
| 時鐘 | `realTimers`(`{ now, mono, sleep, timeout, cancel }`) |

### 鉤子(`defineAdapter`;21 個,未列之鍵即拒)

`source`、`dir`、`bucketOf`、`datasets`、`clock`、`fmt`、`commit`(`'replace'` 或 `'merge'`)、`keysOf(parsed)`、`listUnits(env)`、`unitKeyOfDay(day)`、`isUnitKey(key)`、`isOpen(unit, env, stored)`、`obtain(unit, env)`、`classifyEmpty(unit, emptyResult, now)`(`now` 為現在之毫秒)、`checkStored(body, head, unit, codes)`、`isMissing(parsed, dataset)`、`rowsOf(parsed, dataset, range)`、`mergeBodies(oldParsed, newParsed)`、`redirect`、`gateKeyOf(url)`、`classifyStatus(status, headers, body)`.

- `obtain` 為單一取得鉤子:`env.fetch(req, classify, { label })` 經底層之節制、重試與停抓(`label` 為紀錄用之請求標籤,如輔助請求之月份);`env.cache`(本報表一輪內之 Map;`listUnits` 與 `obtain` 共用)使一個請求可供多個單位(如一次取全史再分月),`env.shared`(同一次 `runSave` 呼叫內同一來源之各報表共用之 Map,不跨呼叫留存)供交易日曆等輔助資料,`env.needed`(本輪須取之單位鍵)供來源合併相鄰之缺單位;分頁與跨頁去重留在來源.
- **請求之形狀**(`env.fetch` 與 `createRequester` 之 `fetch` 之 `req`):`{ url, method, headers, body }`.`method` 為 `'GET'`(預設)或 `'POST'`,不分大小寫;`headers` 為一般物件;`body` 為字串且只用於 `POST`(物件須先自行序列化).不合者不送出,回 `{ kind: 'invalidRequest', code }`,`code` 為不合之欄(`'request'`、`'method'`、`'headers'`、`'body'`、`'classify'`;另有 `'gateKeyOf'`、`'signal'`,見〈回呼之同步與非同步〉).`url` 帶帳號或密碼(`http://user:pass@…`)者亦不合(`'request'`),帳密改以 `headers` 之 `Authorization` 送出;同源轉址之目標帶帳密者不跟隨.各欄於呼叫時取值,其後改動 `req` 不影響重試.
- **不重試、不停抓之回應**:`classify` 之回傳帶 `retry: true` 者才重試;用盡重試而 `kind` 為 `'invalidResponse'` 者停抓同鍵 10 分鐘.重試亦必得相同結果之回應(如筆數達到使用者所給之上限)回 `{ kind: 'badRequest', code: 'limit' }`(不帶 `retry`、`halt`)即只送一次、不停抓,同鍵之其後請求照送.
- **重試用盡而不停抓**(一個網址一個標的之來源):`classify` 或 `classifyStatus` 回 `{ kind: 'invalidResponse', retry: true, halt: 'none' }` 者,照舊重試,用盡後不停抓同鍵,單一標的之異常回應不擋其餘標的.`'rateLimited'`、`'blocked'` 帶 `halt: 'none'` 者不生效,用盡重試照舊停抓:來源已明示限制,不得略過.
- **來源自訂之分類名**(`createRequester` 之 `settings.kinds`):內建之分類名不合用者(如維護、封鎖)先行宣告,`classify`、`classifyStatus` 即可回傳之,原樣出現於回傳、`result`、`retry`、`halt`、`done` 事件與紀錄;未宣告者歸 `unknownFormat`(`code` 為 `'kind'`).名稱為 1～32 個英數字元且以英文字母起首,不得與內建者同名(含 `'stopped'`、`'notRequested'`、`'invalidRequest'`),不得重複,至多 16 個;不合者同步拋 `invalid settings.kinds: must be …`.自訂分類之重試與停抓只依其回傳之 `retry` 與 `halt`(`'key'`、`'source'`),用盡重試時不自行停抓,HTTP 429、403 亦然;`result` 與 `body` 仍只於 `'ok'`、`'empty'` 帶出.`defineAdapter` 之 `classifyStatus` 與 `env.fetch` 只用內建之分類.

```js
let rq = createRequester({
    source: 'demo',
    kinds: ['maintenance', 'banned'],
    classifyStatus: (status) => {
        if (status === 418) {
            return { kind: 'banned', halt: 'key' } //立即停抓同鍵
        }
        return status === 503 ? { kind: 'maintenance', retry: true } : null //重試, 用盡亦不停抓; null為交通用之分類
    },
})
```

- **逐列之內容檢核在 `obtain` 以 `{ kind: 'invalid', code }` 回報**(只該單位失敗);`env.fetch` 之 `classify` 只驗回應之形狀.列級之不合若歸 `invalidResponse`,會用盡重試而停抓同鍵,一個決定性之壞列會停掉同主機之全部報表.
- **本輪之已存狀態**(整報表讀完才判開放與取得):`env.stored(key)` → `{ state, fetchedAt }`(`state` 為 `'data'`、`'unconfirmed'`、`'notListed'`、`'closed'`、`'absent'`、`'bad'`、`'error'`;本輪之快照)、`env.storedKeys(state = 'data')`、`env.readStored(key)`(讀取時之磁碟上該單位之完整 parsed;本輪已補存者即為新內容,可與 `env.stored` 不同步).`checkStored` 之 `codes` 只為效能,不得據以推斷呼叫之階段.
- **開放中之單位**:`isOpen(unit, env, stored)` 之 `stored` 即該單位之已存狀態(以此為準),可表達「已存本體取得於單位結束前 ⇒ 仍開放」(月中取得之月於月後重取一次並依鍵提交);重取而本體位元組相同時,底層以新之取得時刻再問一次 `isOpen`(`env.stored` 亦為新狀態),轉為 false 者只更新表頭,其後不再重取;新回應未涵蓋舊鍵(`notInResponse`)者取得時刻不前進(仍開放、每輪回報).由不合格之已存檔補回表頭而有舊鍵不在新回應者,原取得時刻無從得知,表頭之 `fetchedAt` 記為 `1970-01-01T00:00:00.000Z`;帶此值之單位不問 `isOpen` 而一律重取並回報,至新回應涵蓋全部舊鍵或使用者處置.只更新表頭者計入 `nUnchanged`(以 `unit` 事件之 `refreshed` 觀察).
- **一請求供多單位(快取)者帶回取得時刻**:`env.fetch` 之結果帶 `fetchedAt`(呼叫時之毫秒);以快取之回應供他單位時,`obtain` 回 `{ kind: 'ok', body, fetchedAt }`,表頭以該時刻為取得時刻(處理中跨過單位結束者不致誤記為結束後取得).
- 提交依鍵:`replace` 之新鍵集須涵蓋舊鍵集才寫(否則保留舊檔並記入 `shrunk`);`merge` 以穩定鍵合併,舊鍵保留並記入 `notInResponse`.兩者皆不自動刪除舊鍵.
- **合格之已存資料之單位而本輪回空**:`classifyEmpty` 回 `closed`、`notListed`、`unconfirmed`、`transient` 者,皆不寫、不動原檔,`replace` 記入 `shrunk`(`nNew` 為 0)、`merge` 記入 `notInResponse`(舊鍵數),status 為 `anomaly`;`transient` 亦不只計 `nPending`(`unit` 事件之 `kind` 為該空回應之類別);已存資料之鍵數為 0 者無可縮減,`transient` 照舊計 `nPending`;已存本體之 `keysOf` 不合者記 `failed`(`kind: 'invalidKeys'`),不當成 0 鍵.如當期單位之資料整期自來源消失,不再只見 `nPending` 而 status 為 `upToDate`.`outOfWindow`(窗外,來源已不提供該單位)不論已存與否皆記入 `unavailable`:不是資料之縮減,不提示「確認後刪兩檔重建」(窗外之單位刪後無從重取).未存或只存記號之單位照舊(`transient` 計 `nPending`).已存資料而資料集無列(`isMissing` 為 true)者,以上各類皆另記入 `missing`.已存之檔不合格者不記縮減,見下項.
- 寫前以 `checkStored` 驗新本體;新舊本體位元組相同不寫本體(開放中者見上,只更新表頭);表頭帶本體之 SHA-256 與端點,不符即重抓.已存之檔不合格(寫到一半、缺表頭、雜湊或大小不符、端點不同、完整解析不過;只有端點不同之合格記號除外)而本輪來源回無資料(`closed`、`notListed`、`unconfirmed`、`transient`)者,不論其本體可否解析,不覆寫、不寫記號,`failed` 記 `kind: 'unrepaired'`(status 為 `failed`),每輪皆報;確認可棄者刪除該單位之兩檔,下輪即重建.本體仍可解析者,於來源回有資料時作為依鍵提交之基準(不丟失舊鍵).
- **結果之 `first`、`last`**:本輪寫入資料之單位(計入 `nSaved` 者)中最早與最晚之單位鍵;沒有者為 `null`.只寫空回應之記號者不計(其數見 `nMarked`),故 status 為 `saved` 而二者為 `null` 時,表示本輪只寫了記號.
- **冷卻中而未送出之請求**:先前之執行所設之停抓或 `Retry-After` 尚在冷卻者,本次不送出,印一列 `can not get … kind[notRequested] … attempts[0]` 使使用者知道未抓之原因;同一次執行、同一節制鍵(預設為主機)至多印一列,`failed` 仍逐單位記.
- `failed` 每筆為 `{ source, report, unit, kind, httpStatus, attempts, request }`:`request` 為該失敗所屬之 `env.fetch` 之呼叫序號(同一次呼叫內自 1 起;停抓而未送出者亦占一號,attempts 為 0);一個請求供多個單位而失敗時(如全史之請求),各單位一筆、帶同一 `request`;`obtain` 回 `{ kind: 'invalid', code, request }`(帶判定所依之 `env.fetch` 結果之 `request`)者亦保留.
- **全史型來源要「範圍內全部單位皆重取並依鍵核對」**:以 `refetchRecent` 給不小於單位數之值(來源以 settings 傳 `Number.MAX_SAFE_INTEGER`;經使用者之 `opt.refetchRecent` 至多 4294967295),不另設選項.
- **分頁型來源核對回應完整**:`listUnits` 以一個計數查詢取各單位之列數存入 `env.shared`/`env.cache`,`obtain` 所得之列數不符者(含整年漏回)回 `{ kind: 'invalid', code: 'incomplete' }`,計數缺該單位者不當成零(`noCount`),頁序不是本頁加 1 或終頁者回 `invalid`(不無限請求)(範例:`test/tools/toyAdapters.mjs` 之 `makeYearlyAdapter({ verifyCounts: true })`).
- 同一個注入之 `timers` 於多次呼叫共用同一份節制與停抓冷卻(與真時鐘相同;同一行程內本套件之他份副本亦共用).
- **停止**(`signal`,或 `createSync` 之 `stop`):等待重試、冷卻、間隔或同鍵之前一請求時停止,以及於 `gate`、`attempt` 事件之回調內停止,請求即返回 `kind: 'stopped'`、不再送出(`attempts` 只計已送出者;已送出而等待回應者,待其結束);`runSave` 於下一個單位前結束,結果之 `stopped` 為 true;同步任務於一輪開始前(含 `syncRun` 事件之回調內)停止者,不執行該輪.
- **觀察各輪之存檔與下載**:於 `createSync` 之 `runRound(signal)` 內把 `signal` 傳給 `runSave`、`runDownload` 者,觀察回調以 `signal.onTrace` 為準(停止後不再呼叫),不用執行參數之 `onTrace`;故 `opt.onTrace` 須一併給 `createSync` 之 `onTrace`(寫法見下方範例之 `syncDemo`),未給者收不到事件.
- **定時同步之重新起動**(`createSync`;任何時刻至多一輪):於 `syncDone` 事件之回調內呼叫 `run()` 者立即執行新一輪(該輪成功或失敗皆然);`stop()` 之後、舊輪尚未結束時再 `run()` 者,舊輪結束後立即執行新一輪(不等整個間隔;其間多次 `run()` 只執行一次,又 `stop()` 者不執行);未曾 `stop()` 而於進行中呼叫 `run()` 者只重新起算間隔並送 `syncSkip`.
- **設定於呼叫時取快照**:`runSave` 之 `groups`、`settings` 與 `runDownload`、`runRead` 之 `ctx`(含其內之 `endpoints`、`run`、`datasets`、`refetchDays`、`codes`)於呼叫時取值,其後改動不影響本次;網址同 `readEndpoint` 之規則,可不先正規化.設定不合即 reject,訊息指明不合之鍵(如 `invalid settings.to: must be a date string YYYY-MM-DD or null`);以存取器提供而讀取拋錯之鍵亦然,不外露原錯誤.資料根目錄(`root`)為純空白或含純空白之路徑段者亦拒絕(`invalid settings.root: must be a non-blank string`、`invalid settings.root: must not contain a blank path segment`).
- **寫入目標之路徑(Windows)**:`opt.fdData`(`readFdWrite`)、`runSave` 之 `settings.root` 含 Windows 保留名(`con`、`nul`、`com1` 等;帶副檔名者照收)、以點或空白結尾、含控制字元或 `<>:"|?*` 之段(含最末段)者,於建夾與連網之前拒絕(`… must not contain a name that is reserved on Windows or ends with a dot or space`、`… must not contain a name with control characters or <>:"|?*`,非最末段者為 `a parent folder name`);`bucketOf` 回傳此類名稱者,該單位記 `failed`(`kind: 'invalidUnit'`),先於取得該單位與寫檔(分桶須待 `listUnits` 列出單位後才得知,`listUnits` 本身所送之請求在其前).其他平台不檢;只供讀取之路徑(`readFdRead`、`runRead` 之 `ctx.root`)不檢.寫入者(`opt.fdData`、`settings.root`)另於各平台拒絕孤立之代理碼元(`… must not contain a lone surrogate`).
- **資料根目錄之訊息所用之名稱**:`runSave`、`runRead` 對 `root` 之檢測以本層之名稱回報(`invalid settings.root: …`、`invalid ctx.root: …`),而使用端沒有此參數.入口須先以自己之參數名檢測(寫入者用 `readFdWrite`,讀取之位置參數用 wsemi 之 `chkPath`),或於 `settings`、`ctx` 給 `rootName`(如 `'opt.fdData'`、`'fdData'`),訊息即為 `invalid opt.fdData: …`.`rootName` 須為參數名之樣式(英文字母、`_`、`$` 起首,可含數字、`.`、`[`、`]`,至多 64 字元);未給或無效者視為未給.`runRead` 之 `root` 不是絕對路徑者,仍為整個 `ctx` 之訊息.
- **網址照所給使用**:`readEndpoint`、`readEndpoints`、`toEndpoint` 與 `runSave`、`runDownload` 預設一律補結尾之 `/`.網址本身即為整個請求位址、其後只接查詢字串之來源,以 `readEndpoint(rd, def, { exact: true })` 讀取,並於 `runSave` 之 `settings` 與 `runDownload` 之 `ctx` 給 `endpointExact: true`(適用於該次之全部來源):有無結尾之 `/` 皆照使用端所給.兩處須一致,只給前者則於後者補上.
- **互斥**:同一行程內對同一報表資料夾之存檔依序執行;以不同寫法(Windows 之大小寫、結尾分隔、`..`、目錄連結)指向同一資料夾者視為同一個.不同行程之間不互斥.
- **資料根目錄內之 `..`**:`runSave`、`runRead` 之 `root` 於 Windows 以外不依字面消去 `..`,寫讀落在作業系統解析同一字串所得之資料夾(`..` 之前為目錄連結者,為連結所指處之上一層);於 Windows 依字面消去.使用端由 `fdData` 與資料名稱組 `root` 者亦勿以 `path.resolve`、`path.join` 消去 `..`,可用 wsemi 之 `fsGetAbsPath`(寫法見下方範例).
- **觀察請求**(`onTrace`;`opt.onTrace` 或 `createRequester` 之 `settings.onTrace`):每次送出依序為 `wait`(開始等待間隔或冷卻時,可有數則)、`gate`(等待結束,至多一則,`ms` 為實際等待之總毫秒數)、`attempt`、`result`,其後要重試者為 `retry`,結束者為 `done`(停抓者其前另有 `halt`).未曾等待者沒有 `wait` 與 `gate`,只等待同鍵在途之請求結束者亦然.`result` 與 `retry` 帶該次分類之 `code`(無則 `null`;連線失敗為錯誤碼,來源之分類函數所給者原樣帶出).
- **選填者為 `null` 視為未給**(用預設):`createRequester`、`createSync` 之設定、`timers` 與選填之鉤子皆然;`null` 另有意義者(`maxBodyBytes` 為不限、`userAgent` 為不送)照其意義.
- **下載與讀取之分類與存檔一致**:`runDownload` 遇 obtain 回 `{ kind: 'invalid' }` 者回 `{ ok: false, rows: null, kind: 'invalid' }`(1.0.1 為 `obtainError`;依 `kind` 分派之呼叫端須補 `invalid` 之分支;回 `{ kind: 'ok' }` 而本體非 Buffer 者為 `invalidBody`,與 `runSave` 同;仍遇第一個失敗即返回).`runRead` 亦列只有本體之單位(表頭遺失;鍵經 `isUnitKey`、所在之分桶與 `bucketOf(key)` 相符且在範圍內之 `.body.gz` 檔),重讀仍缺表頭即 reject `invalid data file: …`(與壞檔同一訊息,不靜默少列;無法讀取者仍為 `can not read data file: …`);分桶或鍵不合、範圍外之孤立本體與同名之資料夾略過.確認可棄者刪該單位之本體,或重新存檔補回.
- **讀取只檢核範圍內之單位**:`runRead` 給了 `from` 或 `to` 者,範圍外之單位不讀不驗,其檔損壞亦不回報(讀取時間不隨歷史增長);要檢核全部已存之檔者,二者皆給 `null`.
- **以連結保存之單位**:`runRead` 對符號連結與目錄連結(junction)依其目標判定(與存檔經路徑讀取一致):目標為檔者當作單位檔、為資料夾者當作分桶夾;目標不存在之連結略過(同不存在);目標無法判定者(`stat` 失敗而非不存在):分桶夾內與根層之單位檔照列、交讀取判定(讀不到即 reject `can not read data file: …`);根層之其他項於給了 `bucketOf` 之報表可能為分桶夾,reject `can not read data folder: …`(不靜默漏讀),於未給 `bucketOf`(無分桶)之報表略過(無分桶之報表亦不讀根層之子資料夾,該類資料夾是否可讀不影響結果).分桶夾名須與 `bucketOf` 之回傳逐字相同(大小寫不同之別名不列,與連結無關之既有限制).

### 回呼之同步與非同步

使用端所給之函數,可否為 `async`(回傳 Promise 或他種 thenable)如下表;不可者不等待其結果,也不當成一般值.

| 函數 | 可否為 `async` | 給成 `async` 者 |
|---|---|---|
| `listUnits`、`obtain`、`runRound`(`createSync`) | 可 | 等待其結果 |
| `bucketOf`、`clock.dayOf`、`keysOf`、`unitKeyOfDay`、`isUnitKey`、`isOpen`、`classifyEmpty`、`checkStored`、`isMissing`、`rowsOf`、`mergeBodies` | 可 | 等待其結果,與同步者相同;拒絕同拋錯 |
| `gateKeyOf` | 否(同鍵之請求依呼叫之次序排隊) | 不送出,回 `{ kind: 'invalidRequest', code: 'gateKeyOf' }` |
| `classify`(`env.fetch`、`createRequester` 之 `fetch`) | 否(停抓須於同鍵之下一個請求送出前生效) | 不重試,回 `{ kind: 'unknownFormat', code: 'classifyAsync' }` |
| `classifyStatus` | 否(同上) | 不重試,回 `{ kind: 'unknownFormat', code: 'classifyStatusAsync' }` |
| `signal.stopped` | 否(每次送出前立即判定) | `runSave`、`runDownload` 於連網與建夾前 reject `invalid signal.stopped: must be a function that returns a boolean, not a promise`;`fetch` 不送出,回 `{ kind: 'invalidRequest', code: 'signal' }` |
| `timers.now`、`timers.mono` | 否 | 入口拒絕:`invalid settings.timers.now: must be a function that returns a number, not a promise`(名稱依所給之處) |
| `signal.onStop` | 可 | 等待其結果為取消登記之函數 |
| `onTrace`、`settings.log`、`opt.funLog`、`timers.timeout`、`timers.cancel`、取消登記之函數、以 `onStop` 登記之回呼 | 可 | 不等待,回傳不影響結果 |

上列各函數之 Promise 若拒絕,皆不成為未處理之拒絕.`clock.midnightOf` 與 `timers.sleep` 底層不呼叫,只供來源自用.

#### Example:
```alias
import { defineAdapter, fixedOffsetClock, runSave, createSync, readerOf, rejectOpt, rejectProxy, readRun, readEndpoint, readFdWrite, readDayRange, readRefetch, checkName, RUN_KEYS, SAVE_KEYS } from 'w-dwdata-source/src/WDwdataSource.mjs'
import fsGetAbsPath from 'wsemi/src/fsGetAbsPath.mjs'

//rootOf, 資料名稱之資料夾<fdData>/<name>之絕對路徑(fdData內之..於Windows以外不依字面消去)
let rootOf = (fdData, name) => fsGetAbsPath(name, { cwd: fsGetAbsPath(fdData) })

let adapter = defineAdapter({
    source: 'demo',
    dir: ['daily'],
    bucketOf: (key) => key.slice(0, 4),
    datasets: ['price'],
    clock: fixedOffsetClock(0),
    fmt: 'json',
    commit: 'replace',
    keysOf: (p) => p.rows.map((r) => r.id),
    listUnits: async (env) => ({ units: [{ key: env.today }], failed: [], pending: 0 }),
    unitKeyOfDay: (day) => day,
    isUnitKey: (k) => /^\d{4}-\d{2}-\d{2}$/.test(k),
    obtain: async (unit, env) => {
        let r = await env.fetch({ method: 'GET', url: `${env.endpoint}d/${unit.key}` }, (body) => ({ kind: 'ok', result: null }))
        return r.kind === 'ok' ? { kind: 'ok', body: r.body } : r
    },
    classifyEmpty: () => 'unconfirmed',
    checkStored: (body, head, unit) => {
        let p = JSON.parse(body.toString('utf8'))
        return { ok: p.day === unit.key && Array.isArray(p.rows), parsed: p }
    },
    isMissing: (p) => p.rows.length === 0,
    rowsOf: (p, ds, range) => p.rows,
})

let saveDemo = async (name, opt) => {
    let rd = readerOf('w-dwdata-demo', 'saveDemo', opt, [...SAVE_KEYS, ...RUN_KEYS])
    rejectOpt(rd)
    rejectProxy(rd)
    checkName(name)
    let endpoint = readEndpoint(rd, 'https://demo.example/api/')
    let fdData = readFdWrite(rd)
    let { dayStart, dayEnd } = readDayRange(rd)
    let rf = readRefetch(rd)
    let run = readRun(rd, { timeRequestGap: 1000, timeRequest: 30000, timeGrace: 0, userAgent: null })
    return runSave([{ adapter, datasets: ['price'] }], { root: rootOf(fdData, name), endpoints: { demo: endpoint }, from: dayStart, to: dayEnd, ...rf, run })
}

//定時同步: 每隔timeSyncInterval存檔一次, 回傳 { run, stop }
let syncDemo = (name, opt) => {
    let rd = readerOf('w-dwdata-demo', 'syncDemo', opt, [...SAVE_KEYS, ...RUN_KEYS])
    rejectOpt(rd)
    rejectProxy(rd)
    checkName(name)
    let endpoint = readEndpoint(rd, 'https://demo.example/api/')
    let fdData = readFdWrite(rd)
    let { dayStart, dayEnd } = readDayRange(rd)
    let rf = readRefetch(rd)
    let run = readRun(rd, { timeRequestGap: 1000, timeRequest: 30000, timeGrace: 0, userAgent: null, timeSyncInterval: 3600000 })
    let settings = { root: rootOf(fdData, name), endpoints: { demo: endpoint }, from: dayStart, to: dayEnd, ...rf, run }
    return createSync((signal) => runSave([{ adapter, datasets: ['price'] }], settings, signal), {
        timeSyncInterval: run.timeSyncInterval,
        label: 'demo',
        onTrace: run.onTrace, //須一併給: 各輪之存檔以signal.onTrace送出事件, 不用settings.run.onTrace
    })
}
```

## 測試輔助(`test/tools/`,隨包發布)

`fakeTimers.mjs`(假時鐘與以事件推進之 `traceAdvance`)、`fakeServer.mjs`(本機假伺服器,`listen(0)`)、`netGuard.mjs`(`install()` 起擋非本機之 TCP、UDP 與 DNS 查詢,`uninstall()` 還原並回傳被擋之主機;須有 `w-package-tools` 1.1.51 以後之版本,使用端列為開發依賴)、`resetGates.mjs`(重設節制狀態)、`adapterContract.mjs`(鉤子之契約檢查:以 codes 為 null 之 parsed 驗 keysOf,非空本體得空鍵者不合)、`syncStop.mjs`(`stopAtSyncDone(n)`:於第 n 個 `syncDone` 之觀察回調內同步停止同步任務)、`syncSchedule.mjs`(`checkSchedule(createSync, seed)`:以隨機之 `run`、`stop`、回調內之 `run`/`stop` 與輪之快慢成敗檢查同步任務)、`toyAdapters.mjs`(契約測試之玩具來源:日單位 replace、一請求全史分月 merge、相鄰缺年分頁 merge 含計數核對之範例);開發用:`mutate.mjs` 與 `mutations.mjs`(變異驗證之跑器與清單,`node test/tools/mutate.mjs --out ./tmp/<案名>`;植入後不能解析者判為 `SYNTAX`,屬失敗而不計入殺死;加 `--check` 只核對全部錨點與語法,不跑測試).

## Test

```alias
npm test
```

| 檔 | 案數 | 內容 |
|---|---|---|
| `unit-retryAfter` | 10 | Retry-After 之整數秒、三種 HTTP 日期、多值、不合、閏年與閏秒與年份邊界 |
| `unit-gate` | 18 | 以鍵節制之間隔、在途上限、冷卻、時基、快照不再包層(含他份副本)、排隊中停止、未曾等待者之 `waited` 為 0 |
| `unit-opts` | 21 | 選項之讀取與拒收,訊息不帶值;讀取之次序、網址照所給、資料根目錄之純空白段 |
| `unit-adapter` | 12 | 鉤子之驗證(選填為 null 視為未給)、時差時鐘(含日期邊界)、契約檢查(含 merges 之鍵形狀)、玩具來源之日期輔助與開放中判定 |
| `unit-unitStore` | 10 | 單位檔之雜湊、端點、配對、無法讀取及其代碼、只有本體 |
| `unit-sync` | 16 | 定時同步(假時鐘、stopAtSyncDone、一輪開始前停止、回調內重新起動、停止後再起動、隨機排程) |
| `unit-exports` | 3 | 公開面、不含特定來源 |
| `unit-mutate` | 3 | 變異跑器之判定:錨點不符、植入後不能解析、殺死、存活、案數為 0;判定後還原原檔 |
| `unit-netGuard` | 3 | 連外之攔截:各種呼叫形式之攔下與紀錄、本機者放行、解除後還原 |
| `api-callbacks` | 46 | 使用端之回呼給成 `async`:可等待者與同步者之結果、事件與請求之次序相同,須同步者拒絕而不送出,回傳不影響結果者不成為未處理之拒絕 |
| `api-inputs` | 22 | 寫入目標之路徑(Windows 保留名與以點、空白結尾之段;各種名稱之收拒與 wsemi 建立資料夾之函數相同)、設定之讀取(讀取拋錯、存取器、上下界)、表頭之讀取(檔首之 BOM、占用與毀損之分別)、帶帳密之網址、固定時差之時鐘 |
| `api-request` | 28 | 請求端(本機假伺服器):分類、重試、停抓、轉址(含取消原本體失敗或遲未完成者)、請求之形狀與快照、紀錄輸出之拋錯、標頭名不分大小寫、回調內停止、不重試不停抓之回應 |
| `api-requestKinds` | 41 | 來源自訂之分類名(檢測、原樣出現、只依其 `halt` 停抓)、`halt: 'none'`、`classifyStatus` 未帶 `retryAfter` 者取回應之 Retry-After、`result` 與 `retry` 事件之 `code`、只在曾等待時送出之 `gate` |
| `api-units` | 32 | 單位迴圈與提交(三種玩具來源) |
| `api-unitsAdopter` | 33 | 採用端回饋之修正:冷卻跨呼叫、壞檔不覆寫、isOpen之stored與表頭更新、env.stored、輔助請求之標籤與共用、計數核對、failed之request;下載與讀取之分類與存檔一致;已存資料之單位而本輪回空之回報、以連結保存之單位之讀取 |
| `api-unitsRepair` | 12 | 已存之檔不合格而來源回無資料、已存資料而資料集無列之單位回空、補回表頭而有舊鍵缺席、`first` 與 `last`、未送出之紀錄、讀取之範圍 |
| `api-unitsPaths` | 6 | 資料根目錄內之 `..` 接於目錄連結之後者(存檔、讀取、互斥之鍵);Windows 之路徑與 `path.join` 相同 |
| `api-unitsSettings` | 19 | `runSave`、`runDownload`、`runRead` 之設定:呼叫時之快照、網址正規化、陣列逐元素檢測、執行參數之界線值、訊息指明不合之鍵;下載時鉤子所見之環境與表頭;無分桶之報表不讀子資料夾;互斥之鍵與等候中停止;網址照所給;資料根目錄之純空白段與訊息所用之名稱 |

刪除資料須使用者決定:新回應少鍵(`shrunk`)或舊鍵不在新回應(`notInResponse`)時,底層保留舊檔並每輪回報(status 為 `anomaly`);確認來源已合法刪除者,刪除該單位之 `.head.json` 與 `.body.gz` 後再存檔即以新回應為準.

## Breaking changes

### 晚於 1.0.28 之版本

- **`gate` 事件只在該次送出前曾等待時送出**(`onTrace`):改前,未等待者亦送一則(`ms` 為取得許可本身之耗時,不足 1 毫秒);改後,曾送出 `wait` 者才有 `gate`,只等待同鍵在途之請求結束者亦不送.怎麼改:以 `gate` 之則數計送出次數者改用 `attempt`.
- **`result`、`retry` 事件多一鍵 `code`**(`onTrace`):改前沒有;改後為該次分類之代碼,無則 `null`.怎麼改:對整個事件物件作相等比對者補此鍵.
- **資料根目錄內之 `..` 於 Windows 以外不再依字面消去**(`runSave` 之 `settings.root`、`runRead` 之 `ctx.root`):改前,`/a/link/../data`(`link` 為目錄連結)落在 `/a/data`;改後落在 `link` 所指處之上一層之 `data`,與以同一字串直接讀寫相同.`..` 之前為不存在之資料夾者,存檔時會建立該資料夾.怎麼改:不含 `..`,或 `..` 之前不是目錄連結者不須改動;其餘者先把改前所存之資料夾移至新位置,或改給不含 `..` 之路徑,否則會當成未存而重取.
- **讀檔失敗之代碼只為系統與 Node 之錯誤碼**(`runSave` 之紀錄與 `runRead` 之訊息 `can not read data file: …` 內之 `code[…]`):改前為錯誤之 `code` 原值;改後,不在 wsemi `getDiagBriefErr` 所列者(如 `ERR_ACCESS_DENIED`)為 `readError`.怎麼改:常見之 `EBUSY`、`EACCES`、`EPERM` 等不變.
- **`test/tools/netGuard.mjs` 須有 `w-package-tools` 1.1.51 以後之版本**:改由該套件之 `installNetGuard` 攔截,`install()`、`uninstall()` 之用法不變,另含 UDP 與 DNS 查詢;本機名稱與本機網卡之位址視為本機.怎麼改:使用端取用此檔者,把 `w-package-tools` 列為開發依賴.

下列為新增或修正,既有之呼叫不須改動:`createRequester` 之 `settings.kinds`(來源自訂之分類名);分類之 `halt: 'none'`(`invalidResponse` 用盡重試後不停抓);於 Windows,尚未建立而只差希臘文詞尾字母大小寫之兩種寫法視為同一資料夾而依序存檔.

### 晚於 1.0.27 之版本

- **寫入函數之 `opt.fdData` 之最末段亦依 Windows 之名稱規則檢測**(`readFdWrite`;只限 Windows):改前,最末段含控制字元或 `<>:"|?*`(如 `'./a<b'`)者由 `runSave` 拒絕,訊息為 `invalid settings.root: …`,同步任務則建立成功而每輪失敗;改後於入口即拋 `invalid opt.fdData: must not contain a name with control characters or <>:"|?*`.怎麼改:改用其他資料夾名;比對訊息字串者改用新字串.
- **寫入目標拒絕孤立之代理碼元**(`readFdWrite` 之 `opt.fdData`、`runSave` 之 `settings.root`;各平台):改前,入口照收,取得資料後才以 `kind: 'saveError'` 失敗;改後於建夾與連網之前,前者拋 `invalid opt.fdData: must not contain a lone surrogate`,後者 reject `invalid settings.root: …`(給了 `rootName` 者為該名稱).怎麼改:給完整之 Unicode 字串;以 `saveError` 判斷此情形者改為接住錯誤.

下列為新增或修正,既有之呼叫不須改動:`runSave` 之 `settings` 與 `runRead` 之 `ctx` 可給 `rootName`(見〈資料根目錄之訊息所用之名稱〉);跟隨同源轉址時,不再等待原回應之本體取消完成(改前,取消遲未完成者使該請求與同鍵其後之請求一直等待,逾時亦解不開);`test/tools/mutate.mjs` 對植入後不能解析之檔改判 `SYNTAX`(改前誤計為殺死),以其判定統計殺死數者,該類項目須改正錨點.

### 晚於 1.0.26 之版本

- **已存資料而資料集無列之單位,本輪回空而歸為 `outOfWindow`,或已存資料之鍵數為 0 而歸為 `transient` 者,亦記入 `missing`**(`runSave`):改前此二者不記,其他空回應皆記;改後一律記入.怎麼改:以 `missing` 之筆數判斷須否處理者,此類單位自此計入.
- **`fixedOffsetClock` 之 `dayOf` 只收數值**:改前,`null`、布林換算為 1970-01-01 前後之日期,`BigInt` 拋引擎之錯誤;改後皆拋 `invalid ms: must be a number of milliseconds within the years 0000 to 9999`.怎麼改:給毫秒之數值.
- **以存取器提供設定而讀取拋錯者,改為該鍵之固定訊息**(`runSave` 之 `settings`;`runDownload` 之 `ctx.endpointExact`、`ctx.timers`):改前為整體之訊息(`invalid settings: must be a readable object`、`invalid ctx: must be …`);改後為 `invalid settings.<鍵>: must be …`、`invalid ctx.<鍵>: must be …`.怎麼改:比對訊息字串者改用新字串.
- **`createSync` 停止後才以 `signal.onStop` 登記之回呼,其同步之拋錯不再外流**:改前由 `onStop` 拋出;改後與 `stop()` 時相同,忽略該錯誤.怎麼改:不須改動.

### 晚於 1.0.25 之版本

- **寫入目標之路徑拒絕 Windows 保留名與以點、空白結尾之段**(只限 Windows):改前,`opt.fdData`(`readFdWrite`)、`runSave` 之 `settings.root` 與 `bucketOf` 之回傳含此類名稱者,先完成下載才以 `kind: 'saveError'` 失敗;改後前者拋錯、`runSave` reject(`must not contain a name that is reserved on Windows or ends with a dot or space`),二者皆先於建夾與請求;分桶者該單位記 `invalidUnit`,先於取得該單位與寫檔(分桶須待 `listUnits` 列出單位後才得知).怎麼改:改用其他資料夾名;以 `saveError` 判斷此情形者改為接住錯誤.
- **給成 `async` 之鉤子改為等待其結果**(`bucketOf`、`clock.dayOf`、`keysOf`、`unitKeyOfDay`、`isUnitKey`、`isOpen`、`classifyEmpty`、`checkStored`、`isMissing`、`rowsOf`、`mergeBodies`):改前,Promise 被當成結果,多數沒有提示(如 `isOpen` 使已存之單位一律略過、`isMissing` 不記 `missing`、`unitKeyOfDay` 使 `refetchDays` 無作用、`isUnitKey` 與 `bucketOf` 使 `runRead` 得 0 列);改後與同步者相同.怎麼改:同步之鉤子不須改動;原已給成 `async` 者,略過之單位會依 `isOpen` 之結果重取.
- **須同步之函數給成 `async` 者拒絕**(`gateKeyOf`、`classify`、`classifyStatus`、`signal.stopped`、`timers.now`、`timers.mono`;各自之回報見〈回呼之同步與非同步〉):改前,`gateKeyOf` 改用主機為鍵、`stopped` 視為未停止、`now` 與 `mono` 使節制失效,皆無提示;`classify`、`classifyStatus` 之 `code` 為 `'kind'`.怎麼改:改為同步之函數;`classify` 須非同步處理者,只判形狀,其餘移至 `obtain`.
- **帶帳號或密碼之網址不送出**(`env.fetch`、`createRequester` 之 `fetch`):改前,以 `network` 退避重試至用盡(實際未送出任何請求),並計入 `attempts`;改後立即回 `{ kind: 'invalidRequest', code: 'request' }`.`redirect: 'sameOrigin'` 而目標帶帳密者不跟隨,回 `{ kind: 'invalidResponse', code: 'redirect' }`.怎麼改:帳密改以 `headers: { Authorization: … }` 送出.
- **`checkName` 拒絕只含空白之名稱**(含全形空白):改前只拒半形空白;改後一律拋 `invalid name: must be a non-blank string`(半形空白者之訊息亦改為此句).怎麼改:給含文字之名稱;比對訊息字串者改用新字串.
- **`rejectProxy` 於 `opt` 本身無效時拋錯**:改前,`opt` 為非一般物件者靜默返回;改後拋 `invalid opt: must be a readable object`(與 `rejectOpt` 同).怎麼改:先呼叫 `rejectOpt` 者不須改動.
- **設定以存取器提供而讀取拋錯者,改為該鍵之固定訊息**(`createRequester`、`createSync` 之各鍵,`readEndpoint`、`readEndpoints` 之 `settings.exact`):改前原錯誤直接拋出;改後為 `invalid settings.<鍵>: must be …`(`createSync` 為 `invalid s.<鍵>: …`).怎麼改:依原錯誤分派者改看訊息.
- **陣列之元素為存取器者拒絕**(`opt.refetchDays`,`runSave` 之 `datasets`、`settings.refetchDays`):改前讀取其值;改後不讀而拒.怎麼改:給一般之陣列.
- **表頭檔之檔首帶 BOM 者視為合格**:改前判為壞檔而重取;改後照常讀取.空檔、內容截斷與檔案被占用之判定不變.怎麼改:不須改動.
- **`fixedOffsetClock` 之 `dayOf` 只收年份 0000~9999 內之時刻**:改前,非有限數拋 `Invalid time value`,範圍外之時刻回傳不完整之字串,`Date` 物件則換算為其毫秒;改後三者皆拋 `invalid ms: must be a number of milliseconds within the years 0000 to 9999`.怎麼改:給 `Date` 物件者改給其 `getTime()`;比對訊息字串者改用新字串.

自訂之 `timers` 與 `signal`:`now`、`mono` 於取用時、`stopped` 於入口各多呼叫一次(檢查是否為 `async`);以呼叫次數決定回傳值之替身須調整.

### 晚於 1.0.24 之版本

- **已存之檔不合格而來源回無資料者,一律記為 `unrepaired`**:改前,已存之檔缺表頭、雜湊或大小不符、端點不同而其本體仍可解析,本輪來源回 `closed`、`notListed`、`unconfirmed`、`transient` 者,`replace` 記 `shrunk`、`merge` 記 `notInResponse`,status 為 `anomaly`;改後記入 `failed`(`kind: 'unrepaired'`),status 為 `failed`,不再記縮減,`unit` 事件為 `failed`/`unrepaired`.原檔照舊不動、不寫記號.怎麼改:依 `shrunk`、`notInResponse` 分派者,該情形改看 `failed` 之 `kind`;確認該檔可棄者刪除該單位之兩檔.
- **補回表頭而有舊鍵不在新回應之單位,其後各輪仍重取並回報**(`merge`):改前,該輪記一次 `notInResponse` 後即以該輪為取得時刻,已結束之單位其後略過而不再回報;改後表頭之 `fetchedAt` 記為 `1970-01-01T00:00:00.000Z`,每輪重取並回報(status 為 `anomaly`),至來源補齊或使用者處置.怎麼改:確認來源已合法刪除者,刪除該單位之兩檔後再存檔;自行讀取表頭之 `fetchedAt` 者,此值表示取得時刻不明.
- **於 `syncDone` 之回調內呼叫 `run()` 者立即執行新一輪**(`createSync`):改前,該次 `run()` 被當成上一輪未結束而略過(送 `syncSkip`),須等整個間隔;改後立即執行.怎麼改:為避開此事而以 `setTimeout` 等延後呼叫者,可直接呼叫;於回調內無條件呼叫 `run()` 者會連續執行不停,須自行加條件或改由間隔觸發.
- **`stop()` 之後、舊輪尚未結束時再 `run()` 者,舊輪結束後立即執行新一輪**(`createSync`):改前,該次 `run()` 只送 `syncSkip`,新一輪須等整個間隔;改後於舊輪結束後立即執行一次(不並行;其間又 `stop()` 者不執行),且該次 `run()` 不送 `syncSkip`.怎麼改:以 `syncSkip` 判斷此情形者改看其後之 `syncRun`.
- **於 `attempt` 事件之回調內停止者,該次請求不送出**:改前照送並計入 `attempts`;改後結果為 `kind: 'stopped'`,`attempts` 不計入.怎麼改:不須改動;以 `attempt` 事件計算送出數者,於該回調內停止時該次不算.
- **資料根目錄拒絕純空白與含純空白路徑段者**(如 `'  '`、`'./data/ /x'`):改前,`opt.fdData`(`readFdWrite`)、`settings.root`、`ctx.root` 照收而寫入或讀取以空白為名之資料夾;改後前者拋錯、後二者 reject(`must be a non-blank string`、`must not contain a blank path segment`),先於任何建夾與請求;讀取函數之 `opt.fdData`(`readFdRead`)視為無效而改用 `'./data'`(`opt.debug` 為 true 時警告),其警告文字由 `must be a non-empty string without NUL characters` 改為 `must be a non-blank string without blank path segments or NUL characters`(空字串等原即無效者亦印新文字).含 NUL 之 `root` 亦於入口即 reject(改前於讀寫檔案時才失敗).怎麼改:給不含純空白路徑段之路徑;既有資料存於此類資料夾者先改名;比對警告字串者改用新字串.
- **`opt.onTrace` 不是函數者警告**:改前靜默視為未給;改後 `opt.debug` 為 true 時照其他鍵印出警告,其餘不變.怎麼改:給函數或不給.
- **冷卻中而未送出之紀錄,同一次執行、同一節制鍵至多印一列**:改前每個請求各印一列.怎麼改:以列數計算未抓之單位者,改用結果之 `failed`.
- **`opt.debug`、`opt.funLog` 晚於其他鍵讀取**(`readerOf`):改前依 `keys` 之次序.只影響以存取器提供選項且依賴讀取次序者.怎麼改:不須改動.

下列為新增或修正,既有之呼叫不須改動:`readEndpoint`、`readEndpoints`、`toEndpoint` 之 `settings.exact` 與 `runSave`、`runDownload` 之 `endpointExact`(預設照舊補結尾之 `/`);同一行程內以不同寫法指向同一資料夾之存檔依序執行;`timeRetry` 為 0 而重試次數很大時,等待不再為 `NaN`.

自 `endpointExact` 不給改為給 `true`,且使用之網址因此不同(少了結尾之 `/`)者,先前所存之檔視為端點不同,於下一次存檔重取一次.

### 晚於 1.0.23 之版本

- **無法照送之請求改為拒收**(`env.fetch` 與 `createRequester` 之 `fetch`):改前,`GET`、`POST` 以外之 `method`(含小寫之 `'post'`)一律以 `GET` 送出,非字串之 `body` 與 `GET` 之 `body` 被丟棄,非一般物件之 `headers`(如 `Headers` 實例)之內容未送出;三者皆無提示.改後,小寫之 `method` 照收,其餘不送出而回 `{ kind: 'invalidRequest', code: 'method' | 'body' | 'headers' }`.怎麼改:只用 `GET`、`POST`;物件之本體先以 `JSON.stringify` 或 `URLSearchParams` 之 `toString()` 轉為字串並自行設 `Content-Type`;`GET` 不帶 `body`;`Headers` 實例改為一般物件(`Object.fromEntries(headers)`).
- **`runDownload` 對缺 `attempts` 之失敗結果改回 `obtainError`**:改前,`obtain` 自組 `{ kind: 'network' }` 之類(請求層之分類而無 `attempts`)者,`runDownload` 回該 `kind`,`runSave` 則記 `obtainError`;改後兩者皆為 `obtainError`.怎麼改:`obtain` 將 `env.fetch` 之失敗結果原樣回傳;內容不合則回 `{ kind: 'invalid', code }`.
- **陣列之空洞視為無效元素**:改前,`groups[i].datasets` 與 `settings.refetchDays` 之空洞(如 `[ , 'price']`)不受檢查;改後 `runSave` reject.怎麼改:給不含空洞之陣列.
- **設定不合之訊息指明該鍵**:改前,`settings.to` 不合時訊息寫 `settings.from`,`settings.refetchRecent`、`settings.recheckMissing` 不合時寫 `settings.refetchDays`;改後各寫其鍵.怎麼改:比對訊息字串者改用新字串.
- **一輪開始前停止者不執行該輪**(`createSync`):改前,於 `syncRun` 事件之回調內,或 `run()` 後隨即 `stop()`,該輪之 `runRound` 仍被呼叫一次(其 `signal` 已為停止);改後不呼叫.怎麼改:不須改動;必須執行一次者,於該輪完成後再 `stop()`.
- **標頭名不分大小寫**:改前,`headers` 以小寫給 `accept` 者與預設之 `Accept: */*` 併為一列送出,給 `user-agent` 者與 `settings.userAgent` 併送;改後,`accept` 只送所給之值,`settings.userAgent` 有值時取代所給之同名標頭(寫 `Accept`、`User-Agent` 者原即如此).怎麼改:不須改動.

下列為放寬,既有之呼叫不須改動:未正規化之合法網址(如缺結尾之 `/`)可直接給 `runSave`、`runDownload`;選填之設定與鉤子可給 `null`;`settings.log` 拋錯不再使請求 reject;同鍵排隊中停止者立即返回;呼叫後改動 `settings`、`ctx`、`req` 不再影響進行中之工作;無分桶之報表不因根層之無關子資料夾無法讀取而 reject.

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-dwdata-source/global.html).

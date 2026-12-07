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
| createRequester | settings, settings.source, [settings.timers], [settings.userAgent], [settings.timeRequest], [settings.maxBodyBytes], [settings.redirect], [settings.gateKeyOf], [settings.classifyStatus], [settings.retry], [settings.timeRequestGap], [settings.inflight], [settings.timeHaltCooldown], [settings.onTrace], [settings.log] | 建立請求端(工廠；設定給了而無效即同步拋固定訊息，不帶值)。請求端之fetch為底層之唯一請求入口：每次送出(含重試)前經以鍵節制(gateKeyOf，預設為主機；同鍵之間隔取前後兩者之較大者、同鍵在途上限inflight)；冷卻中之鍵或來源，剩餘不超過retry.timeRetryMax者等待，超過者不送出(回傳kind為'notRequested'、halted為true)。 |
| defineAdapter | def | 定義來源之鉤子(工廠類：不合即同步拋固定訊息'invalid def...: must be ...'，不帶值；未列之鍵即拒)。鉤子： |
| fixedOffsetClock | offsetMin | 固定時差之時鐘(無日光節約；日光節約之時區由來源自算)：dayOf(ms)為該時刻於此時差下之日期'YYYY-MM-DD'，midnightOf(day)為該日00:00之時刻(毫秒；day非有效日期時為NaN)。台北為480，UTC為0。 |
| runSave | groups, settings, [signal] | 依設定補抓並存檔一次：各報表(鉤子)依序經單位迴圈——列單位(listUnits) → 讀既有之檔(readUnit加checkStored；不存在、寫到一半、壞檔、表頭雜湊或端點不符者須重取，其中本體仍過checkStored者作為依鍵提交之基準；檔案存在而無法讀取者記入failed(kind為'readError')、不重取不覆寫) → 決定略過或須取(已存且合格者略過；記號'notListed'、'closed'略過，'unconfirmed'略過並記入missing；opt.refetchDays、refetchRecent所指與isOpen者一律重取；recheckMissing重驗記號與資料集無列者) → 取得(obtain；env.needed為本輪須取之單位鍵) → 寫前驗新本體(checkStored) → 依鍵提交(replace：新鍵集須涵蓋舊鍵集，否則保留舊檔並記入shrunk；merge：以mergeBodies合併，合併後之鍵須恰為新舊之聯集，舊鍵不在新回應者保留並記入notInResponse) → 新舊本體位元組相同不寫(開放中而重取者以新之取得時刻再問isOpen，轉為false者只更新表頭)。已存之檔不合格(壞檔、只有本體、完整解析不過者)且非可作基準之資料、亦非只有端點不同之合格記號，而本輪無資料可寫(空回應)者：不寫記號、不動原檔，記入failed(kind為'unrepaired')。已存資料(含可作基準者)之單位而本輪回空為'closed'、'notListed'、'unconfirmed'、'transient'者，皆不寫、不動原檔，replace記入shrunk(nNew為0)、merge記入notInResponse(舊鍵數)，status為'anomaly'('transient'亦不只計nPending；unit事件之kind為空回應之類別；已存資料之鍵數為0而'transient'者無可縮減，照舊計nPending；已存本體之keysOf不合者記入failed(kind為'invalidKeys'))；'outOfWindow'(窗外，來源已不提供)不論已存與否皆記入unavailable(非資料之縮減)；以上皆以上述之unrepaired為先。單位失敗記入failed、續抓他單位；停抓只停同鍵或同來源。signal停止者於下一個單位前停止(進行中之請求於送出前與重試等待中停止)。 |
| runDownload | adapter, ctx, [signal] | 下載範圍內各單位之資料(不存檔)：依listUnits列單位(fdSource為null)，逐單位經obtain取得(env.needed為全部單位，可一請求取多單位)，以checkStored驗後取rowsOf(parsed, dataset, { from, to })；空回應之單位不產生列；任一單位失敗(含列舉失敗、停抓)即停止並回傳ok為false(kind為該失敗之分類；obtain回 { kind: 'invalid' } 者為'invalid'，與runSave一致)。設定不合即reject固定訊息。 |
| runRead | adapter, ctx | 讀取已存之單位(不連網；非同步逐檔讀取)：列出&lt;root>/&lt;source>/&lt;dir...>(及其分桶夾)內之表頭檔與本體檔(只有本體之單位亦列入，讀之即為壞檔而reject，不靜默少列；符號連結與目錄連結〔junction〕依其目標判定〔stat跟隨，與存檔經路徑讀取一致〕：目標不存在者略過；目標無法判定者，分桶夾內與根層之單位檔照列〔交讀取判定，讀不到即reject 'can not read data file'〕，根層之其他項於可能有分桶之報表〔給了bucketOf者〕以讀資料夾失敗reject、於無分桶之報表略過)，鍵經isUnitKey、所在之分桶與bucketOf(key)相符、且在範圍內(由unitKeyOfDay(from)至unitKeyOfDay(to))者依鍵遞增讀取並驗(readUnit與checkStored；不核端點)；其他檔與資料夾略過。不合者重讀一次(避開與進行中之存檔交錯)，仍不合即reject 'invalid data file: must be a complete file written by the save function (save again to fetch it), report[...] unit[...]'；檔案存在而無法讀取reject 'can not read data file: report[...] unit[...] code[...]'；rowsOf拋錯或非陣列reject 'can not convert rows: report[...] unit[...]'(來源之錯誤原文不外露)；讀資料夾失敗reject 'can not read data folder: report[...] code[...]'(不含路徑)；資料夾不存在回傳空結果。state為'data'者取rowsOf(parsed, dataset, { from, to })；資料集無列者與state為'unconfirmed'者記入missing。 |
| createSync | runRound, s, s.timeSyncInterval, s.label, [s.timers], [s.onTrace] | 建立定時同步之任務(工廠；設定不合即同步拋固定訊息)。runRound(signal)執行一輪並回傳Promise(resolve值之status與kind供syncDone事件)；signal為 { stopped(), onStop(cb), onTrace }：stopped()於stop後為true(其後再run亦不使舊輪恢復)，onStop(cb)登記stop時之回呼(回傳取消登記之函數)，onTrace為stop後即不再轉呼叫之觀察回調(未給onTrace時為null)。 |
| readerOf | pkg, fn, opt, keys | 入口之讀取函數：以wsemi之getOptReader建立，keys之各鍵於入口預讀為快照(V11)，警告之前綴為'&lt;pkg> &lt;fn>'。pkg、fn為程式常數，不合即同步拋。 |
| rejectOpt | rd | 有嚴格鍵之入口於最前拒非一般物件或不可讀之opt(V4丙)：rd.opt為'invalid'或'unreadable'時拋'invalid opt: must be a readable object'；'absent'與'object'不動作。 |
| rejectProxy | rd | 會連網之入口拒opt.proxy(家族之一致處置；dspec §11第655行「是否連網」為K3之例外)：給了(含讀取拋錯；undefined與null視為未給)即拋'invalid opt.proxy: must be absent (proxies are not supported; use NODE_USE_ENV_PROXY=1 with HTTPS_PROXY)'。 |
| readRun | rd, defaults | 讀取執行參數(無效改用預設，不拋；opt.debug為true時警告)。defaults為來源所給之預設(工廠類之設定，不合即同步拋)：timeRequestGap、timeRequest、timeGrace、userAgent(null為不送)必給；timeSyncInterval給了(同步之入口)才讀opt.timeSyncInterval。retryTimes(3)、timeRetry(1000)、timeRetryMax(60000)、netFailTimes(3)、useShowLog(false)之預設為底層所定。onTrace取快照之原值，非函數視為未給。 |
| toEndpoint | v | 將網址轉為使用之值：須為字串、以http://或https://接主機起首、不含空白、控制字元、反斜線、'?'、'#'、不含帳密且可解析；使用之值取自解析結果(來源加路徑，路徑補結尾之'/')，使檢查之值即使用之值。不合者回傳null。 |
| readEndpoint | rd, def | 讀取單一來源之opt.endpoint(下載來源，嚴格鍵)：未給用def；給了而非合格之網址(見toEndpoint)或讀取拋錯即拋'invalid opt.endpoint: must be an http or https URL without credentials, query, fragment or spaces'。 |
| readEndpoints | rd, defaults | 讀取多來源之opt.endpoint(下載來源，嚴格鍵)：未給時各來源用其預設；給了須為一般物件，其鍵須為已知之來源代號，各值須為合格之網址(資料屬性；存取器不讀)；不合或讀取拋錯即拋'invalid opt.endpoint: must be an object whose keys are among ... and whose values are http or https URLs ...'(只列允許之來源代號，不帶輸入值)。 |
| readFdWrite | rd | 讀取寫入函數之opt.fdData(寫入目標，嚴格鍵；dspec §11第660行)：未給用'./data'；給了而無效(非字串、空字串、含NUL)或讀取拋錯即拋，不改用預設。 |
| readFdRead | rd | 讀取讀取函數之opt.fdData(只供讀取之來源資料夾；dspec §11第660行末句依K3)：未給或給了而無效(非字串、空字串、含NUL、讀取拋錯)改用'./data'，opt.debug為true時警告。 |
| readDay | rd, key | 讀取決定資料範圍之日期(嚴格鍵)：未給為null；給了而非有效之'YYYY-MM-DD'或讀取拋錯即拋'invalid opt.&lt;key>: must be a date string YYYY-MM-DD'。 |
| readDayRange | rd | 讀取opt.dayStart與opt.dayEnd(嚴格鍵；起迄之先後亦檢，原則4)：迄日早於起日即拋'invalid opt.dayEnd: must be a date string YYYY-MM-DD not earlier than opt.dayStart'。 |
| readRefetch | rd | 讀取重抓之選項(皆為嚴格鍵，給了而無效即拋)：opt.refetchDays(至多10000個'YYYY-MM-DD'之陣列，去重複；元素之訊息帶索引)、opt.refetchRecent(非負整數)、opt.recheckMissing(布林)。 |
| checkName | name | 檢測name(資料夾名；一般參數)，無效即拋wsemi之chkPath(name, 'name', { segment: true })之訊息(不帶輸入值)。 |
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
- **逐列之內容檢核在 `obtain` 以 `{ kind: 'invalid', code }` 回報**(只該單位失敗);`env.fetch` 之 `classify` 只驗回應之形狀.列級之不合若歸 `invalidResponse`,會用盡重試而停抓同鍵,一個決定性之壞列會停掉同主機之全部報表.
- **本輪之已存狀態**(整報表讀完才判開放與取得):`env.stored(key)` → `{ state, fetchedAt }`(`state` 為 `'data'`、`'unconfirmed'`、`'notListed'`、`'closed'`、`'absent'`、`'bad'`、`'error'`;本輪之快照)、`env.storedKeys(state = 'data')`、`env.readStored(key)`(讀取時之磁碟上該單位之完整 parsed;本輪已補存者即為新內容,可與 `env.stored` 不同步).`checkStored` 之 `codes` 只為效能,不得據以推斷呼叫之階段.
- **開放中之單位**:`isOpen(unit, env, stored)` 之 `stored` 即該單位之已存狀態(以此為準),可表達「已存本體取得於單位結束前 ⇒ 仍開放」(月中取得之月於月後重取一次並依鍵提交);重取而本體位元組相同時,底層以新之取得時刻再問一次 `isOpen`(`env.stored` 亦為新狀態),轉為 false 者只更新表頭,其後不再重取;新回應未涵蓋舊鍵(`notInResponse`)者取得時刻不前進(仍開放、每輪回報).只更新表頭者計入 `nUnchanged`(以 `unit` 事件之 `refreshed` 觀察).
- **一請求供多單位(快取)者帶回取得時刻**:`env.fetch` 之結果帶 `fetchedAt`(呼叫時之毫秒);以快取之回應供他單位時,`obtain` 回 `{ kind: 'ok', body, fetchedAt }`,表頭以該時刻為取得時刻(處理中跨過單位結束者不致誤記為結束後取得).
- 提交依鍵:`replace` 之新鍵集須涵蓋舊鍵集才寫(否則保留舊檔並記入 `shrunk`);`merge` 以穩定鍵合併,舊鍵保留並記入 `notInResponse`.兩者皆不自動刪除舊鍵.
- **已存資料之單位而本輪回空**:`classifyEmpty` 回 `closed`、`notListed`、`unconfirmed`、`transient` 者,皆不寫、不動原檔,`replace` 記入 `shrunk`(`nNew` 為 0)、`merge` 記入 `notInResponse`(舊鍵數),status 為 `anomaly`;`transient` 亦不只計 `nPending`(`unit` 事件之 `kind` 為該空回應之類別);已存資料之鍵數為 0 者無可縮減,`transient` 照舊計 `nPending`;已存本體之 `keysOf` 不合者記 `failed`(`kind: 'invalidKeys'`),不當成 0 鍵.如當期單位之資料整期自來源消失,不再只見 `nPending` 而 status 為 `upToDate`.`outOfWindow`(窗外,來源已不提供該單位)不論已存與否皆記入 `unavailable`:不是資料之縮減,不提示「確認後刪兩檔重建」(窗外之單位刪後無從重取).未存或只存記號之單位照舊(`transient` 計 `nPending`).以上皆以「不合格而無從作基準之已存檔記 `unrepaired`」(見上)為先.
- 寫前以 `checkStored` 驗新本體;新舊本體位元組相同不寫本體(開放中者見上,只更新表頭);表頭帶本體之 SHA-256 與端點,不符即重抓.已存之檔不合格(壞檔、只有本體、完整解析不過者;只有端點不同之合格記號除外)而本輪無資料可寫者不覆寫、不寫記號,`failed` 記 `kind: 'unrepaired'`;確認可棄者刪除該單位之兩檔,下輪即重建.
- `failed` 每筆為 `{ source, report, unit, kind, httpStatus, attempts, request }`:`request` 為該失敗所屬之 `env.fetch` 之呼叫序號(同一次呼叫內自 1 起;停抓而未送出者亦占一號,attempts 為 0);一個請求供多個單位而失敗時(如全史之請求),各單位一筆、帶同一 `request`;`obtain` 回 `{ kind: 'invalid', code, request }`(帶判定所依之 `env.fetch` 結果之 `request`)者亦保留.
- **全史型來源要「範圍內全部單位皆重取並依鍵核對」**:以 `refetchRecent` 給不小於單位數之值(來源以 settings 傳 `Number.MAX_SAFE_INTEGER`;經使用者之 `opt.refetchRecent` 至多 4294967295),不另設選項.
- **分頁型來源核對回應完整**:`listUnits` 以一個計數查詢取各單位之列數存入 `env.shared`/`env.cache`,`obtain` 所得之列數不符者(含整年漏回)回 `{ kind: 'invalid', code: 'incomplete' }`,計數缺該單位者不當成零(`noCount`),頁序不是本頁加 1 或終頁者回 `invalid`(不無限請求)(範例:`test/tools/toyAdapters.mjs` 之 `makeYearlyAdapter({ verifyCounts: true })`).
- 同一個注入之 `timers` 於多次呼叫共用同一份節制與停抓冷卻(與真時鐘相同;同一行程內本套件之他份副本亦共用).
- **下載與讀取之分類與存檔一致**:`runDownload` 遇 obtain 回 `{ kind: 'invalid' }` 者回 `{ ok: false, rows: null, kind: 'invalid' }`(1.0.1 為 `obtainError`;依 `kind` 分派之呼叫端須補 `invalid` 之分支;回 `{ kind: 'ok' }` 而本體非 Buffer 者為 `invalidBody`,與 `runSave` 同;仍遇第一個失敗即返回).`runRead` 亦列只有本體之單位(表頭遺失;鍵經 `isUnitKey`、所在之分桶與 `bucketOf(key)` 相符且在範圍內之 `.body.gz` 檔),重讀仍缺表頭即 reject `invalid data file: …`(與壞檔同一訊息,不靜默少列;無法讀取者仍為 `can not read data file: …`);分桶或鍵不合、範圍外之孤立本體與同名之資料夾略過.確認可棄者刪該單位之本體,或重新存檔補回.
- **以連結保存之單位**:`runRead` 對符號連結與目錄連結(junction)依其目標判定(與存檔經路徑讀取一致):目標為檔者當作單位檔、為資料夾者當作分桶夾;目標不存在之連結略過(同不存在);目標無法判定者(`stat` 失敗而非不存在):分桶夾內與根層之單位檔照列、交讀取判定(讀不到即 reject `can not read data file: …`);根層之其他項於給了 `bucketOf` 之報表可能為分桶夾,reject `can not read data folder: …`(不靜默漏讀),於未給 `bucketOf`(無分桶)之報表略過.分桶夾名須與 `bucketOf` 之回傳逐字相同(大小寫不同之別名不列,與連結無關之既有限制).

#### Example:
```alias
import { defineAdapter, fixedOffsetClock, runSave, runRead, readerOf, rejectOpt, rejectProxy, readRun, readEndpoint, readFdWrite, readDayRange, readRefetch, checkName, RUN_KEYS, SAVE_KEYS } from 'w-dwdata-source/src/WDwdataSource.mjs'
import path from 'path'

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
    return runSave([{ adapter, datasets: ['price'] }], { root: path.resolve(fdData, name), endpoints: { demo: endpoint }, from: dayStart, to: dayEnd, ...rf, run })
}
```

## 測試輔助(`test/tools/`,隨包發布)

`fakeTimers.mjs`(假時鐘與以事件推進之 `traceAdvance`)、`fakeServer.mjs`(本機假伺服器,`listen(0)`)、`netGuard.mjs`(擋非本機之連線)、`resetGates.mjs`(重設節制狀態)、`adapterContract.mjs`(鉤子之契約檢查:以 codes 為 null 之 parsed 驗 keysOf,非空本體得空鍵者不合)、`syncStop.mjs`(`stopAtSyncDone(n)`:於第 n 個 `syncDone` 之觀察回調內同步停止同步任務)、`toyAdapters.mjs`(契約測試之玩具來源:日單位 replace、一請求全史分月 merge、相鄰缺年分頁 merge 含計數核對之範例);開發用:`mutate.mjs` 與 `mutations.mjs`(變異驗證之跑器與清單,`node test/tools/mutate.mjs --out ./tmp/<案名>`).

## Test

```alias
npm test
```

| 檔 | 案數 | 內容 |
|---|---|---|
| `unit-retryAfter` | 10 | Retry-After 之整數秒、三種 HTTP 日期、多值、不合、閏年與閏秒與年份邊界 |
| `unit-gate` | 10 | 以鍵節制之間隔、在途上限、冷卻、時基、快照不再包層(含他份副本) |
| `unit-opts` | 16 | 選項之讀取與拒收,訊息不帶值 |
| `unit-adapter` | 11 | 鉤子之驗證、時差時鐘(含日期邊界)、契約檢查(含 merges 之鍵形狀)、玩具來源之日期輔助與開放中判定 |
| `unit-unitStore` | 9 | 單位檔之雜湊、端點、配對、無法讀取、只有本體 |
| `unit-sync` | 8 | 定時同步(假時鐘、stopAtSyncDone) |
| `unit-exports` | 3 | 公開面、不含特定來源 |
| `api-request` | 18 | 請求端(本機假伺服器) |
| `api-units` | 32 | 單位迴圈與提交(三種玩具來源) |
| `api-unitsAdopter` | 33 | 採用端回饋之修正:冷卻跨呼叫、壞檔不覆寫、isOpen之stored與表頭更新、env.stored、輔助請求之標籤與共用、計數核對、failed之request;下載與讀取之分類與存檔一致;已存資料之單位而本輪回空之回報、以連結保存之單位之讀取 |

刪除資料須使用者決定:新回應少鍵(`shrunk`)或舊鍵不在新回應(`notInResponse`)時,底層保留舊檔並每輪回報(status 為 `anomaly`);確認來源已合法刪除者,刪除該單位之 `.head.json` 與 `.body.gz` 後再存檔即以新回應為準.

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-dwdata-source/global.html).

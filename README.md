# w-dwdata-source
A shared base for the source packages of the w-dwdata family: requests (transport, HTTP classification, retry with Retry-After, keyed throttling, halting), unit files with keyed commits, the unit loop driven by source hooks, periodic sync, and option reading.

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-dwdata-source.svg?style=flat)](https://npmjs.org/package/w-dwdata-source) 
[![license](https://img.shields.io/npm/l/w-dwdata-source.svg?style=flat)](https://npmjs.org/package/w-dwdata-source) 
[![npm download](https://img.shields.io/npm/dt/w-dwdata-source.svg)](https://npmjs.org/package/w-dwdata-source) 
[![npm download](https://img.shields.io/npm/dm/w-dwdata-source.svg)](https://npmjs.org/package/w-dwdata-source) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-dwdata-source.svg)](https://www.jsdelivr.com/package/npm/w-dwdata-source)

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-dwdata-source/global.html).

## Installation

### Using npm(ES6 module):
```alias
npm i w-dwdata-source
```

Node.js 18 or later (built-in `fetch`). Runtime dependency: `wsemi` only.

本套件不含任何特定資料來源之判斷;各來源套件以 `defineAdapter` 之鉤子接入,入口函數(`downloadXxx`/`saveXxx`/`syncXxx`/`readXxx`)留在各來源套件.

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

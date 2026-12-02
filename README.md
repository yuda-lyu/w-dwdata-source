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

`source`、`dir`、`bucketOf`、`datasets`、`clock`、`fmt`、`commit`(`'replace'` 或 `'merge'`)、`keysOf(parsed)`、`listUnits(env)`、`unitKeyOfDay(day)`、`isUnitKey(key)`、`isOpen(unit, env)`、`obtain(unit, env)`、`classifyEmpty(unit, emptyResult, now)`、`checkStored(body, head, unit, codes)`、`isMissing(parsed, dataset)`、`rowsOf(parsed, dataset, range)`、`mergeBodies(oldParsed, newParsed)`、`redirect`、`gateKeyOf(url)`、`classifyStatus(status, headers, body)`.

- `obtain` 為單一取得鉤子:`env.fetch(req, classify)` 經底層之節制、重試與停抓;`env.cache`(一輪內之 Map)使一個請求可供多個單位(如一次取全史再分月),`env.needed`(本輪須取之單位鍵)供來源合併相鄰之缺單位;分頁與跨頁去重留在來源.
- 提交依鍵:`replace` 之新鍵集須涵蓋舊鍵集才寫(否則保留舊檔並記入 `shrunk`);`merge` 以穩定鍵合併,舊鍵保留並記入 `notInResponse`.兩者皆不自動刪除舊鍵.
- 寫前以 `checkStored` 驗新本體;新舊本體位元組相同不寫;表頭帶本體之 SHA-256 與端點,不符即重抓.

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

`fakeTimers.mjs`(假時鐘與以事件推進之 `traceAdvance`)、`fakeServer.mjs`(本機假伺服器,`listen(0)`)、`netGuard.mjs`(擋非本機之連線)、`resetGates.mjs`(重設節制狀態)、`adapterContract.mjs`(鉤子之契約檢查)、`toyAdapters.mjs`(契約測試之玩具來源:日單位 replace、一請求全史分月 merge、相鄰缺年分頁 merge).

## Test

```alias
npm test
```

| 檔 | 案數 | 內容 |
|---|---|---|
| `unit-retryAfter` | 8 | Retry-After 之整數秒、三種 HTTP 日期、多值、不合 |
| `unit-gate` | 8 | 以鍵節制之間隔、在途上限、冷卻、時基 |
| `unit-opts` | 15 | 選項之讀取與拒收,訊息不帶值 |
| `unit-adapter` | 6 | 鉤子之驗證、時差時鐘、契約檢查 |
| `unit-unitStore` | 8 | 單位檔之雜湊、端點、配對、無法讀取 |
| `unit-sync` | 6 | 定時同步(假時鐘) |
| `unit-exports` | 3 | 公開面、不含特定來源 |
| `api-request` | 18 | 請求端(本機假伺服器) |
| `api-units` | 32 | 單位迴圈與提交(三種玩具來源) |

刪除資料須使用者決定:新回應少鍵(`shrunk`)或舊鍵不在新回應(`notInResponse`)時,底層保留舊檔並每輪回報(status 為 `anomaly`);確認來源已合法刪除者,刪除該單位之 `.head.json` 與 `.body.gz` 後再存檔即以新回應為準.

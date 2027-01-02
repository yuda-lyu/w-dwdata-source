import fs from 'fs'
import path from 'path'
import getTrace from 'wsemi/src/getTrace.mjs'
import pmKeyMutex from 'wsemi/src/pmKeyMutex.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import isday from 'wsemi/src/isday.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import chkValues from 'wsemi/src/chkValues.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import fsRealPath from 'wsemi/src/fsRealPath.mjs'
import foldFileName from 'wsemi/src/foldFileName.mjs'
import { takeTimers, isStopped, isAsyncSignal } from './timers.mjs'
import { REQ_KINDS, createRequester, keyOfUrl, snapReq } from './request.mjs'
import { isAdapter, hasBuckets } from './adapter.mjs'
import { RUN_KEYS, toEndpoint, showCode, showId } from './opts.mjs'
import { pathIn, unitFiles, readUnit, makeHead, writeUnit, writeHead } from './unitStore.mjs'


//units, 單位迴圈(列單位 → 判斷已存 → 取得 → 驗證 → 提交 → 記帳; 設計報告§6.3): 迴圈不判斷任何來源, 只經鉤子詢問
//鉤子之回傳一律等待(可為同步之值或Promise, 結果與次序相同; 拒絕同拋錯), 只有gateKeyOf與classifyStatus須同步(見request.mjs)
//失敗政策: 單位失敗記入failed、續抓他單位; 停抓只停同鍵(或分類帶halt:'source'者停同來源), 其後之單位記為notRequested; 提交依鍵(replace: 新鍵集須涵蓋舊鍵集; merge: 以穩定鍵合併、舊鍵保留), 兩型皆不自動刪除舊鍵(原則3); 寫前以checkStored驗新本體, 新舊本體位元組相同不寫


//MARKS, 寫記號之空回應類別; EMPTY_CLASSES, classifyEmpty之合法值
let MARKS = ['closed', 'notListed', 'unconfirmed']
let EMPTY_CLASSES = ['closed', 'notListed', 'unconfirmed', 'transient', 'outOfWindow']


//isReqFail, obtain之回傳是否為env.fetch之失敗結果(原樣傳回者必帶attempts; 不合契約者由呼叫端歸'obtainError'): 存檔與下載共用
let isReqFail = (o) => REQ_KINDS.has(o.kind) && o.kind !== 'ok' && o.kind !== 'empty' && Number.isSafeInteger(o.attempts)


//UNREADABLE, 快照內讀取拋錯之鍵之值: 不是任一鍵之有效值, 故於取用該鍵時由其檢測以該鍵之固定訊息拒絕(原錯誤不外露); 不經逐鍵檢測者(執行參數、ctx.codes)另行比對
let UNREADABLE = Symbol('unreadable')


//snapOf, 取物件所列各鍵之快照(各讀一次; 其後改動原物件不影響); 讀取拋錯之鍵記為UNREADABLE; 非一般物件(含判型即拋錯者)回傳null
let snapOf = (o, keys) => {
    try {
        if (!isPlainObj(o)) {
            return null
        }
    }
    catch (err) {
        return null
    }
    let r = {}
    for (let k of keys) {
        try {
            r[k] = o[k]
        }
        catch (err) {
            r[k] = UNREADABLE
        }
    }
    return r
}


//chkRoot, 資料根目錄(settings.root、ctx.root)之純空白、純空白段與NUL之檢測(同wsemi之chkPath): 回傳固定訊息(合格為''); 非字串與空字串由呼叫端以其絕對路徑之檢測拒絕. winName為true者(寫入用)另拒孤立之代理碼元(各平台), 以及Windows保留名、以點或空白結尾、含控制字元或<>:"|?*之段(只於Windows判定)
let chkRoot = (v, name, winName) => (typeof v === 'string' && v !== '' ? chkPath(v, name, { nonBlank: true, winName, wellFormed: winName }) : '')


//RE_ROOT_NAME, 資料根目錄之顯示用名稱(rootName): 參數名之樣式(如'opt.fdData'、'fdData'、'folders[0]'), 至多64字元; 空白與其他字元不收, 使訊息不夾帶他種文字
let RE_ROOT_NAME = /^[A-Za-z_$][A-Za-z0-9_$.[\]]{0,63}$/


//rootNameOf, 資料根目錄之檢測訊息所用之名稱: 呼叫端給了合格之rootName者用之(使用端由此得知是自己所給之哪一個參數), 未給或無效(含讀取拋錯)者為本層之名稱def
let rootNameOf = (v, def) => (typeof v === 'string' && RE_ROOT_NAME.test(v) ? v : def)


//exactOf, 網址是否照所給使用而不補結尾斜線(o為settings或ctx之快照, name為其名; endpointExact未給、null為false); 給了而非布林者拋指明該鍵之固定訊息
let exactOf = (o, name) => getOptReader('w-dwdata-source', o, { name, nested: true }).strict('endpointExact', false, isbol, 'a boolean')


//MSG_SIGNAL, signal.stopped()回傳Promise(或他種thenable): 須同步回傳(每次送出前立即判定), 於連網與建夾之前拒絕
let MSG_SIGNAL = 'invalid signal.stopped: must be a function that returns a boolean, not a promise'


//mutex, 同一行程內同一報表資料夾之存檔互斥
let mutex = pmKeyMutex()


//lockKeyOf, 互斥之鍵: 資料夾之實際位置(連結依其目標; 尚不存在者接於最近之既存上層), 取不到者為正規化之絕對路徑(此處刻意依字面消去'..': 同一資料夾之不同寫法須得同一鍵, 誤併只是多等); Windows不分大小寫(以foldFileName轉換), 其他平台區分. 只供比對是否同一資料夾, 讀寫仍用原路徑
let lockKeyOf = (p) => {
    let r = fsRealPath(p)
    let k = r === null ? path.resolve(p) : r
    return process.platform === 'win32' ? foldFileName(k) : k
}


//AT_UNKNOWN, 取得時刻不明之表頭之fetchedAt: 補回表頭之當輪有舊鍵不在新回應者用之(原表頭遺失或不可信, 無從得知原取得時刻; 記為本輪則來源之isOpen以之為單位結束後取得而定稿, 其後不再重取). 取ISO字串之最早時刻, 使以日期或時刻比較之isOpen皆判為結束前取得; 迴圈另將帶此值者一律視為開放中(isOpen不看取得時刻之來源亦然)
let AT_UNKNOWN = new Date(0).toISOString()


//normKeys, keysOf之回傳驗為不重複之字串陣列(不合回傳null)
let normKeys = async (adapter, parsed) => {
    let ks = null
    try {
        ks = await adapter.keysOf(parsed)
        if (!Array.isArray(ks)) {
            return null
        }
        ks = Array.from(ks)
    }
    catch (err) {
        return null
    }
    for (let k of ks) {
        if (typeof k !== 'string') {
            return null
        }
    }
    if (new Set(ks).size !== ks.length) {
        return null
    }
    return ks
}


//diff, a有而b無之元素
let diff = (a, b) => {
    let sb = new Set(b)
    return a.filter((v) => !sb.has(v))
}


//safeCheck, 呼叫checkStored(拋錯或回傳不合皆為 { ok: false })
let safeCheck = async (adapter, body, head, unit, codes) => {
    try {
        let ck = await adapter.checkStored(body, head, unit, codes)
        if (isPlainObj(ck) && ck.ok === true) {
            return { ok: true, parsed: ck.parsed }
        }
    }
    catch (err) {
        //不合
    }
    return { ok: false, parsed: null }
}


//isOpenSafe, 呼叫isOpen(unit, env, stored); 拋錯者視為開放中(重取, 不靜默略過)
let isOpenSafe = async (adapter, u, env, stored) => {
    try {
        return await adapter.isOpen(u, env, stored) === true
    }
    catch (err) {
        return true
    }
}


/**
 * 建立一次執行之累計(內部使用)：attempts、kind(最後一個失敗之請求之分類)、停抓之鍵與來源、各鍵之連續連線失敗數、各來源之請求端。
 *
 * @function newRun
 * @param {Object} rs - readRun之回傳
 * @param {Object} timers - takeTimers之回傳
 * @param {Object|null} signal - { stopped(), onStop(cb), onTrace }
 * @returns {Object} 回傳累計物件
 */
let newRun = (rs, timers, signal) => {
    let onTrace = rs.onTrace
    if (signal && Object.prototype.hasOwnProperty.call(signal, 'onTrace')) {
        onTrace = typeof signal.onTrace === 'function' ? signal.onTrace : null //stop後即不再轉呼叫者
    }
    return {
        rs,
        timers,
        signal,
        onTrace,
        trace: getTrace({ onTrace }),
        attempts: 0,
        kind: '',
        httpStatus: null,
        haltedKeys: new Set(),
        haltedSources: new Set(),
        netFails: new Map(),
        unsentKeys: new Set(), //已印過「冷卻中而未送出」之鍵(同一次執行每鍵至多一列)
        requesters: new Map(),
        seq: 0, //env.fetch之呼叫序號(failed之request)
        shared: new Map(), //來源代號 → 該來源之各報表共用之Map(只在本次呼叫內)
    }
}


//sharedOf, 同一次呼叫內同一來源之各報表共用之Map(env.shared; 不跨呼叫留存)
let sharedOf = (run, source) => {
    let m = run.shared.get(source)
    if (m === undefined) {
        m = new Map()
        run.shared.set(source, m)
    }
    return m
}


//requestOf, 來源回傳之物件所帶之request(本次呼叫內已發之env.fetch序號者保留, 其他為null)
let requestOf = (run, o) => (Number.isSafeInteger(o.request) && o.request > 0 && o.request <= run.seq ? o.request : null)


//requesterOf, 該鉤子之請求端(一次執行內共用; 節制狀態在節制器, 跨執行共用)
let requesterOf = (run, adapter) => {
    let rq = run.requesters.get(adapter)
    if (rq === undefined) {
        let rs = run.rs
        let log = null
        if (rs.useShowLog) {
            log = (msg) => {
                console.log(`get ${adapter.source} report[${adapter.report}] ${msg}`)
            }
        }
        rq = createRequester({
            source: adapter.source,
            timers: run.timers,
            userAgent: rs.userAgent,
            timeRequest: rs.timeRequest,
            redirect: adapter.redirect,
            gateKeyOf: adapter.gateKeyOf,
            classifyStatus: adapter.classifyStatus,
            retry: { retryTimes: rs.retryTimes, timeRetry: rs.timeRetry, timeRetryMax: rs.timeRetryMax },
            timeRequestGap: rs.timeRequestGap,
            onTrace: run.onTrace,
            log,
        })
        run.requesters.set(adapter, rq)
    }
    return rq
}


/**
 * 經底層送出一個請求並記入累計(內部使用；env.fetch)：已停抓之鍵或來源不送，回傳kind為'notRequested'；停抓(halted)與同鍵連續netFailTimes次連線層失敗(network、timeout)使該鍵(或來源)於本次執行停抓；失敗時以console.log印出固定格式(來源、報表、單位鍵、請求之標籤與代碼；不含網址、路徑與資料名稱)；先前之執行所設之冷卻中而未送出者(kind為'notRequested'、attempts為0)亦印，使用者由此得知未抓之原因，同一次執行、同一節制鍵至多印一列；本次執行已停抓之鍵或來源其後之請求不印。回傳之物件另帶request(本次呼叫內env.fetch之呼叫序號，自1起；停抓而未送出者〔notRequested，attempts為0〕亦占一號；同一請求之結果供多個單位時，各單位之failed帶同一序號)與fetchedAt(呼叫時之毫秒，不晚於實際送出；來源快取其結果供他單位時，以obtain之回傳帶回)。
 *
 * @async
 * @function runFetch
 * @param {Object} run - newRun之回傳
 * @param {Object} adapter - 鉤子
 * @param {String|null} unitKey - 單位鍵(供紀錄；listUnits時為null，紀錄為'list')
 * @param {Object} req - 請求
 * @param {Function} classify - 本體之分類
 * @param {*} [opt] - { label }(選用；紀錄用之請求標籤，如輔助請求之月份；經showId遮罩)
 * @returns {Promise} resolve回傳請求端fetch之回傳(另帶request)
 */
let runFetch = async (run, adapter, unitKey, req, classify, opt) => {
    let rs = run.rs
    let request = ++run.seq
    let fetchedAt = run.timers.now() //呼叫時刻(不晚於實際送出; 供來源快取後以obtain之fetchedAt回報)
    let label = null
    try {
        label = isPlainObj(opt) && typeof opt.label === 'string' && opt.label !== '' ? showId(opt.label) : null
    }
    catch (err) {
        label = null
    }
    let q = snapReq(req) //節制鍵與送出用同一份值
    let key = q === null ? null : keyOfUrl(adapter.gateKeyOf, q.url)
    if (run.haltedSources.has(adapter.source) || (key !== null && run.haltedKeys.has(key))) {
        return { kind: 'notRequested', httpStatus: null, code: null, attempts: 0, halted: true, haltScope: run.haltedSources.has(adapter.source) ? 'source' : 'key', key, result: null, body: null, request, fetchedAt }
    }
    let r = await requesterOf(run, adapter).fetch(q, classify, run.signal)
    r = { ...r, request, fetchedAt }
    run.attempts += r.attempts
    if (r.attempts > 0) {
        run.httpStatus = r.httpStatus
    }
    let uk = unitKey === null ? 'list' : showId(unitKey)
    if (r.kind !== 'ok' && r.kind !== 'empty' && r.kind !== 'stopped') {
        run.kind = r.kind
        let unsent = r.kind === 'notRequested' && r.attempts === 0 //先前之停抓或Retry-After之冷卻中而未送出
        if (!unsent || !run.unsentKeys.has(r.key)) {
            console.log(`can not get ${adapter.source} report[${adapter.report}] unit[${uk}]${label === null ? '' : ` req[${label}]`}`, `kind[${r.kind}] status[${r.httpStatus}] code[${showCode(r.code)}] attempts[${r.attempts}] request[${request}]`)
        }
        if (unsent) {
            run.unsentKeys.add(r.key)
        }
    }
    let halt = r.halted ? r.haltScope : null
    if (r.kind === 'network' || r.kind === 'timeout') {
        let n = (run.netFails.get(r.key) || 0) + 1
        run.netFails.set(r.key, n)
        if (rs.netFailTimes > 0 && n >= rs.netFailTimes) {
            halt = halt || 'key'
        }
    }
    else if (r.attempts > 0) {
        run.netFails.set(r.key, 0)
    }
    if (halt === 'source' && !run.haltedSources.has(adapter.source)) {
        run.haltedSources.add(adapter.source)
        if (run.trace) {
            run.trace('halt', { source: adapter.source, report: adapter.report, unit: uk, req: label, kind: r.kind, scope: 'source', request })
        }
    }
    else if (halt === 'key' && r.key !== null && !run.haltedKeys.has(r.key)) {
        run.haltedKeys.add(r.key)
        if (run.trace) {
            run.trace('halt', { source: adapter.source, report: adapter.report, unit: uk, req: label, kind: r.kind, scope: 'key', request })
        }
    }
    return r
}


/**
 * 建立鉤子之環境(內部使用)：from、to(請求範圍；日期或null)、now、today(來源時區之今日)、timeGrace、endpoint、fdSource(來源資料夾；不存檔時為null)、cache(本報表一輪內之Map；listUnits與各單位之obtain共用)、shared(同一次呼叫內同一來源之各報表共用之Map；如交易日曆等輔助資料，不跨呼叫留存)、needed(本輪須取之單位鍵；listUnits與第一段時為[])、clock、stopped()、fetch(req, classify, opt)(opt.label為紀錄用之請求標籤)、stored(key)、storedKeys(state)、readStored(key)(本輪第一段讀到之已存狀態，見runSave)。
 *
 * @async
 * @function makeEnv
 * @param {Object} run - newRun之回傳
 * @param {Object} adapter - 鉤子
 * @param {Object} base - { from, to, endpoint, fdSource, cache, needed, forceDays, stored(Map), readStored(fn) }
 * @param {String|null} unitKey - 單位鍵
 * @returns {Promise} resolve回傳凍結之環境(clock.dayOf可為async)
 */
let makeEnv = async (run, adapter, base, unitKey) => {
    let now = run.timers.now()
    let today = await adapter.clock.dayOf(now)
    return Object.freeze({
        from: base.from,
        to: base.to,
        now,
        today,
        timeGrace: run.rs.timeGrace,
        endpoint: base.endpoint,
        fdSource: base.fdSource,
        forceDays: base.forceDays,
        cache: base.cache,
        shared: sharedOf(run, adapter.source),
        needed: base.needed,
        clock: adapter.clock,
        stopped: () => isStopped(run.signal),
        fetch: (req, classify, opt) => runFetch(run, adapter, unitKey, req, classify, opt),
        stored: (key) => {
            let v = base.stored.get(key)
            return v === undefined ? null : v
        },
        storedKeys: (state = 'data') => Object.freeze([...base.stored.entries()].filter(([, v]) => v.state === state).map(([k]) => k).sort()),
        readStored: (key) => base.readStored(key),
    })
}


//STORED_ABSENT, 無檔之已存狀態
let STORED_ABSENT = Object.freeze({ state: 'absent', fetchedAt: null })


//storedOf, 第一段讀到之已存狀態(凍結): state為表頭之state('data'、'unconfirmed'、'notListed'、'closed'; 檔合格者)或'absent'、'bad'、'error'; fetchedAt為合格者之表頭之取得時刻
let storedOf = (ex) => {
    if (ex.state === 'ok') {
        return Object.freeze({ state: ex.head.state, fetchedAt: ex.head.fetchedAt })
    }
    if (ex.state === 'absent') {
        return STORED_ABSENT
    }
    return Object.freeze({ state: ex.state === 'error' ? 'error' : 'bad', fetchedAt: null })
}


//listOf, 呼叫listUnits並驗其回傳: 單位鍵經isUnitKey且可為檔名之一段, 依鍵排序去重; 不合之單位記入failed(kind為'invalidUnit')
let listOf = async (run, adapter, base) => {
    let lu = await adapter.listUnits(await makeEnv(run, adapter, base, null))
    if (!isPlainObj(lu) || !Array.isArray(lu.units)) {
        throw new Error('invalid listUnits result')
    }
    let failed = []
    let keys = new Set()
    for (let u of Array.from(lu.units)) {
        let k = isPlainObj(u) ? u.key : undefined
        let ok = false
        try {
            ok = typeof k === 'string' && await adapter.isUnitKey(k) === true && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(k)
        }
        catch (err) {
            ok = false
        }
        if (!ok) {
            failed.push({ source: adapter.source, report: adapter.report, unit: showId(k), kind: 'invalidUnit', httpStatus: null, attempts: 0, request: null })
            continue
        }
        keys.add(k)
    }
    for (let f of Array.isArray(lu.failed) ? Array.from(lu.failed) : []) {
        let o = isPlainObj(f) ? f : {}
        failed.push({
            source: adapter.source,
            report: adapter.report,
            unit: typeof o.unit === 'string' ? showId(o.unit) : null,
            kind: typeof o.kind === 'string' ? showId(o.kind) : 'listError',
            httpStatus: Number.isSafeInteger(o.httpStatus) ? o.httpStatus : null,
            attempts: Number.isSafeInteger(o.attempts) ? o.attempts : 0,
            request: requestOf(run, o), //來源原樣傳回env.fetch之結果之request者保留
        })
    }
    let pending = Number.isSafeInteger(lu.pending) && lu.pending > 0 ? lu.pending : 0
    let units = [...keys].sort().map((k) => Object.freeze({ key: k }))
    return { units, failed, pending }
}


//bucketOfSafe, 分桶(null或可為資料夾名之一段); 不合回傳undefined
let bucketOfSafe = async (adapter, key) => {
    try {
        let b = await adapter.bucketOf(key)
        if (b === null) {
            return null
        }
        if (typeof b === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(b)) {
            return b
        }
    }
    catch (err) {
        //不合
    }
    return undefined
}


/**
 * 逐單位補抓並存檔(內部使用；供runSave)：同一報表資料夾以互斥序列化；等候期間已停止者不列單位。
 *
 * @async
 * @function saveAdapter
 * @param {Object} run - newRun之回傳
 * @param {Object} g - { adapter, datasets }
 * @param {Object} s - runSave之設定
 * @param {Object} res - 累計之結果
 * @returns {Promise} resolve後res已累加
 */
let saveAdapter = (run, g, s, res) => {
    let key = lockKeyOf(pathIn(s.root, g.adapter.source, ...g.adapter.dir))
    return mutex(key, async () => {
        if (isStopped(run.signal)) {
            return
        }
        await saveAdapterCore(run, g, s, res)
    })
}


let saveAdapterCore = async (run, g, s, res) => {
    let adapter = g.adapter
    let trace = run.trace
    let fdSource = pathIn(s.root, adapter.source)
    let endpoint = s.endpoints[adapter.source]
    let fail = (unit, kind, extra = {}) => {
        res.failed.push({ source: adapter.source, report: adapter.report, unit: unit === null ? null : showId(unit), kind, httpStatus: extra.httpStatus === undefined ? null : extra.httpStatus, attempts: extra.attempts === undefined ? 0 : extra.attempts, request: extra.request === undefined ? null : extra.request })
        if (trace) {
            trace('unit', { source: adapter.source, report: adapter.report, unit: unit === null ? null : showId(unit), state: 'failed', kind })
        }
    }
    let emit = (u, state, kind = null) => {
        if (trace) {
            trace('unit', { source: adapter.source, report: adapter.report, unit: showId(u.key), state, kind })
        }
    }
    let show = (u, msg) => {
        if (run.rs.useShowLog) {
            console.log(`get ${adapter.source} report[${adapter.report}] unit[${showId(u.key)}] ${msg}`)
        }
    }
    let noteMissing = async (u, parsed) => {
        for (let ds of g.datasets) {
            let m = false
            try {
                m = await adapter.isMissing(parsed, ds) === true
            }
            catch (err) {
                m = false
            }
            if (m) {
                res.missing.push({ dataset: ds, unit: u.key })
            }
        }
    }
    let base = { from: s.from, to: s.to, endpoint, fdSource, cache: new Map(), needed: Object.freeze([]), forceDays: Object.freeze([...s.refetchDays]), stored: new Map(), readStored: null }
    base.readStored = async (key) => {
        //env.readStored: 現在磁碟上該單位之完整parsed(codes為null; 合格且state為'data'者), 其他為null; 只收本輪列出之單位
        if (typeof key !== 'string' || !base.stored.has(key)) {
            return null
        }
        let bucket = await bucketOfSafe(adapter, key)
        if (bucket === undefined) {
            return null
        }
        let u = Object.freeze({ key })
        let ex = await readUnit(unitFiles(fdSource, adapter.dir, bucket, key), { source: adapter.source, report: adapter.report, unit: key, fmt: adapter.fmt, endpoint })
        if (ex.state !== 'ok' || ex.head.state !== 'data') {
            return null
        }
        let ck = await safeCheck(adapter, ex.body, ex.head, u, null)
        return ck.ok ? ck.parsed : null
    }
    let lu = null
    try {
        lu = await listOf(run, adapter, base)
    }
    catch (err) {
        fail(null, 'listError')
        return
    }
    res.failed.push(...lu.failed)
    res.nPending += lu.pending
    let force = new Set()
    for (let d of s.refetchDays) {
        try {
            let k = await adapter.unitKeyOfDay(d)
            if (typeof k === 'string') {
                force.add(k)
            }
        }
        catch (err) {
            //略過
        }
    }
    if (s.refetchRecent > 0) {
        for (let u of lu.units.slice(-s.refetchRecent)) {
            force.add(u.key)
        }
    }

    //第一段之一: 讀既有之檔(整報表讀完才判開放, 使isOpen與env.stored所見為全部單位之已存狀態; R9)
    let scanned = []
    for (let u of lu.units) {
        if (isStopped(run.signal)) {
            break
        }
        let bucket = await bucketOfSafe(adapter, u.key)
        if (bucket === undefined) {
            fail(u.key, 'invalidUnit')
            continue
        }
        let files = unitFiles(fdSource, adapter.dir, bucket, u.key)
        if (chkPath(files.fpBody, 'unit', { winName: true }) !== '') {
            fail(u.key, 'invalidUnit') //分桶為Windows保留名或以點結尾: 寫檔函數必拒, 於取得之前即記(只於Windows判定)
            continue
        }
        let want = { source: adapter.source, report: adapter.report, unit: u.key, fmt: adapter.fmt, endpoint }
        let ex = await readUnit(files, want)
        let exParsed = null
        if (ex.state === 'ok') {
            let ck = await safeCheck(adapter, ex.body, ex.head, u, new Set())
            if (ck.ok) {
                exParsed = ck.parsed
            }
            else {
                ex = { state: 'bad', why: 'content', head: ex.head, body: null }
            }
        }
        if (ex.state === 'error') {
            base.stored.set(u.key, storedOf(ex)) //R9: 無法讀取者之已存狀態為'error'
            console.log(`can not read ${adapter.source} report[${adapter.report}] unit[${showId(u.key)}]`, `code[${showCode(ex.code)}]`)
            fail(u.key, 'readError') //無法讀取(被占用、無權限)不是壞檔: 不重抓、不覆寫
            continue
        }
        let marker = false
        if (ex.state === 'bad' && ex.why === 'endpoint' && ex.body !== null && ex.head.state !== 'data') {
            //合格之記號而只有端點不同(雜湊與大小皆合): 可由新記號取代(無資料可失), 不作為資料之基準
            let mh = { ...ex.head, source: adapter.source, report: adapter.report, unit: u.key, fmt: adapter.fmt }
            marker = (await safeCheck(adapter, ex.body, mh, u, new Set())).ok
        }
        let guard = false
        let gh = null
        if (ex.state === 'bad' && ex.body !== null && !marker) {
            //表頭不符(雜湊、大小、端點)或只有本體而本體仍可解析者, 作為依鍵提交之基準(重抓, 但不致因壞檔而丟失舊鍵)
            gh = { ...(ex.head || {}), source: adapter.source, report: adapter.report, unit: u.key, fmt: adapter.fmt, state: 'data' }
            let ck = await safeCheck(adapter, ex.body, gh, u, new Set())
            if (ck.ok) {
                exParsed = ck.parsed
                guard = true
            }
        }
        base.stored.set(u.key, storedOf(ex))
        scanned.push({ u, files, ex, exParsed, guard, gh, marker })
    }

    //第一段之二: 決定略過或須取
    let needs = []
    for (let sn of scanned) {
        if (isStopped(run.signal)) {
            break
        }
        let { u, files, ex, exParsed, guard, gh, marker } = sn
        let st0 = base.stored.get(u.key)
        let open = st0.fetchedAt === AT_UNKNOWN || await isOpenSafe(adapter, u, await makeEnv(run, adapter, base, u.key), st0)
        let forced = force.has(u.key) || open
        if (ex.state === 'ok' && !forced) {
            let st = ex.head.state
            let recheck = false
            if (st === 'data' && s.recheckMissing) {
                for (let ds of g.datasets) {
                    try {
                        recheck = recheck || await adapter.isMissing(exParsed, ds) === true
                    }
                    catch (err) {
                        recheck = true
                    }
                }
            }
            if (st === 'data' && !recheck) {
                res.nSkipped++
                await noteMissing(u, exParsed)
                emit(u, 'skipped')
                continue
            }
            if (st === 'notListed' || st === 'closed') {
                res.nSkipped++
                emit(u, 'skipped')
                continue
            }
            if (st === 'unconfirmed' && !s.recheckMissing) {
                res.nSkipped++
                for (let ds of g.datasets) {
                    res.missing.push({ dataset: ds, unit: u.key })
                }
                emit(u, 'skipped')
                continue
            }
        }
        //須取之單位: 既有資料以codes為null重驗一次取完整之parsed(keysOf、mergeBodies用之; 第一段為效能只以空Set驗)
        let full = null
        if ((ex.state === 'ok' && ex.head.state === 'data') || guard) {
            let ck = await safeCheck(adapter, ex.body, guard ? gh : ex.head, u, null)
            full = ck.ok ? ck.parsed : null
        }
        if (ex.state === 'ok' && ex.head.state === 'data' && full === null) {
            //空Set驗過而完整解析(codes為null)不過: 不合格之已存檔, 不作為基準亦不得被記號覆寫(R8)
            ex = { ...ex, state: 'bad', why: 'content' }
            base.stored.set(u.key, storedOf(ex))
        }
        //protect: 已存之檔不合格(本體可否解析不論; 只有端點不同之合格記號除外)者, 本輪若無資料可寫即保留原檔、記unrepaired(R8); 可解析者(guard)只作為來源回有資料時依鍵提交之基準, 不當成合格之已存資料而記縮減
        let protect = ex.state === 'bad' && !marker
        needs.push({ u, files, ex, exParsed: full, guard: guard && full !== null, hasOld: full !== null, open, protect })
    }
    base.needed = Object.freeze(needs.map((n) => n.u.key))

    //第二段: 逐單位取得、驗證與提交
    for (let nd of needs) {
        if (isStopped(run.signal)) {
            break
        }
        let { u, files, ex, exParsed, guard, hasOld, open, protect } = nd
        let hasData = hasOld
        let refresh = async (body, state) => {
            //開放中而重取、本體位元組相同: 以新之取得時刻再問isOpen, 轉為false者只更新表頭(記下已於單位結束後取得; 否則每輪重取不止)
            if (!open) {
                return 'unchanged'
            }
            let st = Object.freeze({ state, fetchedAt: new Date(tAt).toISOString() })
            let b2 = { ...base, stored: new Map(base.stored).set(u.key, st) } //重判時env.stored(該單位)與第三參數一致
            if (await isOpenSafe(adapter, u, await makeEnv(run, adapter, b2, u.key), st)) {
                return 'unchanged'
            }
            let w = writeHead(files, headOf(body, state))
            if (w.error) {
                console.log(`can not save ${adapter.source} report[${adapter.report}] unit[${showId(u.key)}]`, `code[${showCode(w.error)}]`)
                fail(u.key, 'saveError')
                return 'failed'
            }
            return 'refreshed'
        }
        let unrepaired = () => {
            //已存之檔不合格(壞檔、只有本體、端點不同)而本輪來源回無資料: 不寫記號、不動原檔, 記為可辨識之失敗
            console.log(`can not repair ${adapter.source} report[${adapter.report}] unit[${showId(u.key)}]`, `why[${showCode(ex.why)}]`)
            fail(u.key, 'unrepaired')
        }
        let headOf = (body, state, fetchedAt = new Date(tAt).toISOString()) => makeHead(body, { source: adapter.source, report: adapter.report, unit: u.key, state, fmt: adapter.fmt, endpoint, fetchedAt })
        let write = (body, head) => {
            let w = writeUnit(files, body, head)
            if (w.error) {
                console.log(`can not save ${adapter.source} report[${adapter.report}] unit[${showId(u.key)}]`, `code[${showCode(w.error)}]`)
                fail(u.key, 'saveError')
                return false
            }
            return true
        }
        let saved = async (parsed) => {
            res.nSaved++
            res.first = res.first === null || u.key < res.first ? u.key : res.first
            res.last = res.last === null || u.key > res.last ? u.key : res.last
            await noteMissing(u, parsed)
            emit(u, 'saved')
            show(u, 'saved')
        }
        let rec = (arr, n) => {
            arr.push({ source: adapter.source, report: adapter.report, unit: u.key, n })
        }
        let tAt = run.timers.now()
        let o = null
        try {
            o = await adapter.obtain(u, await makeEnv(run, adapter, base, u.key))
        }
        catch (err) {
            fail(u.key, 'obtainError')
            continue
        }
        if (!isPlainObj(o)) {
            fail(u.key, 'obtainError')
            continue
        }
        if (Number.isSafeInteger(o.fetchedAt) && o.fetchedAt >= 0 && o.fetchedAt < tAt) {
            tAt = o.fetchedAt //R4: 快取之回應(一請求供多單位)以其請求之時刻為取得時刻, 跨單位結束而後處理之單位不致誤記為結束後取得
        }

        if (o.kind === 'ok') {
            if (!Buffer.isBuffer(o.body)) {
                fail(u.key, 'invalidBody')
                continue
            }
            let head = headOf(o.body, 'data')
            let ck = await safeCheck(adapter, o.body, head, u, null)
            if (!ck.ok) {
                fail(u.key, 'invalidBody') //寫前驗新本體(X12): 不合不寫
                continue
            }
            let newKeys = await normKeys(adapter, ck.parsed)
            if (newKeys === null) {
                fail(u.key, 'invalidKeys')
                continue
            }
            if (!hasData) {
                if (!write(o.body, head)) {
                    continue
                }
                if (newKeys.length > 0) {
                    rec(res.added, newKeys.length)
                }
                await saved(ck.parsed)
                continue
            }
            let oldKeys = await normKeys(adapter, exParsed)
            if (oldKeys === null) {
                fail(u.key, 'invalidKeys')
                continue
            }
            if (adapter.commit === 'replace') {
                let lost = diff(oldKeys, newKeys)
                if (lost.length > 0) {
                    res.shrunk.push({ source: adapter.source, report: adapter.report, unit: u.key, nOld: oldKeys.length, nNew: newKeys.length, nLost: lost.length })
                    await noteMissing(u, exParsed)
                    emit(u, 'shrunk')
                    continue
                }
                if (!guard && o.body.equals(ex.body)) {
                    let rf = await refresh(o.body, 'data')
                    if (rf === 'failed') {
                        continue
                    }
                    res.nUnchanged++
                    await noteMissing(u, ck.parsed)
                    emit(u, rf)
                    continue
                }
                if (!write(o.body, head)) {
                    continue
                }
                let added = diff(newKeys, oldKeys)
                if (added.length > 0) {
                    rec(res.added, added.length)
                }
                else {
                    rec(res.changed, null)
                }
                await saved(ck.parsed)
                continue
            }
            //merge
            let m = null
            try {
                m = await adapter.mergeBodies(exParsed, ck.parsed)
            }
            catch (err) {
                m = null
            }
            if (!isPlainObj(m) || !Buffer.isBuffer(m.body) || !Array.isArray(m.changed)) {
                fail(u.key, 'mergeError')
                continue
            }
            let mHead = headOf(m.body, 'data')
            let ck2 = await safeCheck(adapter, m.body, mHead, u, null)
            let mKeys = ck2.ok ? await normKeys(adapter, ck2.parsed) : null
            let union = new Set([...oldKeys, ...newKeys])
            let newSet = new Set(newKeys)
            let both = new Set(oldKeys.filter((k) => newSet.has(k)))
            let changed = Array.from(m.changed)
            if (mKeys === null || mKeys.length !== union.size || !mKeys.every((k) => union.has(k)) || !changed.every((k) => both.has(k)) || new Set(changed).size !== changed.length) {
                fail(u.key, 'mergeError') //合併後之鍵須恰為新舊之聯集(不刪舊鍵), changed須為兩者皆有之鍵
                continue
            }
            let notIn = diff(oldKeys, newKeys)
            if (notIn.length > 0) {
                rec(res.notInResponse, notIn.length)
            }
            //舊鍵不在新回應(notInResponse)者取得時刻不前進: 開放中之單位仍開放, 每輪重取並回報, 至使用者處置
            let keepAt = notIn.length > 0 && open && ex.state === 'ok' && typeof ex.head.fetchedAt === 'string'
            if (!guard && m.body.equals(ex.body)) {
                let rf = notIn.length > 0 ? 'unchanged' : await refresh(m.body, 'data')
                if (rf === 'failed') {
                    continue
                }
                res.nUnchanged++
                await noteMissing(u, ck2.parsed)
                emit(u, notIn.length > 0 ? 'notInResponse' : rf)
                continue
            }
            let head2 = keepAt ? headOf(m.body, 'data', ex.head.fetchedAt) : mHead
            if (notIn.length > 0 && guard) {
                head2 = headOf(m.body, 'data', AT_UNKNOWN) //補回表頭而有舊鍵缺席: 不以本輪為取得時刻(否則已結束之單位就此定稿), 其後各輪仍重取並回報
            }
            if (!write(m.body, head2)) {
                continue
            }
            let added = diff(newKeys, oldKeys)
            if (added.length > 0) {
                rec(res.added, added.length)
            }
            if (changed.length > 0) {
                rec(res.changed, changed.length)
            }
            await saved(ck2.parsed)
            continue
        }

        if (o.kind === 'empty') {
            let cls = null
            try {
                cls = await adapter.classifyEmpty(u, o.result, run.timers.now())
            }
            catch (err) {
                cls = null
            }
            if (!EMPTY_CLASSES.includes(cls)) {
                fail(u.key, 'invalidEmpty')
                continue
            }
            if (cls === 'outOfWindow') {
                //窗外(來源已不提供該單位): 不寫, 記入unavailable; 已存資料者(含本體可解析之不合格檔)亦然——非資料之縮減, 不以shrunk/notInResponse/unrepaired提示「確認後刪檔重建」(窗外之單位刪後無從重取)
                if (protect && !guard) {
                    unrepaired()
                    continue
                }
                res.unavailable.push({ source: adapter.source, report: adapter.report, unit: u.key })
                if (hasData) {
                    await noteMissing(u, exParsed)
                }
                emit(u, 'unavailable')
                continue
            }
            if (protect) {
                unrepaired() //不以記號覆寫不合格之已存檔, 亦不當成合格之已存資料而記縮減(R8)
                continue
            }
            if (hasData) {
                //合格之已存資料之單位而本輪回空(closed、notListed、unconfirmed、transient): 不寫、不動原檔, 回報縮減(replace記shrunk, merge記notInResponse; 事件之kind為空回應之類別), transient亦不只計pending(原則3)
                let oldKeys = await normKeys(adapter, exParsed)
                if (oldKeys === null) {
                    fail(u.key, 'invalidKeys') //已存本體之鍵不合(與依鍵提交之ok段一致): 無從判斷縮減, 不當成0鍵
                    continue
                }
                if (cls === 'transient' && oldKeys.length === 0) {
                    res.nPending++ //已存資料無任何鍵: 無可縮減, 照舊計pending
                    await noteMissing(u, exParsed)
                    emit(u, 'pending')
                    continue
                }
                if (adapter.commit === 'replace') {
                    res.shrunk.push({ source: adapter.source, report: adapter.report, unit: u.key, nOld: oldKeys.length, nNew: 0, nLost: oldKeys.length })
                    emit(u, 'shrunk', cls)
                }
                else {
                    if (oldKeys.length > 0) {
                        rec(res.notInResponse, oldKeys.length)
                    }
                    emit(u, 'notInResponse', cls)
                }
                await noteMissing(u, exParsed)
                continue
            }
            if (cls === 'transient') {
                res.nPending++
                emit(u, 'pending')
                continue
            }
            let mb = Buffer.isBuffer(o.body) ? o.body : Buffer.alloc(0)
            let head = headOf(mb, cls)
            let ck = await safeCheck(adapter, mb, head, u, new Set())
            if (!ck.ok) {
                fail(u.key, 'invalidBody')
                continue
            }
            if (ex.state === 'ok' && ex.head.state === cls && mb.equals(ex.body)) {
                let rf = await refresh(mb, cls)
                if (rf === 'failed') {
                    continue
                }
                res.nUnchanged++
                emit(u, rf)
            }
            else {
                if (!write(mb, head)) {
                    continue
                }
                res.nMarked++
                emit(u, 'marked', cls)
                show(u, `marked[${cls}]`)
            }
            if (cls === 'unconfirmed') {
                for (let ds of g.datasets) {
                    res.missing.push({ dataset: ds, unit: u.key })
                }
            }
            continue
        }

        if (o.kind === 'invalid') {
            console.log(`can not get ${adapter.source} report[${adapter.report}] unit[${showId(u.key)}]`, `kind[invalid] code[${showCode(o.code)}]`)
            run.kind = 'invalid'
            fail(u.key, 'invalid', { request: requestOf(run, o) }) //判定所依之請求(來源帶env.fetch之request; 多個請求共同判定者不帶)
            continue
        }

        if (isReqFail(o)) {
            fail(u.key, o.kind, { httpStatus: Number.isSafeInteger(o.httpStatus) ? o.httpStatus : null, attempts: o.attempts, request: requestOf(run, o) })
            continue
        }

        fail(u.key, 'obtainError')
    }
}


//rowsOfSafe, 呼叫rowsOf(拋錯或非陣列回傳null; 來源之錯誤原文不外露, V20)
let rowsOfSafe = async (adapter, parsed, dataset, range) => {
    try {
        let rs = await adapter.rowsOf(parsed, dataset, range)
        return Array.isArray(rs) ? rs : null
    }
    catch (err) {
        return null
    }
}


//isDayOrNull, 日期字串或null
let isDayOrNull = (v) => v === null || isday(v)


//runSettingsOf, 執行參數(readRun之回傳)之快照; 形狀不合回傳null
let runSettingsOf = (v) => {
    let i31 = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647
    let rs = snapOf(v, RUN_KEYS)
    let ok = rs !== null && !Object.values(rs).includes(UNREADABLE) &&
        i31(rs.retryTimes) && i31(rs.timeRetry) && i31(rs.timeRetryMax) && i31(rs.timeRequestGap) &&
        Number.isSafeInteger(rs.timeRequest) && rs.timeRequest >= 1 && rs.timeRequest <= 300000 &&
        Number.isSafeInteger(rs.netFailTimes) && Number.isSafeInteger(rs.timeGrace) && rs.timeGrace >= 0 && typeof rs.useShowLog === 'boolean' //timeGrace與readRun一致為非負(R5)
    return ok ? rs : null
}


/**
 * 依設定補抓並存檔一次：各報表(鉤子)依序經單位迴圈——列單位(listUnits) → 讀既有之檔(readUnit加checkStored；不存在、寫到一半、壞檔、表頭雜湊或端點不符者須重取，其中本體仍過checkStored者作為依鍵提交之基準；檔案存在而無法讀取者記入failed(kind為'readError')、不重取不覆寫) → 決定略過或須取(已存且合格者略過；記號'notListed'、'closed'略過，'unconfirmed'略過並記入missing；opt.refetchDays、refetchRecent所指與isOpen者一律重取；recheckMissing重驗'unconfirmed'記號與資料集無列者；'closed'、'notListed'為終態，不重驗) → 取得(obtain；env.needed為本輪須取之單位鍵) → 寫前驗新本體(checkStored) → 依鍵提交(replace：新鍵集須涵蓋舊鍵集，否則保留舊檔並記入shrunk；merge：以mergeBodies合併，合併後之鍵須恰為新舊之聯集，舊鍵不在新回應者保留並記入notInResponse) → 新舊本體位元組相同不寫(開放中而重取者以新之取得時刻再問isOpen，轉為false者只更新表頭)。已存之檔不合格(寫到一半、缺表頭、雜湊或大小不符、端點不同、完整解析不過；只有端點不同之合格記號除外)而本輪回空為'closed'、'notListed'、'unconfirmed'、'transient'者，不論其本體可否解析：不寫記號、不動原檔，記入failed(kind為'unrepaired')；其中本體仍可解析者只在來源回有資料時作為依鍵提交之基準。合格之已存資料之單位而本輪回空為上列四類者，皆不寫、不動原檔，replace記入shrunk(nNew為0)、merge記入notInResponse(舊鍵數)，status為'anomaly'('transient'亦不只計nPending；unit事件之kind為空回應之類別；已存資料之鍵數為0而'transient'者無可縮減，照舊計nPending；已存本體之keysOf不合者記入failed(kind為'invalidKeys'))。'outOfWindow'(窗外，來源已不提供)不論已存與否皆記入unavailable(非資料之縮減)，只有已存之檔不合格且本體不可解析者記為unrepaired。已存資料而資料集無列(isMissing為true)之單位，本輪回空而歸為上述各類者亦記入missing(記為failed者除外)。單位失敗記入failed、續抓他單位；停抓只停同鍵或同來源。signal停止者於下一個單位前停止(進行中之請求於送出前與重試等待中停止)。給了signal且其帶onTrace(含null)者，觀察回調以signal.onTrace為準而不用settings.run.onTrace：createSync之各輪即是，故createSync之s.onTrace須一併給。
 * 本輪之已存狀態(第一段讀到者，先於任何obtain)經env提供予鉤子：env.stored(key)回傳凍結之 { state, fetchedAt }(本輪列出之單位；未列出者為null；第一段先讀完整報表才判開放，故isOpen亦可查任一單位)，env.storedKeys(state='data')回傳該狀態之單位鍵(遞增)，env.readStored(key)回傳Promise(讀取時之磁碟上該單位之完整parsed〔codes為null〕，非合格之資料者為null；本輪已補存者即為新內容，可與env.stored之快照不同步)。開放中而重取者之表頭取得時刻：obtain回傳之fetchedAt(快取之回應之請求時刻)早於本單位開始時刻者取之；新回應未涵蓋舊鍵(notInResponse)者取得時刻不前進(仍開放、每輪回報)；由不合格之已存檔補回表頭而有舊鍵不在新回應者，原取得時刻無從得知，記為'1970-01-01T00:00:00.000Z'，帶此值之單位不問isOpen而一律視為開放中(每輪重取並回報，至新回應涵蓋全部舊鍵或使用者處置)。
 * 設定不合即reject固定訊息(不帶值)，指明不合之鍵(讀取拋錯者同，不外露原錯誤)；root為純空白、含純空白段、含孤立之代理碼元(各平台)，或(於Windows)含保留名、以點或空白結尾、含控制字元或<>:"|?*之段者亦拒絕，先於任何建夾與請求；root內之'..'於Windows以外不依字面消去(其前為目錄連結者，寫讀落在連結所指之處，同以原字串直接讀寫)；分桶(bucketOf之回傳)同此規則，待listUnits列出單位後判定，不合之單位記入failed(kind為'invalidUnit')，先於取得該單位與寫檔。groups與settings於呼叫時取快照(各鍵讀一次；檢測之值即使用之值)，其後改動不影響本次；endpoints之網址以toEndpoint正規化後使用(endpointExact為true者照所給之路徑，不補結尾斜線；適用於本次之全部來源)。
 *
 * @async
 * @function runSave
 * @param {Array} groups - [{ adapter(defineAdapter之回傳), datasets(該鉤子之datasets之子集，非空) }]
 * @param {Object} settings - { root(資料名稱之資料夾之絕對路徑，即<fdData>/<name>), rootName(選用，字串；root之檢測訊息所用之參數名，如'opt.fdData'，未給或無效〔須為英文字母、_、$起首之參數名，可含數字、.、[、]，至多64字元〕者為'settings.root'；入口須先以自己之參數名檢測〔如readFdWrite〕，或給此名稱，否則使用端收到之訊息為其沒有之參數), endpoints({ 來源代號: 網址 }；網址同readEndpoint之規則), endpointExact(選用，布林值，預設false；true為網址不補結尾斜線，須與readEndpoint之settings.exact一致), from, to(日期或null), refetchDays, refetchRecent, recheckMissing(readRefetch之回傳), run(readRun之回傳), timers(選用) }
 * @param {Object} [signal=null] - { stopped(), onStop(cb), onTrace }(stopped須同步回傳布林值，回傳Promise者於連網前reject固定訊息；createSync之各輪所給；signal帶onTrace者取代settings.run.onTrace，故經createSync時觀察回調須給createSync)
 * @returns {Promise} resolve回傳結果物件 { status, stopped, kind, httpStatus, attempts, halted, haltedKeys, haltedSources, datasets, fd, nSaved, nMarked, nSkipped, nUnchanged, nPending, first, last, added, changed, failed, missing, shrunk, notInResponse, unavailable }：status為'failed'(有失敗之單位)、'anomaly'(無失敗而有shrunk或notInResponse)、'saved'(有寫檔)或'upToDate'；stopped為本輪是否被停止(其後之單位未處理)；fd(含資料名稱之路徑)與haltedKeys(節制鍵，預設為主機)為結構欄位，使用端勿整份印入紀錄；first與last為本輪寫入資料之單位(計入nSaved者)中最早與最晚之單位鍵，沒有者為null，只寫空回應之記號者不計(其數見nMarked)；added與changed為 [{ source, report, unit, n }](n為鍵數；replace之changed之n為null，表示鍵未減而本體改變)；failed為 [{ source, report, unit, kind, httpStatus, attempts, request }](request為該失敗所屬之env.fetch之序號〔本次呼叫內自1起〕，一請求供多單位而失敗者各筆帶同一序號；非請求之失敗為null)；missing為 [{ dataset, unit }]；shrunk為 [{ source, report, unit, nOld, nNew, nLost }]；notInResponse為 [{ source, report, unit, n }]；unavailable為 [{ source, report, unit }]
 * @example
 *
 * import { runSave } from 'w-dwdata-source/src/WDwdataSource.mjs'
 *
 * //adapter見defineAdapter, rs見readRun
 * let res = await runSave([{ adapter, datasets: ['price'] }], { root: '/abs/data/demo', endpoints: { demo: 'http://127.0.0.1:8080/' }, from: null, to: null, refetchDays: [], refetchRecent: 0, recheckMissing: false, run: rs })
 * console.log(res.status, res.nSaved)
 *
 */
let runSave = async (groups, settings, signal = null) => {
    if (!Array.isArray(groups) || groups.length < 1) {
        throw new Error('invalid groups: must be a non-empty array of { adapter, datasets }')
    }
    let gs = Array.from(groups).map((g, i) => {
        let q = snapOf(g, ['adapter', 'datasets'])
        let datasets = q !== null && isAdapter(q.adapter) ? chkValues(q.datasets, 'S3', 'datasets', { list: q.adapter.datasets, nonEmpty: true }) : null
        if (datasets === null || !datasets.ok) {
            throw new Error(`invalid groups[${i}]: must be { adapter, datasets } with an adapter from defineAdapter and a non-empty subset of its datasets`)
        }
        return { adapter: q.adapter, datasets: datasets.vs }
    })
    let s = snapOf(settings, ['root', 'rootName', 'endpoints', 'endpointExact', 'from', 'to', 'refetchDays', 'refetchRecent', 'recheckMissing', 'run', 'timers'])
    if (s === null) {
        throw new Error('invalid settings: must be a readable object')
    }
    let nmRoot = rootNameOf(s.rootName, 'settings.root')
    let msgRoot = chkRoot(s.root, nmRoot, true)
    if (msgRoot !== '') {
        throw new Error(msgRoot)
    }
    if (typeof s.root !== 'string' || !path.isAbsolute(s.root)) {
        throw new Error(`invalid ${nmRoot}: must be an absolute path`)
    }
    let exact = exactOf(s, 'settings')
    let sources = [...new Set(gs.map((g) => g.adapter.source))]
    let endpoints = snapOf(s.endpoints, sources)
    if (endpoints !== null) {
        for (let k of sources) {
            endpoints[k] = toEndpoint(endpoints[k], { exact }) //使用正規化之值(與readEndpoint一致)
        }
    }
    if (endpoints === null || sources.some((k) => endpoints[k] === null)) {
        throw new Error('invalid settings.endpoints: must be an object of URLs keyed by source')
    }
    for (let k of ['from', 'to']) {
        if (!isDayOrNull(s[k])) {
            throw new Error(`invalid settings.${k}: must be a date string YYYY-MM-DD or null`)
        }
    }
    let refetchDays = chkValues(s.refetchDays, 'T1', 'settings.refetchDays')
    if (!refetchDays.ok) {
        throw new Error('invalid settings.refetchDays: must be the result of readRefetch')
    }
    if (!Number.isSafeInteger(s.refetchRecent) || s.refetchRecent < 0) {
        throw new Error('invalid settings.refetchRecent: must be a non-negative integer')
    }
    if (typeof s.recheckMissing !== 'boolean') {
        throw new Error('invalid settings.recheckMissing: must be a boolean')
    }
    let rs = runSettingsOf(s.run)
    if (rs === null) {
        throw new Error('invalid settings.run: must be the result of readRun')
    }
    let timers = takeTimers(s.timers, 'settings.timers')
    if (isAsyncSignal(signal)) {
        throw new Error(MSG_SIGNAL)
    }
    let run = newRun(rs, timers, signal)
    let ss = { root: s.root, endpoints, from: s.from, to: s.to, refetchDays: refetchDays.vs, refetchRecent: s.refetchRecent, recheckMissing: s.recheckMissing }
    let res = {
        status: 'failed',
        stopped: false,
        kind: '',
        httpStatus: null,
        attempts: 0,
        halted: false,
        haltedKeys: [],
        haltedSources: [],
        datasets: [...new Set(gs.flatMap((g) => g.datasets))],
        fd: s.root,
        nSaved: 0,
        nMarked: 0,
        nSkipped: 0,
        nUnchanged: 0,
        nPending: 0,
        first: null,
        last: null,
        added: [],
        changed: [],
        failed: [],
        missing: [],
        shrunk: [],
        notInResponse: [],
        unavailable: [],
    }
    if (rs.useShowLog) {
        console.log(`get [${gs.map((g) => `${g.adapter.source}/${g.adapter.report}`).join(', ')}] start`)
    }
    for (let g of gs) {
        if (isStopped(signal)) {
            break
        }
        await saveAdapter(run, g, ss, res)
    }
    res.stopped = isStopped(signal)
    res.kind = run.kind
    res.httpStatus = run.httpStatus
    res.attempts = run.attempts
    res.haltedKeys = [...run.haltedKeys]
    res.haltedSources = [...run.haltedSources]
    res.halted = res.haltedKeys.length + res.haltedSources.length > 0
    if (res.failed.length > 0) {
        res.status = 'failed'
    }
    else if (res.shrunk.length > 0 || res.notInResponse.length > 0) {
        res.status = 'anomaly'
    }
    else {
        res.status = res.nSaved + res.nMarked > 0 ? 'saved' : 'upToDate'
    }
    if (rs.useShowLog) {
        console.log(`get [${gs.map((g) => `${g.adapter.source}/${g.adapter.report}`).join(', ')}] finish, saved[${res.nSaved}] marked[${res.nMarked}] skipped[${res.nSkipped}] unchanged[${res.nUnchanged}] pending[${res.nPending}] failed[${res.failed.length}] shrunk[${res.shrunk.length}] notInResponse[${res.notInResponse.length}]`)
    }
    return res
}


/**
 * 下載範圍內各單位之資料(不存檔)：依listUnits列單位(fdSource為null)，逐單位經obtain取得(env.needed為全部單位，可一請求取多單位)，以checkStored驗後取rowsOf(parsed, dataset, { from, to })；空回應之單位不產生列；任一單位失敗(含列舉失敗、停抓)即停止並回傳ok為false(kind為該失敗之分類；obtain回 { kind: 'invalid' } 者為'invalid'；請求之分類而缺attempts者非原樣傳回之結果，為'obtainError'；與runSave一致)。設定不合即reject固定訊息；ctx於呼叫時取快照，其後改動不影響本次。給了signal且其帶onTrace(含null)者，觀察回調以signal.onTrace為準而不用ctx.run.onTrace：createSync之各輪即是，故createSync之s.onTrace須一併給。
 *
 * @async
 * @function runDownload
 * @param {Object} adapter - defineAdapter之回傳
 * @param {Object} ctx - { endpoint(同readEndpoint之規則，正規化後使用), endpointExact(選用，布林值，預設false；true為網址不補結尾斜線), from, to(日期), dataset, run(readRun之回傳), timers(選用) }
 * @param {Object} [signal=null] - { stopped(), onStop(cb), onTrace }(stopped與onTrace同runSave)
 * @returns {Promise} resolve回傳 { ok, rows, kind }(rows依單位鍵遞增；失敗時rows為null、kind為失敗之分類)
 */
let runDownload = async (adapter, _ctx, signal = null) => {
    if (!isAdapter(adapter)) {
        throw new Error('invalid adapter: must be a result of defineAdapter')
    }
    let ctx = snapOf(_ctx, ['endpoint', 'endpointExact', 'from', 'to', 'dataset', 'run', 'timers'])
    let exact = ctx === null ? false : exactOf(ctx, 'ctx')
    let endpoint = ctx === null ? null : toEndpoint(ctx.endpoint, { exact })
    let rs = ctx === null ? null : runSettingsOf(ctx.run)
    if (endpoint === null || rs === null || !isday(ctx.from) || !isday(ctx.to) || !adapter.datasets.includes(ctx.dataset)) {
        throw new Error('invalid ctx: must be { endpoint, from, to, dataset, run }')
    }
    let timers = takeTimers(ctx.timers, 'ctx.timers')
    if (isAsyncSignal(signal)) {
        throw new Error(MSG_SIGNAL)
    }
    let run = newRun(rs, timers, signal)
    let base = { from: ctx.from, to: ctx.to, endpoint, fdSource: null, cache: new Map(), needed: Object.freeze([]), forceDays: Object.freeze([]), stored: new Map(), readStored: async () => null } //下載不讀已存之檔: stored恆null
    let lu = null
    try {
        lu = await listOf(run, adapter, base)
    }
    catch (err) {
        return { ok: false, rows: null, kind: 'listError' }
    }
    if (lu.failed.length > 0) {
        return { ok: false, rows: null, kind: lu.failed[0].kind }
    }
    base.needed = Object.freeze(lu.units.map((u) => u.key))
    let rows = []
    for (let u of lu.units) {
        if (isStopped(signal)) {
            return { ok: false, rows: null, kind: 'stopped' }
        }
        let o = null
        try {
            o = await adapter.obtain(u, await makeEnv(run, adapter, base, u.key))
        }
        catch (err) {
            return { ok: false, rows: null, kind: 'obtainError' }
        }
        if (isPlainObj(o) && o.kind === 'empty') {
            continue
        }
        if (!isPlainObj(o) || o.kind !== 'ok' || !Buffer.isBuffer(o.body)) {
            //分類與runSave一致: invalid(來源之逐列檢核不合)照回; 回ok而本體非Buffer者為invalidBody; 其他不合者為obtainError
            let k = 'obtainError'
            if (isPlainObj(o) && o.kind === 'ok') {
                k = 'invalidBody'
            }
            else if (isPlainObj(o) && (o.kind === 'invalid' || isReqFail(o))) {
                k = o.kind
            }
            return { ok: false, rows: null, kind: k }
        }
        let head = makeHead(o.body, { source: adapter.source, report: adapter.report, unit: u.key, state: 'data', fmt: adapter.fmt, endpoint, fetchedAt: new Date(timers.now()).toISOString() })
        let ck = await safeCheck(adapter, o.body, head, u, null)
        if (!ck.ok) {
            return { ok: false, rows: null, kind: 'invalidBody' }
        }
        let got = await rowsOfSafe(adapter, ck.parsed, ctx.dataset, { from: ctx.from, to: ctx.to })
        if (got === null) {
            return { ok: false, rows: null, kind: 'rowsError' }
        }
        for (let r of got) {
            rows.push(r)
        }
        if (rs.useShowLog) {
            console.log(`get ${adapter.source} ${ctx.dataset} unit[${showId(u.key)}] rows[${got.length}]`)
        }
    }
    return { ok: true, rows, kind: '' }
}


/**
 * 讀取已存之單位(不連網；非同步逐檔讀取)：列出<root>/<source>/<dir...>(及其分桶夾)內之表頭檔與本體檔(只有本體之單位亦列入，讀之即為壞檔而reject，不靜默少列；符號連結與目錄連結〔junction〕依其目標判定〔stat跟隨，與存檔經路徑讀取一致〕：目標不存在者略過；無分桶之報表〔未給bucketOf〕不讀根層之子資料夾；目標無法判定者，分桶夾內與根層之單位檔照列〔交讀取判定，讀不到即reject 'can not read data file'〕，根層之其他項於可能有分桶之報表〔給了bucketOf者〕以讀資料夾失敗reject、於無分桶之報表略過)，鍵經isUnitKey、所在之分桶與bucketOf(key)相符、且在範圍內(由unitKeyOfDay(from)至unitKeyOfDay(to))者依鍵遞增讀取並驗(readUnit與checkStored；不核端點)；其他檔與資料夾略過。只檢核範圍內之單位：給了from或to者，範圍外之單位不讀不驗，其檔不合亦不回報(讀取時間不隨歷史增長)；要檢核全部已存之檔者from與to皆給null。不合者重讀一次(避開與進行中之存檔交錯)，仍不合即reject 'invalid data file: must be a complete file written by the save function (save again to fetch it), report[...] unit[...]'；檔案存在而無法讀取reject 'can not read data file: report[...] unit[...] code[...]'；rowsOf拋錯或非陣列reject 'can not convert rows: report[...] unit[...]'(來源之錯誤原文不外露)；讀資料夾失敗reject 'can not read data folder: report[...] code[...]'(不含路徑)；資料夾不存在回傳空結果。state為'data'者取rowsOf(parsed, dataset, { from, to })；資料集無列者與state為'unconfirmed'者記入missing。ctx(含codes為Set者之內容)於呼叫時取快照，其後改動不影響本次。
 *
 * @async
 * @function runRead
 * @param {Object} adapter - defineAdapter之回傳
 * @param {Object} ctx - { root(資料名稱之資料夾之絕對路徑；純空白、含純空白段或含NUL者拒絕), rootName(選用，字串；root之上述檢測之訊息所用之參數名，如'fdData'，未給或無效〔同runSave之settings.rootName〕者為'ctx.root'；入口須先以自己之參數名檢測，或給此名稱，否則使用端收到之訊息為其沒有之參數；root不是絕對路徑者仍為整個ctx之訊息), from, to(日期或null), dataset, codes(交checkStored，null為全部) }
 * @returns {Promise} resolve回傳 { rows, missing }
 */
let runRead = async (adapter, _ctx) => {
    if (!isAdapter(adapter)) {
        throw new Error('invalid adapter: must be a result of defineAdapter')
    }
    let ctx = snapOf(_ctx, ['root', 'rootName', 'from', 'to', 'dataset', 'codes'])
    let msgRoot = ctx === null ? '' : chkRoot(ctx.root, rootNameOf(ctx.rootName, 'ctx.root'), false)
    if (msgRoot !== '') {
        throw new Error(msgRoot)
    }
    if (ctx === null || typeof ctx.root !== 'string' || !path.isAbsolute(ctx.root) || !isDayOrNull(ctx.from) || !isDayOrNull(ctx.to) || !adapter.datasets.includes(ctx.dataset) || ctx.codes === UNREADABLE) {
        throw new Error('invalid ctx: must be { root, from, to, dataset, codes }')
    }
    let codes = ctx.codes === undefined ? null : ctx.codes
    if (codes instanceof Set && Object.getPrototypeOf(codes) === Set.prototype) {
        codes = new Set(codes)
    }
    let fdSource = pathIn(ctx.root, adapter.source)
    let dir = pathIn(fdSource, ...adapter.dir)
    let keyOfDay = async (d) => {
        if (d === null) {
            return null
        }
        let k = null
        try {
            k = await adapter.unitKeyOfDay(d)
        }
        catch (err) {
            k = null
        }
        if (typeof k !== 'string') {
            throw new Error(`can not convert day to unit key: report[${adapter.report}]`) //來源之錯誤原文不外露(V20)
        }
        return k
    }
    let keyFrom = await keyOfDay(ctx.from)
    let keyTo = await keyOfDay(ctx.to)
    let errFolder = (err) => new Error(`can not read data folder: report[${adapter.report}] code[${showCode(err && err.code)}]`)
    let entries = null
    try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true })
    }
    catch (err) {
        if (err && err.code === 'ENOENT') {
            return { rows: [], missing: [] }
        }
        throw errFolder(err)
    }
    let inRange = (k) => (keyFrom === null || k >= keyFrom) && (keyTo === null || k <= keyTo)
    let keyOfName = (f) => {
        //表頭檔與本體檔皆列(只有本體之單位不靜默略過, 讀之即為壞檔而reject; 與存檔之判定一致)
        if (f.endsWith('.head.json')) {
            return f.slice(0, -'.head.json'.length)
        }
        if (f.endsWith('.body.gz')) {
            return f.slice(0, -'.body.gz'.length)
        }
        return null
    }
    let isKey = async (k) => {
        try {
            return k !== null && await adapter.isUnitKey(k) === true
        }
        catch (err) {
            return false
        }
    }
    let typeOf = async (segs, e) => {
        //目錄項e(位於fdSource下之各段segs內)之種類:符號連結(含junction)依其目標(stat跟隨; 與存檔經路徑讀取一致); 目標不存在(ENOENT、ENOTDIR)者為null(同存檔之不存在); 目標無法判定者回傳 { code }
        if (e.isFile()) {
            return 'file'
        }
        if (e.isDirectory()) {
            return 'dir'
        }
        if (!e.isSymbolicLink()) {
            return null
        }
        try {
            let st = await fs.promises.stat(pathIn(fdSource, ...segs, e.name))
            return st.isFile() ? 'file' : st.isDirectory() ? 'dir' : null
        }
        catch (err) {
            if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
                return null
            }
            return { code: err && err.code }
        }
    }
    let found = []
    let seen = new Set() //同一單位之兩檔只列一次
    let add = (k, bucket) => {
        if (!seen.has(k)) {
            seen.add(k)
            found.push({ key: k, bucket })
        }
    }
    let bucketed = hasBuckets(adapter) //未給bucketOf(預設無分桶)者, 根層之他項不可能為分桶夾
    for (let e of entries) {
        let t = await typeOf(adapter.dir, e)
        if (t === 'file') {
            let k = keyOfName(e.name)
            if (await isKey(k) && await bucketOfSafe(adapter, k) === null && inRange(k)) {
                add(k, null)
            }
        }
        else if (isPlainObj(t)) {
            //目標無法判定之連結: 為根層之單位檔(鍵合且無分桶)者照列(範圍內; 交讀取判定, 讀不到即reject can not read data file, 同存檔之readError); 其他者於可能有分桶之報表可能為分桶夾, 同資料夾無法讀取而reject(不靜默漏讀); 無分桶之報表略過(不可能遮住單位)
            let k = keyOfName(e.name)
            if (await isKey(k) && await bucketOfSafe(adapter, k) === null) {
                if (inRange(k)) {
                    add(k, null)
                }
            }
            else if (bucketed) {
                throw errFolder(t)
            }
        }
        else if (t === 'dir' && bucketed) {
            let names = null
            try {
                names = await fs.promises.readdir(pathIn(fdSource, ...adapter.dir, e.name), { withFileTypes: true }) //自fdSource起接: 資料夾名為純空白者亦照列舉
            }
            catch (err) {
                throw errFolder(err)
            }
            for (let f of names) {
                let k = keyOfName(f.name)
                if (k === null) {
                    continue
                }
                let tf = await typeOf([...adapter.dir, e.name], f)
                if (tf !== 'file' && !isPlainObj(tf)) {
                    continue //與單位檔同名之資料夾、目標不存在之連結略過(與根層一致)
                }
                if (await isKey(k) && await bucketOfSafe(adapter, k) === e.name && inRange(k)) {
                    add(k, e.name)
                }
            }
        }
    }
    found.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    let rows = []
    let missing = []
    for (let f of found) {
        let u = Object.freeze({ key: f.key })
        let files = unitFiles(fdSource, adapter.dir, f.bucket, f.key)
        let want = { source: adapter.source, report: adapter.report, unit: f.key, fmt: adapter.fmt }
        let ex = null
        let ck = { ok: false }
        for (let i = 0; i < 2 && !ck.ok; i++) {
            //不合者重讀一次: 與進行中之存檔(先換本體後換表頭)交錯時之暫時不配對, 不誤報為壞檔
            ex = await readUnit(files, want)
            ck = ex.state === 'ok' ? await safeCheck(adapter, ex.body, ex.head, u, codes) : { ok: false }
        }
        if (ex.state === 'error') {
            throw new Error(`can not read data file: report[${adapter.report}] unit[${showId(f.key)}] code[${showCode(ex.code)}]`)
        }
        if (!ck.ok) {
            throw new Error(`invalid data file: must be a complete file written by the save function (save again to fetch it), report[${adapter.report}] unit[${showId(f.key)}]`)
        }
        if (ex.head.state === 'data') {
            let rs = await rowsOfSafe(adapter, ck.parsed, ctx.dataset, { from: ctx.from, to: ctx.to })
            if (rs === null) {
                throw new Error(`can not convert rows: report[${adapter.report}] unit[${showId(f.key)}]`) //來源之錯誤原文不外露(V20)
            }
            for (let r of rs) {
                rows.push(r)
            }
            let m = false
            try {
                m = await adapter.isMissing(ck.parsed, ctx.dataset) === true
            }
            catch (err) {
                m = false
            }
            if (m) {
                missing.push(f.key)
            }
        }
        else if (ex.head.state === 'unconfirmed') {
            missing.push(f.key)
        }
    }
    return { rows, missing }
}


export { MARKS, EMPTY_CLASSES, newRun, runFetch, makeEnv, runSave, runDownload, runRead }

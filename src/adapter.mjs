import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import isday from 'wsemi/src/isday.mjs'
import date2dayTZ from 'wsemi/src/date2dayTZ.mjs'
import timeTZ2ms from 'wsemi/src/timeTZ2ms.mjs'
import { RE_ID } from './request.mjs'


//adapter, 來源之鉤子(資料集鉤子)之定義與驗證: 底層之迴圈只經鉤子詢問來源——單位之切法(listUnits)、如何取得某單位(obtain)、這個單位完整嗎(checkStored)、空回應屬哪一類(classifyEmpty)、開放中否(isOpen)、提交之鍵(keysOf、mergeBodies); 底層不含任何特定來源之判斷


//HOOKS, 鉤子之全集(defineAdapter只收這些鍵; 原則1預設拒絕)
let HOOKS = ['source', 'dir', 'bucketOf', 'datasets', 'clock', 'fmt', 'commit', 'keysOf', 'listUnits', 'unitKeyOfDay', 'isUnitKey', 'isOpen', 'obtain', 'classifyEmpty', 'checkStored', 'isMissing', 'rowsOf', 'mergeBodies', 'redirect', 'gateKeyOf', 'classifyStatus']


//FN_REQUIRED, 必給之函數鉤子
let FN_REQUIRED = ['keysOf', 'listUnits', 'unitKeyOfDay', 'isUnitKey', 'obtain', 'classifyEmpty', 'checkStored', 'isMissing', 'rowsOf']


//RE_FMT, 本體編碼之標籤
let RE_FMT = /^[a-z0-9][a-z0-9.+-]{0,31}$/


//DESC_ID, 代號之種類描述
let DESC_ID = 'a string of 1 to 32 characters among letters, digits, \'.\', \'-\' and \'_\''


//isId, 代號(亦為資料夾之一段)
let isId = (v) => {
    return typeof v === 'string' && RE_ID.test(v) && chkPath(v, 'v', { segment: true }) === ''
}


/**
 * 定義來源之鉤子(工廠類：不合即同步拋固定訊息'invalid def...: must be ...'，不帶值；未列之鍵即拒；選填之鉤子為null者視為未給)。鉤子：
 * - source：來源代號(英數與'.'、'-'、'_'，至多32字元；資料夾之一段、opt.endpoint之鍵)。dir：報表之資料夾段之陣列(1~8段，各段同source之規則)；報表名為dir以'/'接合。bucketOf(key)：單位鍵之分桶(資料夾名，同source之規則)或null(無分桶)，預設null。datasets：此報表所供之資料集名稱之非空陣列(同source之規則，不重複)。
 * - clock：{ dayOf(ms) → 'YYYY-MM-DD', midnightOf(day) → ms }(來源之時區；可用fixedOffsetClock)。fmt：本體之編碼之標籤(小寫英數與'.'、'+'、'-'，預設'raw'；只表編碼，解析器改版不改)。commit：'replace'(原樣快照；新鍵集須涵蓋舊鍵集才寫)或'merge'(正規化列；以穩定鍵合併，舊鍵保留)。keysOf(parsed)：本體之穩定鍵之陣列(字串，不重複)。mergeBodies(oldParsed, newParsed)：commit為'merge'者必給(為'replace'者不得給)，回傳 { body(合併後之本體Buffer), changed(同鍵而值改變之鍵之陣列) }。
 * - listUnits(env)：async，回傳 { units: [{ key }], failed: [{ unit, kind, httpStatus, attempts }], pending }(units為請求範圍內已可請求之單位；鍵之字典序即時間序)。unitKeyOfDay(day)：日期所屬之單位鍵。isUnitKey(key)：是否為合法之單位鍵。isOpen(unit, env, stored)：開放中之單位(已存亦每輪重取並依鍵提交)，預設恆false；stored為本輪讀到之該單位之已存狀態 { state, fetchedAt }(state為'data'、'unconfirmed'、'notListed'、'closed'〔檔合格〕或'absent'、'bad'、'error'；fetchedAt為合格者表頭之取得時刻〔ISO 8601〕，否則null)，可據以表達「已存本體取得於單位結束前 ⇒ 仍開放」(以此參數為準)；整報表之已存狀態讀完後才呼叫(env.stored可查任一單位)；重取而本體位元組相同時，底層以新之取得時刻再呼叫一次isOpen(env.stored(該單位)亦為新狀態)，轉為false者只更新表頭(其後不再重取)；新回應未涵蓋舊鍵(notInResponse)者取得時刻不前進。
 * - obtain(unit, env)：async，回傳 { kind: 'ok', body, fetchedAt(選用) }、{ kind: 'empty', result, body(選用) }、{ kind: 'invalid', code, request(選用) }(只該單位失敗；逐列之內容檢核在此回報，classify只驗回應之形狀，否則一個決定性之壞列會歸invalidResponse而用盡重試、停抓同鍵之全部報表；request為判定所依之env.fetch結果之request)或env.fetch之失敗結果(原樣傳回者，failed帶其request)；fetchedAt為快取之回應(一請求供多單位)之env.fetch結果之fetchedAt(毫秒)，底層取其與本單位開始時刻之較早者為表頭之取得時刻(跨單位結束而後處理之單位不致誤記為結束後取得)；env.fetch(req, classify, opt)經底層之節制、重試、停抓與計數(opt.label為紀錄用之請求標籤；結果另帶request〔呼叫序號〕與fetchedAt〔呼叫時之毫秒〕)，env.cache為本報表一輪內之Map(listUnits與obtain共用)，env.shared為同一次呼叫內同一來源之各報表共用之Map，env.needed為本輪須取之單位鍵，env.stored(key)、env.storedKeys(state)為本輪第一段讀到之已存狀態(快照)，env.readStored(key)為讀取時之磁碟內容(本輪已補存者即為新內容；見runSave)。
 * - classifyEmpty(unit, emptyResult, now)：now為現在之毫秒(注入之時鐘)；回傳'closed'、'notListed'(寫記號，終態)、'transient'(不寫，下輪再取)、'outOfWindow'(不寫，記入unavailable)、'unconfirmed'(寫記號，記入missing，可經recheckMissing重驗)。checkStored(body, head, unit, codes)：驗本體(含記號之本體；head.state為'data'或記號之類別)，回傳 { ok, parsed }；codes只為效能(null為轉換全部之列；Set為只轉換代號在其中之列，空Set只驗不轉換，結構與列數仍全驗)：存檔時判斷略過與否傳空Set(其parsed供isMissing)，須取之單位之新舊本體與合併後之本體傳null(其parsed供keysOf、mergeBodies，故keysOf須於codes為null之parsed取得全部之鍵)，讀取傳呼叫端之codes，下載傳null。來源不得以codes之型別推斷呼叫之階段；本輪之已存狀態改用env.stored。isMissing(parsed, dataset)：該資料集於此單位無列。rowsOf(parsed, dataset, range)：資料集之各列(range為 { from, to }，日期或null，由來源裁切)。
 * - redirect：'none'(預設)或'sameOrigin'。gateKeyOf(url)：節制鍵，預設為主機。classifyStatus(status, headers, body)：選用，先於通用之HTTP分類。
 * - 同步與非同步：上列函數除gateKeyOf與classifyStatus外皆可為async(底層等待其結果，與同步者結果相同；拒絕同拋錯)；clock之dayOf同，midnightOf底層不呼叫。gateKeyOf與classifyStatus須同步回傳，給成async者不採用其結果並回報(見createRequester)。
 *
 * @function defineAdapter
 * @param {Object} def - 鉤子
 * @returns {Object} 回傳凍結之鉤子(補上預設與report)
 * @example
 *
 * import { defineAdapter, fixedOffsetClock } from 'w-dwdata-source/src/WDwdataSource.mjs'
 *
 * let adapter = defineAdapter({
 *     source: 'demo', dir: ['daily'], datasets: ['price'], clock: fixedOffsetClock(0), commit: 'replace',
 *     keysOf: (p) => p.rows.map((r) => r.id),
 *     listUnits: async (env) => ({ units: [{ key: '2026-01-02' }], failed: [], pending: 0 }),
 *     unitKeyOfDay: (day) => day, isUnitKey: (k) => /^\d{4}-\d{2}-\d{2}$/.test(k),
 *     obtain: async (unit, env) => ({ kind: 'invalid', code: 'demo' }),
 *     classifyEmpty: () => 'unconfirmed',
 *     checkStored: (body) => ({ ok: true, parsed: JSON.parse(body.toString('utf8')) }),
 *     isMissing: (p) => p.rows.length === 0, rowsOf: (p) => p.rows,
 * })
 * console.log(adapter.report, adapter.fmt)
 * // => 'daily' 'raw'
 *
 */
let defineAdapter = (def) => {
    if (!isPlainObj(def)) {
        throw new Error('invalid def: must be a readable object')
    }
    let ks = Object.keys(def)
    for (let k of ks) {
        if (!HOOKS.includes(k)) {
            throw new Error(`invalid def: must only contain the hooks ${HOOKS.join(', ')}`)
        }
    }
    let g = (k) => {
        //選填者以undefined判未給, null歸之; 必給者之檢查對兩者同為不合
        let d = Object.getOwnPropertyDescriptor(def, k)
        if (d !== undefined && !('value' in d)) {
            throw new Error(`invalid def.${k}: must be a data property`)
        }
        return d === undefined || d.value === null ? undefined : d.value
    }
    let source = g('source')
    if (!isId(source)) {
        throw new Error(`invalid def.source: must be ${DESC_ID}`)
    }
    let dir = g('dir')
    if (!Array.isArray(dir) || dir.length < 1 || dir.length > 8) {
        throw new Error(`invalid def.dir: must be an array of 1 to 8 strings each ${DESC_ID}`)
    }
    dir = Array.from(dir)
    dir.forEach((s, i) => {
        if (!isId(s)) {
            throw new Error(`invalid def.dir[${i}]: must be ${DESC_ID}`)
        }
    })
    let datasets = g('datasets')
    if (!Array.isArray(datasets) || datasets.length < 1) {
        throw new Error(`invalid def.datasets: must be a non-empty array of strings each ${DESC_ID}`)
    }
    datasets = Array.from(datasets)
    datasets.forEach((s, i) => {
        if (!isId(s) || datasets.indexOf(s) !== i) {
            throw new Error(`invalid def.datasets[${i}]: must be ${DESC_ID} and not repeated`)
        }
    })
    let clock = g('clock')
    if (!isPlainObj(clock) || typeof clock.dayOf !== 'function' || typeof clock.midnightOf !== 'function') {
        throw new Error('invalid def.clock: must be an object with functions dayOf and midnightOf')
    }
    let fmt = g('fmt')
    if (fmt === undefined) {
        fmt = 'raw'
    }
    if (typeof fmt !== 'string' || !RE_FMT.test(fmt)) {
        throw new Error('invalid def.fmt: must be a string of 1 to 32 characters among lowercase letters, digits, \'.\', \'+\' and \'-\'')
    }
    let commit = g('commit')
    if (commit !== 'replace' && commit !== 'merge') {
        throw new Error('invalid def.commit: must be one of \'replace\', \'merge\'')
    }
    let fns = {}
    for (let k of FN_REQUIRED) {
        let f = g(k)
        if (typeof f !== 'function') {
            throw new Error(`invalid def.${k}: must be a function`)
        }
        fns[k] = f
    }
    let mergeBodies = g('mergeBodies')
    if (commit === 'merge' && typeof mergeBodies !== 'function') {
        throw new Error('invalid def.mergeBodies: must be a function when def.commit is \'merge\'')
    }
    if (commit === 'replace' && mergeBodies !== undefined) {
        throw new Error('invalid def.mergeBodies: must be absent when def.commit is \'replace\'')
    }
    let opt = (k, def0) => {
        let f = g(k)
        if (f === undefined) {
            return def0
        }
        if (typeof f !== 'function') {
            throw new Error(`invalid def.${k}: must be a function`)
        }
        return f
    }
    let bucketOf = opt('bucketOf', NO_BUCKET)
    let isOpen = opt('isOpen', () => false)
    let gateKeyOf = opt('gateKeyOf', null)
    let classifyStatus = opt('classifyStatus', null)
    let redirect = g('redirect')
    if (redirect === undefined) {
        redirect = 'none'
    }
    if (redirect !== 'none' && redirect !== 'sameOrigin') {
        throw new Error('invalid def.redirect: must be one of \'none\', \'sameOrigin\'')
    }
    let a = Object.freeze({
        source,
        dir: Object.freeze(dir),
        report: dir.join('/'),
        bucketOf,
        datasets: Object.freeze(datasets),
        clock,
        fmt,
        commit,
        ...fns,
        mergeBodies: commit === 'merge' ? mergeBodies : null,
        isOpen,
        redirect,
        gateKeyOf,
        classifyStatus,
    })
    DEFINED.add(a)
    return a
}


//DEFINED, 經defineAdapter定義之鉤子(迴圈只收此類, 不收未驗之物件)
let DEFINED = new WeakSet()


//NO_BUCKET, 未給bucketOf時之預設(無分桶)
function NO_BUCKET() {
    return null
}


//hasBuckets, 是否可能有分桶(內部使用): 給了bucketOf者一律視為可能有(含自給而恆回null者); 讀取時據以判斷根層之他項可否為分桶夾
let hasBuckets = (a) => a.bucketOf !== NO_BUCKET


//isAdapter, 是否為defineAdapter之回傳(內部使用)
let isAdapter = (a) => {
    return a !== null && typeof a === 'object' && DEFINED.has(a)
}


/**
 * 固定時差之時鐘(無日光節約；日光節約之時區由來源自算)：dayOf(ms)為該時刻於此時差下之日期'YYYY-MM-DD'(ms不是有限數，或日期之年份超出0000~9999者拋錯)，midnightOf(day)為該日00:00之時刻(毫秒；day非有效日期時為NaN)。台北為480，UTC為0。
 *
 * @function fixedOffsetClock
 * @param {Integer} offsetMin - 與UTC之時差分鐘數(-840~840之整數；不合即同步拋)
 * @returns {Object} 回傳凍結之 { offsetMin, dayOf, midnightOf }
 * @example
 *
 * import { fixedOffsetClock } from 'w-dwdata-source/src/WDwdataSource.mjs'
 *
 * let c = fixedOffsetClock(480)
 * console.log(c.dayOf(Date.parse('2026-12-01T16:30:00Z')))
 * // => '2026-12-02'
 * console.log(new Date(c.midnightOf('2026-12-02')).toISOString())
 * // => '2026-12-01T16:00:00.000Z'
 *
 */
let fixedOffsetClock = (offsetMin) => {
    if (!Number.isSafeInteger(offsetMin) || offsetMin < -840 || offsetMin > 840) {
        throw new Error('invalid offsetMin: must be an integer from -840 to 840')
    }
    let off = offsetMin * 60 * 1000
    return Object.freeze({
        offsetMin,
        dayOf: (ms) => {
            let day = Number.isFinite(ms) ? date2dayTZ(ms + off, 'UTC') : '' //先判為有限數才平移(null與布林相加即成數值, BigInt不能與數值相加); 以平移後之時刻取UTC之日
            if (day === '') {
                throw new Error('invalid ms: must be a number of milliseconds within the years 0000 to 9999')
            }
            return day
        },
        midnightOf: (day) => (isday(day) ? timeTZ2ms(`${day}T00:00:00Z`) - off : NaN),
    })
}


export { HOOKS, defineAdapter, isAdapter, hasBuckets, fixedOffsetClock }

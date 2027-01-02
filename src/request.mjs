import getTrace from 'wsemi/src/getTrace.mjs'
import chkValues from 'wsemi/src/chkValues.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import pm2resolve from 'wsemi/src/pm2resolve.mjs'
import { takeTimers, waitFor, isStopped, isAsyncSignal } from './timers.mjs'
import { dropThenable } from './thenable.mjs'
import { acquire, block } from './gate.mjs'
import { parseRetryAfter } from './retryAfter.mjs'


//request, 請求層(傳輸、HTTP之分類、重試、Retry-After、以鍵節制、停抓; 不含任何來源之判斷): 回應本體以原樣之位元組(Buffer)交給來源之classify判斷; 本檔依HTTP狀態(或來源之classifyStatus)、連線錯誤與Retry-After決定重試與停抓


//TIMEOUT_CODES, 視為逾時之錯誤碼(取自err.cause.code, 其次err.code)
let TIMEOUT_CODES = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'])


//KINDS, 內建之分類(classify與classifyStatus回傳內建者與settings.kinds所宣告者以外之值者歸'unknownFormat')
let KINDS = new Set(['ok', 'empty', 'invalidResponse', 'unknownFormat', 'badRequest', 'notFound', 'rateLimited', 'blocked', 'httpError', 'network', 'timeout', 'tooLarge'])


//REQ_KINDS, 請求端之結果之全部內建kind: 內建之分類, 與請求端自己之結果(未送出、停止、請求不合; 來源之分類不得回傳後者); settings.kinds之名稱不得與之相同
let REQ_KINDS = new Set([...KINDS, 'notRequested', 'stopped', 'invalidRequest'])


//RE_KIND, KINDS_MAX, settings.kinds之名稱(英文字母起首之英數字, 1至32字元)與個數上限
let RE_KIND = /^[A-Za-z][A-Za-z0-9]{0,31}$/
let KINDS_MAX = 16


//REDIRECT_MAX, redirect為'sameOrigin'時跟隨之最多次數(同一次送出內之跟隨不另經節制, 已知限制)
let REDIRECT_MAX = 5


//HALT_MAX, 停抓之冷卻之上限(毫秒; 24小時)
let HALT_MAX = 24 * 3600 * 1000


//RE_ID, 來源代號: 英數起首, 英數與'.'、'-'、'_', 至多32字元(V20⑦; 亦為資料夾之一段)
let RE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/


//isUserAgent, 可作為User-Agent標頭送出之值: 1~256個可見之ASCII字元與空白, 首尾非空白
let isUserAgent = (v) => {
    return typeof v === 'string' && /^[\x21-\x7E](?:[\x20-\x7E]{0,254}[\x21-\x7E])?$/.test(v)
}


//isIntIn, 安全整數且在[min, max]
let isIntIn = (v, min, max) => {
    return Number.isSafeInteger(v) && v >= min && v <= max
}


//originOf, 網址之來源(scheme、主機與埠), 無法解析時為null
let originOf = (u) => {
    try {
        return new URL(u).origin
    }
    catch (err) {
        return null
    }
}


//hostOf, 網址之主機(URL之host, 含埠; 預設之節制鍵), 無法解析時為''
let hostOf = (u) => {
    try {
        return new URL(u).host
    }
    catch (err) {
        return ''
    }
}


//hasCred, 網址(URL物件)是否帶帳密: Node之fetch不接受此類網址(於送出前即拋錯)
let hasCred = (u) => u.username !== '' || u.password !== ''


//isNone, 選填之值未給(undefined與null同)
let isNone = (v) => v === undefined || v === null


/**
 * 取請求之快照(內部使用)：各欄只讀一次，headers為一般物件者複製，使其後之改動不影響已交付之請求。非一般物件或讀取拋錯回傳null。
 *
 * @function snapReq
 * @param {*} req - 呼叫端給之請求
 * @returns {Object|null} 回傳 { method, url, headers, body } 或null
 */
let snapReq = (req) => {
    try {
        if (!isPlainObj(req)) {
            return null
        }
        let { method, url, headers, body } = req
        return { method, url, headers: isPlainObj(headers) ? { ...headers } : headers, body }
    }
    catch (err) {
        return null
    }
}


//readReq, 請求之檢測與正規化: 合格者回傳 { q: { method('GET'或'POST'), url, headers(物件), body(字串, 無則undefined) } }; 不合者q為null, code為不合之欄('request'為請求本身或網址〔含帶帳密者〕、'method'、'headers'、'body'); 無法照送者一律拒收, 不改送另一個請求
let readReq = (req) => {
    let bad = (code) => ({ q: null, code })
    let r = snapReq(req)
    if (r === null || typeof r.url !== 'string' || !/^https?:\/\//i.test(r.url) || originOf(r.url) === null || hasCred(new URL(r.url))) {
        return bad('request')
    }
    let method = 'GET'
    if (!isNone(r.method)) {
        if (typeof r.method !== 'string' || !/^(?:get|post)$/i.test(r.method)) {
            return bad('method')
        }
        method = r.method.toUpperCase()
    }
    if (!isNone(r.headers) && !isPlainObj(r.headers)) {
        return bad('headers')
    }
    if (!isNone(r.body) && (typeof r.body !== 'string' || (method === 'GET' && r.body !== ''))) {
        return bad('body')
    }
    let body = method === 'POST' && !isNone(r.body) ? r.body : undefined
    return { q: { method, url: r.url, headers: isNone(r.headers) ? {} : r.headers, body } }
}


//mergeHeaders, 併成送出之標頭: 標頭名不分大小寫; 呼叫者未給Accept者補預設值, userAgent(null為不送)取代呼叫者所給之同名者
let mergeHeaders = (given, userAgent) => {
    let is = (name) => (k) => k.toLowerCase() === name
    let headers = Object.keys(given).some(is('accept')) ? { ...given } : { 'Accept': '*/*', ...given }
    if (userAgent !== null) {
        for (let k of Object.keys(headers).filter(is('user-agent'))) {
            delete headers[k]
        }
        headers['User-Agent'] = userAgent
    }
    return headers
}


//callLog, 呼叫進度紀錄之輸出: 不等待其結果, 其拋錯與非同步之拒絕皆忽略(不影響請求之結果; 同wsemi之getTrace對觀察回調之處置)
let callLog = (log, msg) => {
    pm2resolve(log)(msg)
}


//errCode, 錯誤碼: err.cause.code優先(fetch之網路錯誤為TypeError, 系統錯誤碼在cause), 其次err.code; 非字串為null
let errCode = (err) => {
    try {
        let c = err && err.cause ? err.cause.code : undefined
        if (typeof c === 'string') {
            return c
        }
        c = err ? err.code : undefined
        return typeof c === 'string' ? c : null
    }
    catch (e) {
        return null
    }
}


//readBody, 串流讀取本體並計量: 超過max即中止(回傳tooLarge), 不待收完
let readBody = async (res, max, ac) => {
    if (res.body === null || res.body === undefined) {
        return { body: Buffer.alloc(0), tooLarge: false }
    }
    let cl = Number(res.headers.get('content-length'))
    if (max !== null && Number.isFinite(cl) && cl > max) {
        ac.abort()
        return { body: null, tooLarge: true }
    }
    let reader = res.body.getReader()
    let chunks = []
    let total = 0
    while (true) {
        let r = await reader.read()
        if (r.done) {
            break
        }
        total += r.value.length
        if (max !== null && total > max) {
            ac.abort()
            try {
                await reader.cancel()
            }
            catch (err) {
                //已中止
            }
            return { body: null, tooLarge: true }
        }
        chunks.push(Buffer.from(r.value))
    }
    return { body: Buffer.concat(chunks, total), tooLarge: false }
}


/**
 * 送出一次請求(內部使用；Node內建fetch)：自送出至收完本體超過timeRequest即中止(經timers.timeout)；任何HTTP狀態皆回傳回應而不拋。轉址：redirect為'none'者不跟隨(3xx原樣回傳)；'sameOrigin'者跟隨同源之轉址(至多5次；終點須與原網址同源且不帶帳密，否則原樣回傳該3xx)。本體超過maxBodyBytes(null為不限)即中止、tooLarge為true。
 *
 * @async
 * @function requestOnce
 * @param {Object} req - 請求 { method('GET'或'POST'), url, headers(物件), body(字串；無則undefined) }(readReq正規化之值)
 * @param {Object} s - 請求端之設定
 * @returns {Promise} resolve回傳 { response, err, aborted, bodyFailed, tooLarge }
 */
let requestOnce = async (req, s) => {
    let ac = new AbortController()
    let h = s.timers.timeout(() => {
        ac.abort()
    }, s.timeRequest)
    try {
        let url = req.url
        let method = req.method
        let reqBody = req.body
        let hops = 0
        let res = null
        while (true) {
            try {
                let headers = mergeHeaders(req.headers, s.userAgent)
                let init = { method, headers, redirect: 'manual', signal: ac.signal }
                if (reqBody !== undefined) {
                    init.body = reqBody
                }
                res = await fetch(url, init)
            }
            catch (err) {
                return { response: null, err, aborted: ac.signal.aborted, bodyFailed: false, tooLarge: false }
            }
            let st = res.status
            if (s.redirect === 'sameOrigin' && [301, 302, 303, 307, 308].includes(st) && hops < REDIRECT_MAX) {
                let next = null
                let loc = res.headers.get('location')
                try {
                    next = typeof loc === 'string' && loc !== '' ? new URL(loc, url) : null //無Location者不跟隨
                }
                catch (err) {
                    next = null
                }
                if (next !== null && next.origin === originOf(url) && !hasCred(next)) {
                    pm2resolve(() => res.body?.cancel())() //丟棄轉址之本體, 不等待其完成: 取消遲遲未完成者不停住本次請求(逾時亦解不開此處之等待)與同鍵其後之請求; 取消失敗者忽略
                    hops++
                    url = next.href
                    if (st === 303) {
                        method = 'GET'
                        reqBody = undefined
                    }
                    continue
                }
            }
            break
        }
        let headers = {}
        for (let [k, v] of res.headers) {
            headers[k] = v
        }
        let response = { status: res.status, headers, body: null }
        try {
            let b = await readBody(res, s.maxBodyBytes, ac)
            if (b.tooLarge) {
                return { response, err: null, aborted: false, bodyFailed: false, tooLarge: true }
            }
            response.body = b.body
        }
        catch (err) {
            return { response, err, aborted: ac.signal.aborted, bodyFailed: true, tooLarge: false }
        }
        return { response, err: null, aborted: false, bodyFailed: false, tooLarge: false }
    }
    finally {
        s.timers.cancel(h)
    }
}


/**
 * 依HTTP層分類一次請求之結果(內部使用；通用)：本體超過上限為'tooLarge'(不重試)；3xx(不跟隨或跨源之轉址)為'invalidResponse'(重試)；連線錯誤與逾時為'network'與'timeout'(重試)；429為'rateLimited'、403為'blocked'(皆重試，帶Retry-After)；404為'notFound'、400為'badRequest'(不重試)；其餘非2xx為'httpError'(5xx重試)。HTTP 2xx且本體完整者回傳null(交由來源之classify)。標頭已到而本體失敗者：429與403依狀態分類，其餘依錯誤歸'timeout'或'network'。
 *
 * @function classifyHttp
 * @param {Object} rr - requestOnce之回傳
 * @param {Number} now - 現在之毫秒(Retry-After之日期換算)
 * @returns {Object|null} 回傳 { kind, httpStatus, code, retryAfter, retry, halt } 或null
 */
let classifyHttp = (rr, now) => {
    let response = rr.response
    if (rr.tooLarge) {
        return { kind: 'tooLarge', httpStatus: response.status, code: 'maxBodyBytes', retryAfter: null, retry: false, halt: null }
    }
    let byStatus = rr.bodyFailed === true && (response.status === 429 || response.status === 403)
    if (rr.err && !byStatus) {
        let code = errCode(rr.err)
        let isTimeout = rr.aborted === true || TIMEOUT_CODES.has(code)
        return { kind: isTimeout ? 'timeout' : 'network', httpStatus: null, code, retryAfter: null, retry: true, halt: null }
    }
    let s = response.status
    if (s >= 200 && s < 300) {
        return null
    }
    if (s >= 300 && s < 400) {
        return { kind: 'invalidResponse', httpStatus: s, code: 'redirect', retryAfter: null, retry: true, halt: null }
    }
    let retryAfter = parseRetryAfter(response.headers['retry-after'], now)
    if (s === 429) {
        return { kind: 'rateLimited', httpStatus: s, code: null, retryAfter, retry: true, halt: null }
    }
    if (s === 403) {
        return { kind: 'blocked', httpStatus: s, code: null, retryAfter, retry: true, halt: null }
    }
    if (s === 404) {
        return { kind: 'notFound', httpStatus: s, code: null, retryAfter, retry: false, halt: null }
    }
    if (s === 400) {
        return { kind: 'badRequest', httpStatus: s, code: null, retryAfter, retry: false, halt: null }
    }
    return { kind: 'httpError', httpStatus: s, code: null, retryAfter, retry: s >= 500, halt: null }
}


//HALTS, 來源之分類可帶之halt: 立即停抓之範圍'key'與'source', 或'none'(只對invalidResponse有作用: 用盡重試後不停抓)
let HALTS = ['key', 'source', 'none']


//normClass, 來源之分類(classify、classifyStatus之回傳)正規化: kind不在kinds(內建之分類與settings.kinds所宣告者)內者歸'unknownFormat'(code為'kind'); halt不在HALTS內者為null
let normClass = (b, httpStatus, retryAfterDefault, kinds) => {
    if (!isPlainObj(b) || !kinds.has(b.kind)) {
        return { kind: 'unknownFormat', httpStatus, code: 'kind', retryAfter: null, retry: false, halt: null, result: null }
    }
    let code = typeof b.code === 'string' ? b.code : null
    let ra = Number.isFinite(b.retryAfter) && b.retryAfter >= 0 ? b.retryAfter : retryAfterDefault
    let halt = HALTS.includes(b.halt) ? b.halt : null
    return { kind: b.kind, httpStatus, code, retryAfter: ra, retry: b.retry === true, halt, result: b.result === undefined ? null : b.result }
}


//readKinds, 讀settings.kinds(來源自訂之分類名; 未給為無), 回傳分類之合法值之全集(內建者加自訂者); 檢測時即取複本, 檢測之值即使用之值
let readKinds = (rd) => {
    let vs = []
    rd.strict('kinds', null, (v) => {
        if (!Array.isArray(v) || v.length > KINDS_MAX) { //先查個數再逐一檢測
            return false
        }
        let ck = chkValues(v, 'S1', 'settings.kinds')
        if (!ck.ok || new Set(ck.vs).size !== ck.vs.length || ck.vs.some((k) => !RE_KIND.test(k) || REQ_KINDS.has(k))) {
            return false
        }
        vs = ck.vs
        return true
    }, `an array of at most ${KINDS_MAX} distinct names of 1 to 32 letters and digits starting with a letter, none of them a built-in kind`)
    return new Set([...KINDS, ...vs])
}


//readSettings, createRequester之設定(工廠類: 給了而無效即同步拋固定訊息, 不帶值; 選填之鍵為null者視為未給, null另有意義者〔maxBodyBytes為不限〕除外)
let readSettings = (st) => {
    if (!isPlainObj(st)) {
        throw new Error('invalid settings: must be a readable object')
    }
    let rd = getOptReader('w-dwdata-source createRequester', st, { name: 'settings', nested: true }) //各鍵只讀一次; null視為未給, 讀取拋錯者拋該鍵之固定訊息
    let timers = takeTimers(rd.strictRaw('timers'), 'settings.timers')
    let source = rd.strictRaw('source')
    if (typeof source !== 'string' || !RE_ID.test(source)) {
        throw new Error('invalid settings.source: must be a string of 1 to 32 characters among letters, digits, \'.\', \'-\' and \'_\'')
    }
    let isFn = (v) => typeof v === 'function'
    let isI31 = (v) => isIntIn(v, 0, 2147483647)
    let DESC_I31 = 'a non-negative integer of at most 2147483647'
    let rdr = getOptReader('w-dwdata-source createRequester', rd.strict('retry', {}, isPlainObj, 'an object'), { name: 'settings.retry', nested: true })
    return Object.freeze({
        timers,
        source,
        userAgent: rd.strict('userAgent', null, isUserAgent, 'null or a string of 1 to 256 visible ASCII characters'),
        timeRequest: rd.strict('timeRequest', 30000, (v) => isIntIn(v, 1, 300000), 'a positive integer of at most 300000'),
        maxBodyBytes: rd.read('maxBodyBytes') === null ? null : rd.strict('maxBodyBytes', 64 * 1024 * 1024, (v) => isIntIn(v, 1, Number.MAX_SAFE_INTEGER), 'null or a positive integer'),
        redirect: rd.strict('redirect', 'none', (v) => v === 'none' || v === 'sameOrigin', 'one of \'none\', \'sameOrigin\''),
        gateKeyOf: rd.strict('gateKeyOf', null, isFn, 'a function'),
        classifyStatus: rd.strict('classifyStatus', null, isFn, 'a function'),
        kinds: readKinds(rd),
        retryTimes: rdr.strict('retryTimes', 3, isI31, DESC_I31),
        timeRetry: rdr.strict('timeRetry', 1000, isI31, DESC_I31),
        timeRetryMax: rdr.strict('timeRetryMax', 60000, isI31, DESC_I31),
        timeRequestGap: rd.strict('timeRequestGap', 0, isI31, DESC_I31),
        inflight: rd.strict('inflight', 1, (v) => isIntIn(v, 1, 1000), 'an integer from 1 to 1000'),
        timeHaltCooldown: rd.strict('timeHaltCooldown', 600000, isI31, DESC_I31),
        onTrace: rd.strict('onTrace', null, isFn, 'a function'),
        log: rd.strict('log', null, isFn, 'a function'),
    })
}


//classOf, 呼叫來源之分類函數f(classify或classifyStatus; name為其名): 拋錯者歸'unknownFormat'(code為name). 須同步回傳: 自收到回應至設定停抓之冷卻之間不得讓出, 否則同鍵排隊中之請求先送出; 回傳thenable者歸'unknownFormat'(code為name加'Async')
let classOf = (f, name, args) => {
    let b = null
    try {
        b = f(...args)
    }
    catch (err) {
        return { kind: 'unknownFormat', code: name }
    }
    return dropThenable(b) ? { kind: 'unknownFormat', code: `${name}Async` } : b
}


//keyOfUrl, 節制鍵: gateKeyOf(url)回傳非空字串者用之, 否則(未給、拋錯、非字串)用主機; 回傳thenable者為null(須同步回傳: 同鍵之請求依呼叫之次序排隊), 呼叫處不得送出
let keyOfUrl = (gateKeyOf, url) => {
    if (gateKeyOf !== null) {
        try {
            let k = gateKeyOf(url)
            if (typeof k === 'string' && k !== '') {
                return k
            }
            if (dropThenable(k)) {
                return null
            }
        }
        catch (err) {
            //改用主機
        }
    }
    return hostOf(url)
}


/**
 * 建立請求端(工廠；設定給了而無效即同步拋固定訊息，不帶值)。請求端之fetch為底層之唯一請求入口：每次送出(含重試)前經以鍵節制(gateKeyOf，預設為主機；同鍵之間隔取前後兩者之較大者、同鍵在途上限inflight)；冷卻中之鍵或來源，剩餘不超過retry.timeRetryMax者等待，超過者不送出(回傳kind為'notRequested'、halted為true)。
 * 回應之分類：先經settings.classifyStatus(status, headers, body)(選用；回傳非null者採用，可帶halt)，再經通用之HTTP分類，HTTP 2xx者交fetch之classify(body, response)：其回傳 { kind, retry, halt, code, result }，kind為'ok'、'empty'(來源回無資料；不重試)、'invalidResponse'、'unknownFormat'、'badRequest'等，retry恰為true者才重試；classify拋錯歸'unknownFormat'。內建之分類名不合用者(如維護、封鎖)，以settings.kinds宣告自訂之名稱，classify與classifyStatus即可回傳之，並原樣出現於回傳、事件與紀錄；未宣告之名稱歸'unknownFormat'(code為'kind')。自訂分類之重試與停抓只依其回傳之retry與halt，用盡重試時不自行停抓；result與body仍只於'ok'、'empty'帶出；429、403而要停抓者須自行帶halt(通用之停抓只認'rateLimited'、'blocked'、'invalidResponse')。不帶retry與halt之失敗只送一次、不停抓(同鍵之其後請求照送)：重試亦必得相同結果之回應(如筆數達到使用者所給之上限)宜回 { kind: 'badRequest', code } 而不帶retry。classify只驗回應之形狀(非預期之頁面、結構不符)：逐列之內容檢核宜於來源之obtain以 { kind: 'invalid' } 回報(只該單位失敗)，不宜歸'invalidResponse'——後者用盡重試即停抓同鍵，一個決定性之壞列會停掉同主機之全部報表。
 * 請求之req為 { url, method, headers, body }：method為'GET'或'POST'(不分大小寫，未給為'GET')，headers為一般物件，body為字串(只用於POST；GET給非空之本體為不合)；選填之欄為null者視為未給。呼叫時即取各欄之值(各讀一次)，其後改動req不影響重試之送出。req或classify不合者不送出，回傳kind為'invalidRequest'、code為不合之欄('request'〔req本身或url；url帶帳密者亦不合〕、'method'、'headers'、'body'、'classify')，不reject。
 * 須同步回傳之回呼：gateKeyOf、classify、classifyStatus與signal.stopped；給成async(回傳Promise或他種thenable)者不等待其結果，其拒絕標記為已處理——gateKeyOf與signal.stopped者不送出，回傳kind為'invalidRequest'、code為'gateKeyOf'或'signal'；classify與classifyStatus者歸'unknownFormat'(不重試)、code為'classifyAsync'或'classifyStatusAsync'。
 * 重試：第i次重試前等待timeRetry*3^(i-1)毫秒(不超過timeRetryMax；timeRetry為0者恆為0)；429或503附Retry-After者改等其值(並設同鍵之冷卻)，超過timeRetryMax者不再重試(429另停抓)。分類帶halt('key'或'source')者立即停抓；429、403或invalidResponse用盡重試者停抓('key')。invalidResponse帶halt為'none'者，用盡重試後不停抓，同鍵之其後請求照送(供一個網址一個標的之來源：單一標的之異常回應不擋其餘標的)；'rateLimited'與'blocked'帶'none'者不生效，照舊停抓：來源已明示限制，使用端不得略過。停抓即設冷卻(Retry-After之值，無則timeHaltCooldown；至多24小時)，行程內跨輪有效、到期解除。signal停止者於送出前(含gate、attempt事件之回調內)、排隊中與等待中生效(回傳kind為'stopped'；attempts只計已送出者)。redirect為'sameOrigin'時同一次送出內之跟隨不另經節制(已知限制)。
 *
 * @function createRequester
 * @param {Object} settings - 設定
 * @param {String} settings.source - 來源代號(英數與'.'、'-'、'_'，至多32字元；來源層之冷卻與紀錄)
 * @param {Object} [settings.timers=realTimers] - 時鐘 { now, mono, sleep, timeout, cancel }
 * @param {String|null} [settings.userAgent=null] - User-Agent(null為不送)
 * @param {Integer} [settings.timeRequest=30000] - 單次請求(至收完本體)之逾時毫秒數
 * @param {Integer|null} [settings.maxBodyBytes=67108864] - 本體之位元組上限(讀取中計量，超過即中止；null為不限)
 * @param {String} [settings.redirect='none'] - 轉址政策：'none'(不跟隨)或'sameOrigin'(跟隨同源)
 * @param {Function} [settings.gateKeyOf] - (url) => 節制鍵字串；預設為主機
 * @param {Function} [settings.classifyStatus] - (status, headers, body) => 分類或null
 * @param {Array} [settings.kinds] - 來源自訂之分類名(如['maintenance', 'banned'])：至多16個，各為1~32個英數字元且以英文字母起首，不得重複，不得與內建者同名(各分類，以及'notRequested'、'stopped'、'invalidRequest')
 * @param {Object} [settings.retry] - { retryTimes=3, timeRetry=1000, timeRetryMax=60000 }
 * @param {Integer} [settings.timeRequestGap=0] - 同鍵任兩次送出之最短間隔毫秒數
 * @param {Integer} [settings.inflight=1] - 同鍵在途之請求數上限
 * @param {Integer} [settings.timeHaltCooldown=600000] - 停抓而無Retry-After時之冷卻毫秒數
 * @param {Function} [settings.onTrace=null] - 觀察回調(凍結之事件)：'wait'(ms、reason：節制開始等待前，reason為'gap'或'cooldown')、'gate'(ms：實際等待之總毫秒數；只於該次送出前曾有'wait'者送出，只等待同鍵在途之請求結束者沒有'wait'亦沒有'gate')、'attempt'(n)、'result'(n、kind、httpStatus、code)、'retry'(n、ms、kind、code)、'halt'(kind、scope)、'done'(kind、attempts)；code為該次之分類之代碼(同回傳之code，無則null；來源之分類函數所給者原樣帶出)；不含網址與主機
 * @param {Function} [settings.log=null] - 進度紀錄之輸出(msg) => {}；其拋錯與非同步之拒絕皆忽略
 * @returns {Object} 回傳 { fetch(req, classify, signal) }；fetch之resolve值為 { kind, httpStatus, code, attempts, halted, haltScope, key, result, body }：result與body於kind為'ok'或'empty'時為classify之result與原樣之本體(Buffer)，否則為null；key為節制鍵
 * @example
 *
 * import { createRequester } from 'w-dwdata-source/src/WDwdataSource.mjs'
 *
 * let rq = createRequester({ source: 'demo', timeRequestGap: 1000 })
 * let r = await rq.fetch({ method: 'GET', url: 'http://127.0.0.1:8080/a' }, (body) => ({ kind: 'ok', result: body.toString('utf8') }))
 * console.log(r.kind, r.attempts)
 *
 */
let createRequester = (settings) => {
    let s = readSettings(settings)
    let trace = getTrace({ onTrace: s.onTrace })

    let fetchFn = async (_req, classify, signal = null) => {
        let bad = (code) => ({ kind: 'invalidRequest', httpStatus: null, code, attempts: 0, halted: false, haltScope: null, key: null, result: null, body: null })
        let { q: req, code: codeReq } = readReq(_req)
        if (req === null) {
            return bad(codeReq)
        }
        if (typeof classify !== 'function') {
            return bad('classify')
        }
        if (isAsyncSignal(signal)) {
            return bad('signal')
        }
        let key = keyOfUrl(s.gateKeyOf, req.url)
        if (key === null) {
            return bad('gateKeyOf')
        }
        let attempts = 0
        let halted = false
        let haltScope = null
        let c = null
        let body = null
        let i = 0
        let out = (kind) => {
            let good = kind === 'ok' || kind === 'empty'
            if (trace) {
                trace('done', { kind, attempts })
            }
            return {
                kind,
                httpStatus: c ? c.httpStatus : null,
                code: c ? c.code : null,
                attempts,
                halted,
                haltScope,
                key,
                result: good ? c.result : null,
                body: good ? body : null,
            }
        }
        let halt = (scope, ms) => {
            halted = true
            haltScope = scope
            block(s.timers, scope, scope === 'source' ? s.source : key, Math.min(ms, HALT_MAX)) //冷卻至多24小時(過長之Retry-After不使長駐之行程永不再試)
            if (trace) {
                trace('halt', { kind: c.kind, scope })
            }
        }
        while (true) {
            let onWait = trace ? (ms, reason) => trace('wait', { ms, reason }) : null
            let g = await acquire(s.timers, key, s.source, { gap: s.timeRequestGap, limit: s.inflight, maxWaitBlocked: s.timeRetryMax, signal, onWait })
            if (g.kind === 'stopped') {
                c = c || { httpStatus: null, code: null }
                return out('stopped')
            }
            if (g.kind === 'blocked') {
                halted = true
                haltScope = g.scope
                c = c || { httpStatus: null, code: null }
                return out('notRequested')
            }
            if (trace && g.waited > 0) {
                trace('gate', { ms: g.waited })
            }
            if (isStopped(signal)) { //取得許可後(含gate事件之回調內)才停止者亦不送出
                g.release()
                return out('stopped')
            }
            attempts++
            if (trace) {
                trace('attempt', { n: attempts })
            }
            if (isStopped(signal)) { //attempt事件之回調內停止者亦不送出, 不計入attempts
                attempts--
                g.release()
                return out('stopped')
            }
            let rr = null
            try {
                rr = await requestOnce(req, s)
            }
            finally {
                g.release()
            }
            let now = s.timers.now()
            c = null
            body = null
            if (s.classifyStatus !== null && rr.response !== null && !rr.tooLarge && !rr.bodyFailed) { //本體未收完者不交來源判斷(依通用之分類)
                let b = classOf(s.classifyStatus, 'classifyStatus', [rr.response.status, rr.response.headers, rr.response.body])
                if (b !== null && b !== undefined) {
                    c = normClass(b, rr.response.status, parseRetryAfter(rr.response.headers['retry-after'], now), s.kinds)
                    if (c.kind === 'ok' || c.kind === 'empty') {
                        body = rr.response.body
                    }
                }
            }
            if (c === null) {
                let h = classifyHttp(rr, now)
                if (h !== null) {
                    c = { ...h, result: null }
                }
            }
            if (c === null) {
                body = rr.response.body
                c = normClass(classOf(classify, 'classify', [body, rr.response]), rr.response.status, null, s.kinds)
            }
            if (trace) {
                trace('result', { n: attempts, kind: c.kind, httpStatus: c.httpStatus, code: c.code })
            }
            if (c.kind === 'ok' || c.kind === 'empty') {
                break
            }
            if (c.halt === 'key' || c.halt === 'source') {
                halt(c.halt, c.retryAfter !== null ? c.retryAfter : s.timeHaltCooldown)
                break
            }
            if (!c.retry) {
                break
            }
            if (c.kind === 'rateLimited' && c.retryAfter !== null && c.retryAfter > s.timeRetryMax) {
                halt('key', c.retryAfter)
                break
            }
            if (i >= s.retryTimes) {
                if (c.kind === 'rateLimited' || c.kind === 'blocked' || (c.kind === 'invalidResponse' && c.halt !== 'none')) { //來源已明示限制者(前二者)不因'none'而略過停抓
                    halt('key', c.retryAfter !== null ? c.retryAfter : s.timeHaltCooldown)
                }
                break
            }
            if (c.httpStatus === 503 && c.retryAfter !== null && c.retryAfter > s.timeRetryMax) {
                break //503之Retry-After過長: 不再重試(不停抓)
            }
            i++
            let ms = s.timeRetry === 0 ? 0 : Math.min(s.timeRetry * (3 ** (i - 1)), s.timeRetryMax) //3之次方溢位為Infinity者由上限收住; 0乘Infinity為NaN, 故0另列
            if ((c.kind === 'rateLimited' || c.httpStatus === 503) && c.retryAfter !== null) {
                ms = c.retryAfter
                block(s.timers, 'key', key, ms) //同鍵之他呼叫者亦等待
            }
            if (s.log) {
                callLog(s.log, `retry ${i}/${s.retryTimes} after ${ms}ms, kind[${c.kind}] status[${c.httpStatus}]`)
            }
            if (trace) {
                trace('retry', { n: i, ms, kind: c.kind, code: c.code })
            }
            if (isStopped(signal) || await waitFor(s.timers, ms, signal)) {
                return out('stopped')
            }
        }
        return out(c.kind)
    }

    return { fetch: fetchFn }
}


export { TIMEOUT_CODES, KINDS, REQ_KINDS, RE_ID, isUserAgent, originOf, hostOf, keyOfUrl, snapReq, requestOnce, classifyHttp, createRequester }

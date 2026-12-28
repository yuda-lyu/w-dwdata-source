import getOptReader from 'wsemi/src/getOptReader.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import isday from 'wsemi/src/isday.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import maskDiagCtrl from 'wsemi/src/maskDiagCtrl.mjs'
import { isUserAgent } from './request.mjs'


//opts, 選項與路徑之讀取(家族對dspec〈輸入參數之檢測機制〉之單一實作; 設計報告D6): 一般參數無效即拒(K2)、opt本身依V4、嚴格鍵(下載來源、資料口徑、寫入目標、是否連網; K3例外, §11第655~660行)給了而無效即拒、執行參數無效改用預設(K3、V5; opt.debug時經opt.funLog或console.warn警告)、每鍵只讀一次(V11)、訊息依V19且不帶輸入值(V20)


//FD_DATA, opt.fdData之預設
let FD_DATA = './data'


//RUN_KEYS, 執行參數之鍵(無效改用預設); 各入口之readerOf之keys須含之
let RUN_KEYS = ['userAgent', 'useShowLog', 'retryTimes', 'timeRetry', 'timeRetryMax', 'timeRequest', 'timeRequestGap', 'netFailTimes', 'timeGrace', 'timeSyncInterval', 'onTrace', 'debug', 'funLog']


//SAVE_KEYS, 存檔與同步之入口所讀之嚴格鍵(與RUN_KEYS合用)
let SAVE_KEYS = ['proxy', 'endpoint', 'fdData', 'dayStart', 'dayEnd', 'refetchDays', 'refetchRecent', 'recheckMissing']


//REFETCH_MAX, opt.refetchDays之元素數之上限
let REFETCH_MAX = 10000


//MSG_DAY_END, 迄日早於起日
let MSG_DAY_END = 'invalid opt.dayEnd: must be a date string YYYY-MM-DD not earlier than opt.dayStart'


//DESC_DAY, 日期之種類描述
let DESC_DAY = 'a date string YYYY-MM-DD'


//RE_PKG, 套件名(供警告之前綴; 程式常數)
let RE_PKG = /^[a-z0-9][a-z0-9._-]{0,63}$/


//RE_FN, 函數名(供警告之前綴; 程式常數)
let RE_FN = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/


/**
 * 入口之讀取函數：以wsemi之getOptReader建立，keys之各鍵於入口預讀為快照(V11)，警告之前綴為'<pkg> <fn>'。debug與funLog不論在keys之何處，皆晚於其他鍵讀取(funLog只在debug為true時讀取)。pkg、fn為程式常數，不合即同步拋。
 *
 * @function readerOf
 * @param {String} pkg - 套件名(如'w-dwdata-demo')
 * @param {String} fn - 入口之函數名
 * @param {*} opt - 呼叫端之opt
 * @param {Array} keys - 預讀之鍵(如[...SAVE_KEYS, ...RUN_KEYS])
 * @returns {Function} 回傳wsemi之getOptReader之rd
 */
let readerOf = (pkg, fn, opt, keys) => {
    if (typeof pkg !== 'string' || !RE_PKG.test(pkg)) {
        throw new Error('invalid pkg: must be a package name')
    }
    if (typeof fn !== 'string' || !RE_FN.test(fn)) {
        throw new Error('invalid fn: must be a function name')
    }
    if (!Array.isArray(keys)) {
        throw new Error('invalid keys: must be an array of strings')
    }
    let ks = Array.from(keys).filter((k) => k !== 'debug' && k !== 'funLog') //此二鍵由getOptReader於預讀各鍵之後才讀(V11: 晚於全部業務鍵)
    return getOptReader(`${pkg} ${fn}`, opt, { keys: ks })
}


/**
 * 有嚴格鍵之入口於最前拒非一般物件或不可讀之opt(V4丙)：rd.opt為'invalid'或'unreadable'時拋'invalid opt: must be a readable object'；'absent'與'object'不動作。
 *
 * @function rejectOpt
 * @param {Function} rd - readerOf之回傳
 */
let rejectOpt = (rd) => {
    if (rd.opt === 'invalid' || rd.opt === 'unreadable') {
        rd.strict('opt', undefined, () => true, 'a readable object') //opt非一般物件時rd.strict必拋(不讀鍵)
    }
}


/**
 * 會連網之入口拒opt.proxy(家族之一致處置；dspec §11第655行「是否連網」為K3之例外)：給了(含讀取拋錯；undefined與null視為未給)即拋'invalid opt.proxy: must be absent (proxies are not supported; use NODE_USE_ENV_PROXY=1 with HTTPS_PROXY)'。
 *
 * @function rejectProxy
 * @param {Function} rd - readerOf之回傳(keys須含'proxy')
 */
let rejectProxy = (rd) => {
    let st = rd.status('proxy')
    if (st === 'absent') {
        return
    }
    if (st === 'given') {
        let v = rd.read('proxy')
        if (v === undefined || v === null) {
            return
        }
    }
    throw new Error('invalid opt.proxy: must be absent (proxies are not supported; use NODE_USE_ENV_PROXY=1 with HTTPS_PROXY)')
}


//isIntIn, 安全整數且在[min, max]
let isIntIn = (v, min, max) => {
    return Number.isSafeInteger(v) && v >= min && v <= max
}


/**
 * 讀取執行參數(無效改用預設，不拋；opt.debug為true時警告)。defaults為來源所給之預設(工廠類之設定，不合即同步拋)：timeRequestGap、timeRequest、timeGrace、userAgent(null為不送)必給；timeSyncInterval給了(同步之入口)才讀opt.timeSyncInterval。retryTimes(3)、timeRetry(1000)、timeRetryMax(60000)、netFailTimes(3)、useShowLog(false)之預設為底層所定。onTrace給了而不是函數者視為未給(同其他鍵，opt.debug為true時警告)。
 * 範圍：timeRequest為1~300000毫秒；retryTimes、timeRetry、timeRetryMax、timeRequestGap、timeSyncInterval至多2147483647(毫秒或次)；timeGrace為非負安全整數之毫秒(0~9007199254740991，約28.5萬年；不是計時器之延遲，只與時刻相加比較，故不受計時器之上限)，超出範圍者改用預設。
 *
 * @function readRun
 * @param {Function} rd - readerOf之回傳
 * @param {Object} defaults - { timeRequestGap, timeRequest, timeGrace, userAgent, timeSyncInterval(選用) }
 * @returns {Object} 回傳凍結之 { userAgent, useShowLog, retryTimes, timeRetry, timeRetryMax, timeRequest, timeRequestGap, netFailTimes, timeGrace, timeSyncInterval, onTrace, debug, funLog }(timeSyncInterval未讀者為null)
 */
let readRun = (rd, defaults) => {
    if (!isPlainObj(defaults)) {
        throw new Error('invalid defaults: must be a readable object')
    }
    let d = (k, ok, desc) => {
        let v = defaults[k]
        if (!ok(v)) {
            throw new Error(`invalid defaults.${k}: must be ${desc}`)
        }
        return v
    }
    let dGap = d('timeRequestGap', (v) => isIntIn(v, 0, 2147483647), 'a non-negative integer')
    let dReq = d('timeRequest', (v) => isIntIn(v, 1, 300000), 'a positive integer of at most 300000')
    let dGrace = d('timeGrace', (v) => isIntIn(v, 0, Number.MAX_SAFE_INTEGER), 'a non-negative integer')
    let dUa = d('userAgent', (v) => v === null || isUserAgent(v), 'null or a string of 1 to 256 visible ASCII characters')
    let hasSync = defaults.timeSyncInterval !== undefined
    let dSync = hasSync ? d('timeSyncInterval', (v) => isIntIn(v, 1, 2147483647), 'a positive integer of at most 2147483647') : null
    let userAgent = rd('userAgent', dUa, isUserAgent, 'a string of 1 to 256 visible ASCII characters', dUa === null ? 'null' : `'${dUa}'`)
    let useShowLog = rd('useShowLog', false, isbol, 'a boolean', 'false')
    let M = 2147483647 //與createRequester之範圍一致(超出者改用預設, 不在請求端才拋錯)
    let retryTimes = rd.int('retryTimes', 3, { use: 'count', max: M }, 'a non-negative integer of at most 2147483647')
    let timeRetry = rd.int('timeRetry', 1000, { use: 'timer', max: M }, 'a non-negative integer of at most 2147483647')
    let timeRetryMax = rd.int('timeRetryMax', 60000, { use: 'timer', max: M }, 'a non-negative integer of at most 2147483647')
    let timeRequest = rd.int('timeRequest', dReq, { use: 'timer', min: 1, max: 300000 }, 'a positive integer of at most 300000')
    let timeRequestGap = rd.int('timeRequestGap', dGap, { use: 'timer', max: M }, 'a non-negative integer of at most 2147483647')
    let netFailTimes = rd.int('netFailTimes', 3, { use: 'count' }, 'a non-negative integer')
    let timeGrace = rd.int('timeGrace', dGrace, { use: 'safe', min: 0 }, 'a non-negative integer') //不是計時器之延遲(只與時刻相加比較): 依dspec §3.2 N2之範圍子型與K6以非負安全整數讀取, 不受計時器上限(約24.8日)所限
    let timeSyncInterval = hasSync ? rd.int('timeSyncInterval', dSync, { use: 'timer', min: 1 }, 'a positive integer') : null
    let onTrace = rd('onTrace', null, (v) => typeof v === 'function', 'a function', 'null')
    return Object.freeze({ userAgent, useShowLog, retryTimes, timeRetry, timeRetryMax, timeRequest, timeRequestGap, netFailTimes, timeGrace, timeSyncInterval, onTrace, debug: rd.debug, funLog: rd.funLog })
}


//RE_ENDPOINT_BAD, endpoint之原字串不得含之字元: 空白、控制字元、反斜線、'?'、'#'(於解析後消失, 使檢查之值與使用之值不同)
let RE_ENDPOINT_BAD = /[\s\u0000-\u001F\u007F-\u009F\\?#]/ // eslint-disable-line no-control-regex


//RE_ENDPOINT_HEAD, endpoint之原字串須以'http://'或'https://'接主機起首
let RE_ENDPOINT_HEAD = /^https?:\/\/[^/]/i


/**
 * 將網址轉為使用之值：須為字串、以http://或https://接主機起首、不含空白、控制字元、反斜線、'?'、'#'、不含帳密且可解析；使用之值取自解析結果(來源加路徑，路徑補結尾之'/')，使檢查之值即使用之值。不合者回傳null。
 * settings.exact為true者不補結尾之'/'，有無皆照所給(供網址本身即為整個請求位址、其後只接查詢字串之來源)；只有主機而無路徑者依網址之定義其路徑為'/'。
 *
 * @function toEndpoint
 * @param {*} v - 網址
 * @param {Object} [settings] - 設定(程式常數；非一般物件或exact不為true者照預設)
 * @param {Boolean} [settings.exact=false] - 是否照所給使用而不補結尾之'/'
 * @returns {String|null} 回傳使用之網址或null
 */
let toEndpoint = (v, settings) => {
    if (typeof v !== 'string' || !RE_ENDPOINT_HEAD.test(v) || RE_ENDPOINT_BAD.test(v)) {
        return null
    }
    if (v.slice(v.indexOf('//') + 2).split('/')[0].includes('@')) {
        return null //主機段含帳密之語法
    }
    let u = null
    try {
        u = new URL(v)
    }
    catch (err) {
        return null
    }
    let p = u.pathname
    let exact = isPlainObj(settings) && settings.exact === true
    if (!exact && !p.endsWith('/')) {
        p = `${p}/`
    }
    return `${u.origin}${p}`
}


//exactOf, readEndpoint與readEndpoints之設定之exact(程式常數; 未給、null為false), 不合即同步拋
let exactOf = (settings) => {
    if (settings === undefined || settings === null) {
        return false
    }
    if (!isPlainObj(settings)) {
        throw new Error('invalid settings: must be a readable object')
    }
    let v = settings.exact
    if (v === undefined || v === null) {
        return false
    }
    if (typeof v !== 'boolean') {
        throw new Error('invalid settings.exact: must be a boolean')
    }
    return v
}


//DESC_URL, 網址之種類描述
let DESC_URL = 'an http or https URL without credentials, query, fragment or spaces'


/**
 * 讀取單一來源之opt.endpoint(下載來源，嚴格鍵)：未給用def；給了而非合格之網址(見toEndpoint)或讀取拋錯即拋'invalid opt.endpoint: must be an http or https URL without credentials, query, fragment or spaces'。
 *
 * @function readEndpoint
 * @param {Function} rd - readerOf之回傳
 * @param {String} def - 預設網址(程式常數，須合格，否則同步拋)
 * @param {Object} [settings] - 設定(程式常數，不合即同步拋)
 * @param {Boolean} [settings.exact=false] - true為網址(含def)照所給使用，不補結尾之'/'(見toEndpoint)；其後交runSave、runDownload者須另給endpointExact為true，否則於該處補上
 * @returns {String} 回傳使用之網址
 */
let readEndpoint = (rd, def, settings) => {
    let exact = exactOf(settings)
    let dv = toEndpoint(def, { exact })
    if (dv === null) {
        throw new Error(`invalid def: must be ${DESC_URL}`)
    }
    let got = null
    rd.strict('endpoint', undefined, (v) => {
        got = toEndpoint(v, { exact })
        return got !== null
    }, DESC_URL)
    return got === null ? dv : got
}


/**
 * 讀取多來源之opt.endpoint(下載來源，嚴格鍵)：未給時各來源用其預設；給了須為一般物件，其鍵須為已知之來源代號，各值須為合格之網址(資料屬性；存取器不讀)；不合或讀取拋錯即拋'invalid opt.endpoint: must be an object whose keys are among ... and whose values are http or https URLs ...'(只列允許之來源代號，不帶輸入值)。
 *
 * @function readEndpoints
 * @param {Function} rd - readerOf之回傳
 * @param {Object} defaults - 各來源之預設網址 { 來源代號: 網址 }(程式常數)
 * @param {Object} [settings] - 設定(同readEndpoint；適用於全部來源)
 * @param {Boolean} [settings.exact=false] - true為各網址照所給使用，不補結尾之'/'
 * @returns {Object} 回傳 { 來源代號: 使用之網址 }
 */
let readEndpoints = (rd, defaults, settings) => {
    let exact = exactOf(settings)
    if (!isPlainObj(defaults)) {
        throw new Error('invalid defaults: must be a readable object')
    }
    let ids = Object.keys(defaults)
    let base = {}
    for (let k of ids) {
        let e = toEndpoint(defaults[k], { exact })
        if (e === null) {
            throw new Error(`invalid defaults.${k}: must be ${DESC_URL}`)
        }
        base[k] = e
    }
    let desc = `an object whose keys are among ${ids.map((v) => `'${v}'`).join(', ')} and whose values are http or https URLs without credentials, query, fragment or spaces`
    let got = null
    let ok = (v) => {
        if (!isPlainObj(v)) {
            return false
        }
        let r = {}
        for (let k of Object.keys(v)) {
            if (!ids.includes(k)) {
                return false
            }
            let d = Object.getOwnPropertyDescriptor(v, k)
            if (!d || !('value' in d)) {
                return false //存取器不讀(每鍵只取一次; 值須為資料屬性)
            }
            let e = toEndpoint(d.value, { exact })
            if (e === null) {
                return false
            }
            r[k] = e
        }
        got = r
        return true
    }
    rd.strict('endpoint', undefined, ok, desc)
    return { ...base, ...(got || {}) }
}


/**
 * 讀取寫入函數之opt.fdData(寫入目標，嚴格鍵；dspec §11第660行)：未給用'./data'；給了而無效(非字串、空字串、純空白、含純空白之路徑段、含NUL)或讀取拋錯即拋，不改用預設。
 *
 * @function readFdWrite
 * @param {Function} rd - readerOf之回傳
 * @returns {String} 回傳根資料夾路徑
 */
let readFdWrite = (rd) => {
    let v = rd.strict('fdData', FD_DATA, (x) => typeof x === 'string', 'a non-empty string')
    let msg = chkPath(v, 'opt.fdData', { nonBlank: true })
    if (msg !== '') {
        throw new Error(msg)
    }
    return v
}


/**
 * 讀取讀取函數之opt.fdData(只供讀取之來源資料夾；dspec §11第660行末句依K3)：未給或給了而無效(非字串、空字串、純空白、含純空白之路徑段、含NUL、讀取拋錯)改用'./data'，opt.debug為true時警告。
 *
 * @function readFdRead
 * @param {Function} rd - readerOf之回傳
 * @returns {String} 回傳根資料夾路徑
 */
let readFdRead = (rd) => {
    return rd('fdData', FD_DATA, (x) => chkPath(x, 'opt.fdData', { nonBlank: true }) === '', 'a non-blank string without blank path segments or NUL characters', `'${FD_DATA}'`)
}


/**
 * 讀取決定資料範圍之日期(嚴格鍵)：未給為null；給了而非有效之'YYYY-MM-DD'或讀取拋錯即拋'invalid opt.<key>: must be a date string YYYY-MM-DD'。
 *
 * @function readDay
 * @param {Function} rd - readerOf之回傳
 * @param {String} key - 鍵名
 * @returns {String|null} 回傳日期或null
 */
let readDay = (rd, key) => {
    return rd.strict(key, null, isday, DESC_DAY)
}


/**
 * 讀取opt.dayStart與opt.dayEnd(嚴格鍵；起迄之先後亦檢，原則4)：迄日早於起日即拋'invalid opt.dayEnd: must be a date string YYYY-MM-DD not earlier than opt.dayStart'。
 *
 * @function readDayRange
 * @param {Function} rd - readerOf之回傳
 * @returns {Object} 回傳 { dayStart, dayEnd }(未給者為null)
 */
let readDayRange = (rd) => {
    let dayStart = readDay(rd, 'dayStart')
    let dayEnd = readDay(rd, 'dayEnd')
    if (dayStart !== null && dayEnd !== null && dayStart > dayEnd) {
        throw new Error(MSG_DAY_END)
    }
    return { dayStart, dayEnd }
}


/**
 * 讀取重抓之選項(皆為嚴格鍵，給了而無效即拋)：opt.refetchDays(至多10000個'YYYY-MM-DD'之陣列，去重複；元素之訊息帶索引)、opt.refetchRecent(非負整數)、opt.recheckMissing(布林)。
 *
 * @function readRefetch
 * @param {Function} rd - readerOf之回傳
 * @returns {Object} 回傳 { refetchDays, refetchRecent, recheckMissing }
 */
let readRefetch = (rd) => {
    let got = null
    rd.strict('refetchDays', undefined, (v) => {
        if (!Array.isArray(v) || v.length > REFETCH_MAX) { //先查元素數再複製
            return false
        }
        let c = Array.from(v)
        if (c.length > REFETCH_MAX) {
            return false
        }
        got = c
        return true
    }, `an array of at most ${REFETCH_MAX} date strings YYYY-MM-DD`)
    let refetchDays = []
    if (got !== null) {
        got.forEach((d, i) => {
            if (!isday(d)) {
                throw new Error(`invalid opt.refetchDays[${i}]: must be a date string YYYY-MM-DD`)
            }
        })
        refetchDays = [...new Set(got)]
    }
    let refetchRecent = rd.strictInt('refetchRecent', 0, { use: 'count' }, 'a non-negative integer')
    let recheckMissing = rd.strict('recheckMissing', false, isbol, 'a boolean')
    return { refetchDays, refetchRecent, recheckMissing }
}


/**
 * 檢測name(資料夾名；一般參數)，無效即拋wsemi之chkPath(name, 'name', { segment: true })之訊息(不帶輸入值)。
 *
 * @function checkName
 * @param {*} name - 資料夾名
 */
let checkName = (name) => {
    let msg = chkPath(name, 'name', { segment: true })
    if (msg !== '') {
        throw new Error(msg)
    }
}


/**
 * 檢測必須參數timeStart與timeEnd，無效即拋(固定訊息，不帶輸入值)；timeEnd早於timeStart亦拋。
 *
 * @function checkTimes
 * @param {*} timeStart - 起日
 * @param {*} timeEnd - 迄日
 */
let checkTimes = (timeStart, timeEnd) => {
    if (!isday(timeStart)) {
        throw new Error('invalid timeStart: must be a date string YYYY-MM-DD')
    }
    if (!isday(timeEnd)) {
        throw new Error('invalid timeEnd: must be a date string YYYY-MM-DD')
    }
    if (timeStart > timeEnd) {
        throw new Error('invalid timeEnd: must be a date string YYYY-MM-DD not earlier than timeStart')
    }
}


/**
 * 遠端之字串(錯誤碼、狀態碼等)供紀錄：控制字元經wsemi之maskDiagCtrl換成?，至多40字元；非字串為'null'(V20⑥：遠端回應文字不在保證內，仍遮罩並截斷)。
 *
 * @function showCode
 * @param {*} code - 遠端之字串
 * @returns {String} 回傳可印之字串
 */
let showCode = (code) => {
    if (typeof code !== 'string') {
        return 'null'
    }
    return [...maskDiagCtrl(code.slice(0, 80))].slice(0, 40).join('')
}


/**
 * 紀錄用之代號(V20⑦)：只保留英數與'.'、'-'、'_'(其他字元換成'?')，截斷至32字元；非字串為'null'。供進度紀錄之單位鍵與代號。
 *
 * @function showId
 * @param {*} v - 代號
 * @returns {String} 回傳可印之字串
 */
let showId = (v) => {
    if (typeof v !== 'string') {
        return 'null'
    }
    return v.slice(0, 32).replace(/[^A-Za-z0-9._-]/g, '?')
}


export {
    FD_DATA, RUN_KEYS, SAVE_KEYS, REFETCH_MAX, MSG_DAY_END, DESC_DAY,
    readerOf, rejectOpt, rejectProxy, readRun, toEndpoint, readEndpoint, readEndpoints, readFdWrite, readFdRead, readDay, readDayRange, readRefetch, checkName, checkTimes, showCode, showId
}

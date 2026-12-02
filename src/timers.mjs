//timers, 時鐘(按實例注入; 設計報告X15): 底層之等待、取時刻、逾時一律經呼叫端給之timers物件, 不經全行程共用之可變物件; 未給時用realTimers(真時鐘)


/**
 * 真時鐘(預設之timers)：now()為牆鐘之毫秒(Date.now；供日期與表頭之取得時刻)，mono()為單調時鐘之毫秒(performance.now；供節制、冷卻與重試之間隔，不受牆鐘回撥影響)，sleep(ms)回傳於ms毫秒後resolve之Promise，timeout(fn, ms)於ms毫秒後呼叫fn並回傳控制代碼，cancel(h)取消timeout之代碼。凍結物件。
 *
 * @constant {Object} realTimers
 * @example
 *
 * import { realTimers } from 'w-dwdata-source/src/WDwdataSource.mjs'
 *
 * let t0 = realTimers.mono()
 * await realTimers.sleep(10)
 * console.log(realTimers.mono() - t0 >= 9)
 * // => true
 *
 */
let realTimers = Object.freeze({
    base: 'real',
    now: () => Date.now(),
    mono: () => performance.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    timeout: (fn, ms) => setTimeout(fn, ms),
    cancel: (h) => clearTimeout(h),
})


//TIMER_FNS, timers須具備之函數
let TIMER_FNS = ['now', 'mono', 'sleep', 'timeout', 'cancel']


/**
 * 是否為合格之timers(內部使用)：須為物件且now、mono、sleep、timeout、cancel皆為函數(讀取拋錯為不合格)。
 *
 * @function isTimers
 * @param {*} t - 待驗之值
 * @returns {Boolean} 回傳是否合格
 */
let isTimers = (t) => {
    try {
        if (t === null || typeof t !== 'object') {
            return false
        }
        for (let k of TIMER_FNS) {
            if (typeof t[k] !== 'function') {
                return false
            }
        }
        return true
    }
    catch (err) {
        return false
    }
}


/**
 * 取timers之快照(內部使用)：未給(undefined)為realTimers；給了須合格，否則拋'invalid <label>: must be an object with functions now, mono, sleep, timeout and cancel'。快照之base為時基之識別(真時鐘為'real'，其他為該物件本身)，供節制器分開不同時基之狀態。
 *
 * @function takeTimers
 * @param {*} t - 呼叫端給之timers
 * @param {String} label - 訊息之名稱(如'settings.timers')
 * @returns {Object} 回傳凍結之 { base, now, mono, sleep, timeout, cancel }
 */
let takeTimers = (t, label) => {
    if (t === undefined || t === realTimers) {
        return realTimers
    }
    if (!isTimers(t)) {
        throw new Error(`invalid ${label}: must be an object with functions now, mono, sleep, timeout and cancel`)
    }
    let base = t
    try {
        if (t.base === 'real') {
            base = 'real' //同為真時鐘(如本套件之他份副本之realTimers)者共用狀態
        }
    }
    catch (err) {
        base = t
    }
    return Object.freeze({
        base,
        now: t.now.bind(t),
        mono: t.mono.bind(t),
        sleep: t.sleep.bind(t),
        timeout: t.timeout.bind(t),
        cancel: t.cancel.bind(t),
    })
}


/**
 * 可被停止中斷之等待(內部使用)：等ms毫秒(經timers.timeout)，或signal停止時提早結束。signal為 { stopped(), onStop(cb) }(onStop選用，回傳取消登記之函數)；無onStop者不可中斷(仍於開始前檢查stopped)。
 *
 * @function waitFor
 * @param {Object} timers - takeTimers之回傳
 * @param {Number} ms - 毫秒數(<=0不等待)
 * @param {Object|null} signal - 停止訊號
 * @returns {Promise} resolve回傳是否因停止而結束(true為被停止)
 */
let waitFor = (timers, ms, signal) => {
    if (isStopped(signal)) {
        return Promise.resolve(true)
    }
    if (!(ms > 0)) {
        return Promise.resolve(false)
    }
    return new Promise((resolve) => {
        let done = false
        let off = null
        let h = timers.timeout(() => {
            if (done) {
                return
            }
            done = true
            if (off) {
                off()
            }
            resolve(false)
        }, ms)
        off = onStopOf(signal, () => {
            if (done) {
                return
            }
            done = true
            timers.cancel(h)
            resolve(true)
        })
    })
}


//isStopped, signal是否已停止(讀取拋錯視為未停)
let isStopped = (signal) => {
    try {
        return signal !== null && signal !== undefined && typeof signal.stopped === 'function' && signal.stopped() === true
    }
    catch (err) {
        return false
    }
}


//onStopOf, 登記停止之回呼(signal無onStop者回傳null)
let onStopOf = (signal, cb) => {
    try {
        if (signal && typeof signal.onStop === 'function') {
            let off = signal.onStop(cb)
            return typeof off === 'function' ? off : null
        }
    }
    catch (err) {
        //登記失敗視為不可中斷
    }
    return null
}


export { realTimers, isTimers, takeTimers, waitFor, isStopped }

import { dropThenable, returnsThenable } from './thenable.mjs'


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


//SNAP_KEY, takeTimers之回傳(快照)之登記: globalThis[Symbol.for('w-dwdata-source.timers.v1')]為WeakSet, 本套件之各份副本共用(他份副本取之快照再傳入亦原樣回傳, 時基不分裂); 形狀為跨版本之契約, 改變時改用新鍵
let SNAP_KEY = Symbol.for('w-dwdata-source.timers.v1')


//snapshots, 取得快照之登記(無則建立)
let snapshots = () => {
    let s = globalThis[SNAP_KEY]
    if (!(s instanceof WeakSet)) {
        s = new WeakSet()
        globalThis[SNAP_KEY] = s
    }
    return s
}
snapshots().add(realTimers) //真時鐘亦登記: 他份副本之realTimers原樣回傳(時基'real')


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
 * 取timers之快照(內部使用)：未給(undefined或null)為realTimers；給了須合格，否則拋'invalid <label>: must be an object with functions now, mono, sleep, timeout and cancel'。now與mono須同步回傳數字：取快照時各呼叫一次，回傳Promise(或他種thenable)者拋'invalid <label>.<now或mono>: must be a function that returns a number, not a promise'。timeout之回傳原樣交回cancel、不解讀，timeout與cancel回傳之拒絕標記為已處理。快照之base為時基之識別(真時鐘為'real'，其他為呼叫端注入之物件本身)，供節制器分開不同時基之狀態；已取之快照原樣回傳(不再包一層，使同一注入物於多次呼叫、各層之請求端共用同一份節制與冷卻)。
 *
 * @function takeTimers
 * @param {*} t - 呼叫端給之timers(或本函數之回傳)
 * @param {String} label - 訊息之名稱(如'settings.timers')
 * @returns {Object} 回傳凍結之 { base, now, mono, sleep, timeout, cancel }
 */
let takeTimers = (t, label) => {
    if (t === undefined || t === null || t === realTimers) {
        return realTimers
    }
    if (typeof t === 'object' && snapshots().has(t)) {
        return t //已取之快照(含本套件他份副本所取者): 其base即原注入之物件
    }
    if (!isTimers(t)) {
        throw new Error(`invalid ${label}: must be an object with functions now, mono, sleep, timeout and cancel`)
    }
    for (let k of ['now', 'mono']) {
        if (returnsThenable(t, k)) {
            throw new Error(`invalid ${label}.${k}: must be a function that returns a number, not a promise`)
        }
    }
    let base = t
    try {
        if (t.base === 'real') {
            base = 'real' //同為真時鐘(如本套件未登記快照之舊版副本之realTimers)者共用狀態
        }
    }
    catch (err) {
        base = t
    }
    let timeout = t.timeout.bind(t)
    let cancel = t.cancel.bind(t)
    let snap = Object.freeze({
        base,
        now: t.now.bind(t),
        mono: t.mono.bind(t),
        sleep: t.sleep.bind(t),
        timeout: (fn, ms) => {
            let h = timeout(fn, ms)
            dropThenable(h)
            return h
        },
        cancel: (h) => {
            dropThenable(cancel(h))
        },
    })
    snapshots().add(snap)
    return snap
}


/**
 * 可被停止中斷之等待(內部使用)：等ms毫秒(經timers.timeout)，或signal停止時提早結束。signal為 { stopped(), onStop(cb) }(stopped須同步回傳布林值；onStop選用，回傳取消登記之函數或其Promise)；無onStop者不可中斷(仍於開始前檢查stopped)。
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


//isStopped, signal是否已停止(讀取拋錯視為未停). stopped()須同步回傳: 回傳thenable者各入口已以固定訊息拒絕(isAsyncSignal), 入口之後才回傳thenable者視為已停止(無從得知是否已停, 不再送出請求)
let isStopped = (signal) => {
    try {
        if (signal === null || signal === undefined || typeof signal.stopped !== 'function') {
            return false
        }
        let v = signal.stopped()
        return v === true || dropThenable(v)
    }
    catch (err) {
        return false
    }
}


//isAsyncSignal, signal.stopped()是否回傳thenable(供各入口於連網前拒絕; 無signal或無stopped者為false)
let isAsyncSignal = (signal) => returnsThenable(signal, 'stopped')


//callOff, 呼叫取消登記之函數; 其拋錯與非同步之拒絕皆忽略(取消失敗不影響等待之結束)
let callOff = (off) => {
    try {
        if (typeof off === 'function') {
            dropThenable(off())
        }
    }
    catch (err) {
        //取消登記之錯誤不影響等待
    }
}


//onStopOf, 登記停止之回呼; 回傳取消登記之函數, signal無onStop或登記失敗者回傳null. onStop回傳Promise者等待其結果為取消登記之函數(其拒絕視為無此函數)
let onStopOf = (signal, cb) => {
    try {
        if (signal && typeof signal.onStop === 'function') {
            let off = signal.onStop(cb)
            if (typeof off === 'function') {
                return () => callOff(off)
            }
            let pm = Promise.resolve(off).catch(() => null)
            return () => {
                pm.then(callOff)
            }
        }
    }
    catch (err) {
        //登記失敗視為不可中斷
    }
    return null
}


export { realTimers, isTimers, takeTimers, waitFor, isStopped, isAsyncSignal, onStopOf }

import { waitFor, isStopped, onStopOf } from './timers.mjs'


//gate, 請求之節制器(以鍵為單位; 設計報告X16): 同一行程內同鍵之任兩次送出(含重試)至少相隔「前後兩者之間隔之較大者」毫秒(起始到起始); 同鍵在途之請求數不超過上限(預設1, 即不重疊); 冷卻(停抓與Retry-After)記於節制器之blockedUntil, 行程內跨輪有效、到期解除
//狀態所在: globalThis[Symbol.for('w-dwdata-source.gate.v1')]為 { real: Map(鍵 → 狀態), weak: WeakMap(timers → Map(鍵 → 狀態)) }; 時基為真時鐘('real', 本套件之各份副本共用)或注入之timers物件本身(不同時基之狀態互不混用); 形狀為跨版本之契約, 改變時改用新鍵


let GATE_KEY = Symbol.for('w-dwdata-source.gate.v1')


//getRoot, 取得節制狀態之總表(無則建立): { real: Map(鍵 → 狀態), weak: WeakMap(注入之timers → Map) }; 注入之時基以WeakMap持有, 不因測試或各執行新建timers而累積
let getRoot = () => {
    let m = globalThis[GATE_KEY]
    if (m === null || typeof m !== 'object' || !(m.real instanceof Map) || !(m.weak instanceof WeakMap)) {
        m = { real: new Map(), weak: new WeakMap() }
        globalThis[GATE_KEY] = m
    }
    return m
}


//getState, 取得某時基某鍵之狀態(無則建立); ns為'k'(節制鍵)或's'(來源)
let getState = (base, ns, key) => {
    let root = getRoot()
    let m = null
    if (base === 'real') {
        m = root.real
    }
    else {
        m = root.weak.get(base)
        if (m === undefined) {
            m = new Map()
            root.weak.set(base, m)
        }
    }
    let id = `${ns}:${key}`
    let st = m.get(id)
    if (st === undefined) {
        st = { lastStart: -Infinity, lastGap: 0, inflight: new Set(), blockedUntil: -Infinity, waiters: [], chain: Promise.resolve() }
        m.set(id, st)
    }
    return st
}


//limitOf, 有效之在途上限: 呼叫者之上限與在途者各自之上限之最小者
let limitOf = (st, limit) => {
    let n = limit
    for (let e of st.inflight) {
        n = Math.min(n, e.limit)
    }
    return n
}


//waitRelease, 等到有在途者結束(或停止); resolve回傳是否被停止
let waitRelease = (st, signal) => {
    return new Promise((resolve) => {
        let done = false
        let off = null
        let wake = () => {
            if (done) {
                return
            }
            done = true
            if (off) {
                off()
            }
            resolve(false)
        }
        st.waiters.push(wake)
        off = onStopOf(signal, () => {
            if (done) {
                return
            }
            done = true
            resolve(true)
        })
    })
}


//notify, 開始等待前通知(o.onWait; 拋錯忽略)
let notify = (o, ms, reason) => {
    if (typeof o.onWait === 'function') {
        try {
            o.onWait(ms, reason)
        }
        catch (err) {
            //回調之錯誤不影響節制
        }
    }
}


/**
 * 取得對某鍵送出一個請求之許可(內部使用)：依序(同鍵之並行呼叫依呼叫之次序)等待——①冷卻(來源或鍵之blockedUntil)：剩餘不超過maxWaitBlocked者等待，超過者不等、回傳blocked；②在途數低於上限；③距同鍵上次送出已過max(本次gap, 上次gap)毫秒。等待期間(含排隊中，前面之呼叫者尚未取得許可者)signal停止即回傳stopped，不影響其他呼叫者之次序。取得者須於回應收完(或失敗)後呼叫release一次。
 *
 * @function acquire
 * @param {Object} timers - takeTimers之回傳
 * @param {String} key - 節制鍵
 * @param {String} source - 來源代號(來源層之冷卻)
 * @param {Object} o - { gap(毫秒), limit(在途上限), maxWaitBlocked(毫秒), signal, onWait(ms, reason)(開始等待前；reason為'cooldown'或'gap') }
 * @returns {Promise} resolve回傳 { kind: 'ok', waited, release } 或 { kind: 'blocked', remaining, scope } 或 { kind: 'stopped' }；waited為自輪到起至取得許可之毫秒數，未曾以onWait通知等待者(含只等待在途者結束者)為0
 */
let acquire = (timers, key, source, o) => {
    if (isStopped(o.signal)) {
        return Promise.resolve({ kind: 'stopped' })
    }
    let st = getState(timers.base, 'k', key)
    let ss = getState(timers.base, 's', source)
    let turn = false //已輪到(其後之停止由各等待處理)
    let quit = false //排隊中已停止(輪到時即讓過)
    let off = null
    let p = st.chain.then(async () => {
        turn = true
        if (off) {
            off()
        }
        if (quit) {
            return { kind: 'stopped' }
        }
        let noted = false //已通知開始等待(未通知者之waited為0: 取得許可本身之耗時不是等待)
        let note = (ms, reason) => {
            noted = true
            notify(o, ms, reason)
        }
        let t0 = timers.mono()
        while (true) {
            if (isStopped(o.signal)) {
                return { kind: 'stopped' }
            }
            let now = timers.mono()
            let scope = ss.blockedUntil > st.blockedUntil ? 'source' : 'key'
            let rem = Math.max(st.blockedUntil, ss.blockedUntil) - now
            if (rem > 0) {
                if (rem > o.maxWaitBlocked) {
                    return { kind: 'blocked', remaining: rem, scope }
                }
                note(rem, 'cooldown')
                if (await waitFor(timers, rem, o.signal)) {
                    return { kind: 'stopped' }
                }
                continue
            }
            if (st.inflight.size >= limitOf(st, o.limit)) {
                if (await waitRelease(st, o.signal)) {
                    return { kind: 'stopped' }
                }
                continue
            }
            let g = Math.max(o.gap, st.lastGap)
            let w = Math.min(st.lastStart + g - now, g)
            if (w > 0) {
                note(w, 'gap')
                if (await waitFor(timers, w, o.signal)) {
                    return { kind: 'stopped' }
                }
                continue //等待中可能被設冷卻或有他者送出, 重驗
            }
            break
        }
        let waited = noted ? Math.max(0, timers.mono() - t0) : 0
        st.lastStart = timers.mono()
        st.lastGap = o.gap
        let e = { limit: o.limit }
        st.inflight.add(e)
        let released = false
        let release = () => {
            if (released) {
                return
            }
            released = true
            st.inflight.delete(e)
            let ws = st.waiters.splice(0)
            for (let wake of ws) {
                wake()
            }
        }
        return { kind: 'ok', waited, release }
    })
    st.chain = p.then(() => {}, () => {})
    let pQuit = new Promise((resolve) => {
        off = onStopOf(o.signal, () => {
            if (turn) {
                return
            }
            quit = true
            resolve({ kind: 'stopped' })
        })
    })
    return off === null ? p : Promise.race([p, pQuit])
}


/**
 * 設冷卻(內部使用)：自現在(timers.mono)起ms毫秒內，該鍵(scope為'key')或該來源(scope為'source')之請求不送出；已有較晚之冷卻者不縮短。
 *
 * @function block
 * @param {Object} timers - takeTimers之回傳
 * @param {String} scope - 'key'或'source'
 * @param {String} id - 節制鍵或來源代號
 * @param {Number} ms - 冷卻毫秒數
 */
let block = (timers, scope, id, ms) => {
    let st = getState(timers.base, scope === 'source' ? 's' : 'k', id)
    st.blockedUntil = Math.max(st.blockedUntil, timers.mono() + ms)
}


/**
 * 重設全部之節制狀態(供測試；就地清空，本套件之各份副本皆見同一狀態)。不由套件入口匯出，測試經test/tools/resetGates.mjs取用。
 *
 * @function resetGates
 */
let resetGates = () => {
    let root = getRoot()
    root.real.clear()
    root.weak = new WeakMap()
}


export { GATE_KEY, acquire, block, resetGates }

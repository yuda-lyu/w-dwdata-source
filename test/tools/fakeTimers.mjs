//fakeTimers, 假時鐘(供本套件與使用端之測試; dspec〈計時器相關函數之觀察回調與測試〉P5): 計時器只在advance/advanceTo時觸發, 不真等; 防懸置之上限另用模組載入時保存之真實setTimeout
let realSetTimeout = setTimeout
let realClearTimeout = clearTimeout


/**
 * 建立假時鐘：now()為牆鐘(起點加已推進之毫秒)，mono()為已推進之毫秒；timeout(fn, ms)登記於ms後觸發(只在推進時觸發)；cancel(h)取消；sleep(ms)為timeout之Promise形；advance(ms)推進ms毫秒並依到期序觸發；advanceTo(t)推進至mono為t；pending()為尚未觸發之計時器數；delays為各timeout所登記之毫秒數(依登記序)。
 *
 * @param {Object} [o={}] - { now(起點之牆鐘毫秒，預設2026-01-01T00:00:00Z) }
 * @returns {Object} 回傳假時鐘
 */
let createFakeTimers = (o = {}) => {
    let wall0 = Number.isFinite(o.now) ? o.now : Date.parse('2026-01-01T00:00:00Z')
    let t = 0
    let seq = 0
    let list = []
    let delays = []
    let clock = {
        delays,
        now: () => wall0 + t,
        mono: () => t,
        timeout: (fn, ms) => {
            let id = ++seq
            let d = Number.isFinite(ms) && ms > 0 ? ms : 0
            delays.push(d)
            list.push({ id, due: t + d, fn })
            return id
        },
        cancel: (id) => {
            list = list.filter((e) => e.id !== id)
        },
        sleep: (ms) => new Promise((resolve) => {
            clock.timeout(resolve, ms)
        }),
        advanceTo: (target) => {
            while (true) {
                let next = null
                for (let e of list) {
                    if (e.due <= target && (next === null || e.due < next.due || (e.due === next.due && e.id < next.id))) {
                        next = e
                    }
                }
                if (next === null) {
                    break
                }
                list = list.filter((e) => e !== next)
                t = Math.max(t, next.due)
                next.fn()
            }
            t = Math.max(t, target)
        },
        advance: (ms) => {
            clock.advanceTo(t + ms)
        },
        pending: () => list.length,
    }
    return clock
}


/**
 * 以觀察回調之等待事件推進假時鐘(事件同步；不以延時)：回傳onTrace，收集事件於events，遇'wait'或'retry'事件(帶ms)即於微任務推進至該等待之到期時刻(並行之多個等待各推進至其到期，不重複累加)。
 *
 * @param {Object} clock - createFakeTimers之回傳
 * @param {Array} [events=[]] - 收集事件之陣列
 * @returns {Function} 回傳onTrace
 */
let traceAdvance = (clock, events = []) => {
    return (e) => {
        events.push(e)
        if ((e.type === 'wait' || e.type === 'retry') && Number.isFinite(e.ms)) {
            let due = clock.mono() + e.ms
            queueMicrotask(() => {
                clock.advanceTo(due)
            })
        }
    }
}


/**
 * 等到條件成立(以真實計時器輪詢；防懸置上限limitMs)：供等待事件陣列達到某數之類之同步點。
 *
 * @param {Function} cond - () => Boolean
 * @param {Number} [limitMs=10000] - 上限毫秒數(逾時reject)
 * @returns {Promise} resolve於條件成立
 */
let waitUntil = (cond, limitMs = 10000) => {
    return new Promise((resolve, reject) => {
        let t0 = Date.now()
        let tick = () => {
            let ok = false
            try {
                ok = cond()
            }
            catch (err) {
                ok = false
            }
            if (ok) {
                resolve()
                return
            }
            if (Date.now() - t0 > limitMs) {
                reject(new Error('waitUntil: limit exceeded'))
                return
            }
            realSetTimeout(tick, 1)
        }
        tick()
    })
}


export { createFakeTimers, traceAdvance, waitUntil, realSetTimeout, realClearTimeout }

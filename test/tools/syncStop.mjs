//syncStop, 同步任務之測試輔助(供本套件與使用端之測試): 於第n個syncDone之觀察回調內「同步地」stop()——以輪詢看到syncDone後才stop者, 其間計時器可起新一輪, 其請求與寫檔落入其後之測試(負載下現形)


/**
 * 建立「於第n個syncDone時停止」之觀察回調：把回傳之onTrace給createSync，再以bind(createSync之回傳)綁定；第n個syncDone之回調內即同步呼叫stop()(先於另轉之o.onTrace；其拋錯或拒絕不影響停止與done)，其後不再有輪次。done為Promise，resolve值為該syncDone事件；events收集全部事件(含stop前之syncRun、syncSkip與請求層之事件)；o.onTrace之回傳值原樣交回。
 *
 * @param {Integer} [n=1] - 第幾個syncDone時停止(正整數)
 * @param {Object} [o={}] - { onTrace(另轉呼叫之觀察回調；選用), events(收集事件之陣列；選用) }
 * @returns {Object} 回傳 { onTrace, bind(sc), done, events }
 * @example
 *
 * let st = stopAtSyncDone(2)
 * let sc = st.bind(createSync(runRound, { timeSyncInterval: 1000, label: 'demo', timers: clock, onTrace: st.onTrace }))
 * sc.run()
 * //…推進假時鐘…
 * let e = await st.done
 *
 */
let stopAtSyncDone = (n = 1, o = {}) => {
    if (!Number.isSafeInteger(n) || n < 1) {
        throw new Error('invalid n: must be a positive integer')
    }
    let events = Array.isArray(o.events) ? o.events : []
    let sc = null
    let count = 0
    let pendingStop = false
    let resolve = null
    let done = new Promise((_resolve) => {
        resolve = _resolve
    })
    let onTrace = (e) => {
        events.push(e)
        if (e && e.type === 'syncDone') {
            count++
            if (count === n) {
                if (sc !== null) {
                    sc.stop() //回調之內同步停止(先於另轉之回調, 其拋錯不致略過停止)
                }
                else {
                    pendingStop = true
                }
                resolve(e)
            }
        }
        if (typeof o.onTrace === 'function') {
            return o.onTrace(e) //回傳值交回getTrace(async之拒絕由其接住)
        }
        return undefined
    }
    let bind = (s) => {
        sc = s
        if (pendingStop) {
            sc.stop()
        }
        return s
    }
    return { onTrace, bind, done, events }
}


export { stopAtSyncDone }

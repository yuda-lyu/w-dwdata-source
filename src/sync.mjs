import getTrace from 'wsemi/src/getTrace.mjs'
import getDiagBriefErr from 'wsemi/src/getDiagBriefErr.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import { takeTimers } from './timers.mjs'
import { RE_ID } from './request.mjs'


//sync, 定時同步之任務: run先排好下一輪之計時器再立即執行一輪; 某輪未結束時到點之下一輪略過(不重入); 某輪失敗只印出(固定詞彙加錯誤之種類與代碼, 不含訊息原文); stop取消計時器並使進行中之輪於下一個單位前停止送出請求(重試等待中亦立即結束), 一輪開始前(syncRun之回調內, 或run後隨即)即stop者不執行該輪; stop後不再呼叫觀察回調(dspec〈計時器相關函數之觀察回調與測試〉§2); 計時器經注入之timers(設計報告X15)


/**
 * 建立定時同步之任務(工廠；設定不合即同步拋固定訊息)。runRound(signal)執行一輪並回傳Promise(resolve值之status與kind供syncDone事件)；signal為 { stopped(), onStop(cb), onTrace }：stopped()於stop後為true(其後再run亦不使舊輪恢復)，onStop(cb)登記stop時之回呼(回傳取消登記之函數)，onTrace為stop後即不再轉呼叫之觀察回調(未給onTrace時為null)。
 *
 * @function createSync
 * @param {Function} runRound - (signal) => Promise
 * @param {Object} s - 設定
 * @param {Integer} s.timeSyncInterval - 同步間隔毫秒數(1~2147483647之整數)
 * @param {String} s.label - 紀錄之固定詞彙(來源代號；英數與'.'、'-'、'_'，至多32字元；不得為使用者給之資料名稱，V20⑦)
 * @param {Object} [s.timers=realTimers] - 時鐘
 * @param {Function} [s.onTrace=null] - 觀察回調：'syncRun'(n)、'syncDone'(n、status、kind)、'syncSkip'(n：上一輪未結束而略過)
 * @returns {Object} 回傳 { run, stop }
 * @example
 *
 * import { createSync } from 'w-dwdata-source/src/WDwdataSource.mjs'
 *
 * let sc = createSync(async (signal) => ({ status: 'upToDate', kind: '' }), { timeSyncInterval: 60000, label: 'demo' })
 * sc.run()
 * sc.stop()
 *
 */
let createSync = (runRound, s) => {
    if (typeof runRound !== 'function') {
        throw new Error('invalid runRound: must be a function')
    }
    if (!isPlainObj(s)) {
        throw new Error('invalid s: must be a readable object')
    }
    let interval = s.timeSyncInterval
    if (!Number.isSafeInteger(interval) || interval < 1 || interval > 2147483647) {
        throw new Error('invalid s.timeSyncInterval: must be an integer from 1 to 2147483647')
    }
    let label = s.label
    if (typeof label !== 'string' || !RE_ID.test(label)) {
        throw new Error('invalid s.label: must be a string of 1 to 32 characters among letters, digits, \'.\', \'-\' and \'_\'')
    }
    let onTrace = s.onTrace
    if (onTrace === undefined) {
        onTrace = null
    }
    if (onTrace !== null && typeof onTrace !== 'function') {
        throw new Error('invalid s.onTrace: must be a function')
    }
    let timers = takeTimers(s.timers, 's.timers')
    let h = null
    let busy = false
    let gen = 0 //每次stop遞增; 各輪記住開始時之gen, 不同即視為已停
    let running = false
    let n = 0
    let stopCbs = new Set()

    //guardOf, 只在gen未變時轉呼叫觀察回調
    let guardOf = (g) => {
        if (onTrace === null) {
            return null
        }
        return (e) => {
            if (g === gen) {
                return onTrace(e) //交回回傳值, 使wsemi之getTrace得以接住async回調之rejection
            }
            return undefined
        }
    }

    let core = () => {
        if (!running) {
            return
        }
        let g = gen
        let trace = getTrace({ onTrace: guardOf(g) })
        if (busy) {
            if (trace) {
                trace('syncSkip', { n })
            }
            return
        }
        busy = true
        n++
        let k = n
        if (trace) {
            trace('syncRun', { n: k })
        }
        let signal = Object.freeze({
            stopped: () => g !== gen,
            onStop: (cb) => {
                if (typeof cb !== 'function') {
                    return () => {}
                }
                if (g !== gen) {
                    cb()
                    return () => {}
                }
                let e = { g, cb }
                stopCbs.add(e)
                return () => {
                    stopCbs.delete(e)
                }
            },
            onTrace: guardOf(g),
        })
        Promise.resolve()
            .then(() => (g === gen ? runRound(signal) : undefined)) //開始前已停止者不執行
            .then((res) => {
                if (trace) {
                    let st = isPlainObj(res) && typeof res.status === 'string' ? res.status : ''
                    let kd = isPlainObj(res) && typeof res.kind === 'string' ? res.kind : ''
                    trace('syncDone', { n: k, status: st, kind: kd })
                }
            })
            .catch((err) => {
                console.log(`can not sync ${label} ${getDiagBriefErr(err, { format: 'text', nested: ['cause'] })}`)
                if (trace) {
                    trace('syncDone', { n: k, status: 'error', kind: '' })
                }
            })
            .finally(() => {
                busy = false
            })
    }

    let schedule = () => {
        h = timers.timeout(() => {
            if (!running) {
                return
            }
            schedule()
            core()
        }, interval)
    }

    let run = () => {
        if (h !== null) {
            timers.cancel(h)
        }
        running = true
        schedule()
        core()
    }

    let stop = () => {
        running = false
        gen++
        if (h !== null) {
            timers.cancel(h)
            h = null
        }
        let cbs = [...stopCbs]
        stopCbs.clear()
        for (let e of cbs) {
            try {
                e.cb()
            }
            catch (err) {
                //回呼之錯誤不影響stop
            }
        }
    }

    return { run, stop }
}


export { createSync }
export default createSync

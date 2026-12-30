import getTrace from 'wsemi/src/getTrace.mjs'
import getDiagBriefErr from 'wsemi/src/getDiagBriefErr.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import { takeTimers } from './timers.mjs'
import { dropThenable } from './thenable.mjs'
import { RE_ID } from './request.mjs'


//sync, 定時同步之任務: run先排好下一輪之計時器再立即執行一輪; 某輪未結束時到點之下一輪略過(不重入); 某輪失敗只印出(固定詞彙加錯誤之種類與代碼, 不含訊息原文); stop取消計時器並使進行中之輪於下一個單位前停止送出請求(重試等待中亦立即結束), 一輪開始前(syncRun之回調內, 或run後隨即)即stop者不執行該輪; 任何時刻至多一輪: stop後而舊輪未結束時run者, 舊輪結束後立即開新輪(其間又stop者不開); 進行中之標記於syncDone之前放開, 故於其回調內run者立即開新輪; stop後不再呼叫觀察回調(dspec〈計時器相關函數之觀察回調與測試〉§2); 計時器經注入之timers(設計報告X15)


//callStop, 呼叫以onStop登記之回呼(stop時, 與停止後才登記者共用): 同步拋錯與非同步之拒絕皆不影響stop與該輪
let callStop = (cb) => {
    try {
        dropThenable(cb())
    }
    catch (err) {
        //不影響
    }
}


/**
 * 建立定時同步之任務(工廠；設定不合即同步拋固定訊息)。runRound(signal)執行一輪並回傳Promise(resolve值之status與kind供syncDone事件)；signal為 { stopped(), onStop(cb), onTrace }：stopped()於stop後為true(其後再run亦不使舊輪恢復)，onStop(cb)登記stop時之回呼(回傳取消登記之函數；停止後才登記者立即呼叫；cb之拋錯與非同步之拒絕不影響stop與該輪)，onTrace為stop後即不再轉呼叫之觀察回調(未給onTrace時為null)。於runRound內把signal傳給runSave、runDownload者，二者之觀察回調以signal.onTrace為準而不用執行參數之onTrace，故要觀察各輪之存檔或下載者，s.onTrace須一併給。
 * run：重新起算間隔並立即執行一輪。未曾stop而有進行中之輪者不另開，只重新起算間隔並送syncSkip；進行中之輪已由stop停止而尚未結束者，待其結束(含失敗)後立即開新輪而不等整個間隔，間隔自新輪開始起算，其間多次run只開一次、又stop者不開(待開期間不因run送syncSkip)。於syncDone之回調內呼叫run者立即開新輪。任何時刻至多一輪。
 *
 * @function createSync
 * @param {Function} runRound - (signal) => Promise
 * @param {Object} s - 設定
 * @param {Integer} s.timeSyncInterval - 同步間隔毫秒數(1~2147483647之整數)
 * @param {String} s.label - 紀錄之固定詞彙(來源代號；英數與'.'、'-'、'_'，至多32字元；不得為使用者給之資料名稱，V20⑦)
 * @param {Object} [s.timers=realTimers] - 時鐘
 * @param {Function} [s.onTrace=null] - 觀察回調：'syncRun'(n)、'syncDone'(n、status、kind)、'syncSkip'(n：上一輪未結束而略過)；各輪把signal傳給runSave、runDownload者，其事件亦由此送出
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
    let rd = getOptReader('w-dwdata-source createSync', s, { name: 's', nested: true })
    let interval = rd.strictRaw('timeSyncInterval')
    if (!Number.isSafeInteger(interval) || interval < 1 || interval > 2147483647) {
        throw new Error('invalid s.timeSyncInterval: must be an integer from 1 to 2147483647')
    }
    let label = rd.strictRaw('label')
    if (typeof label !== 'string' || !RE_ID.test(label)) {
        throw new Error('invalid s.label: must be a string of 1 to 32 characters among letters, digits, \'.\', \'-\' and \'_\'')
    }
    let onTrace = rd.strict('onTrace', null, (v) => typeof v === 'function', 'a function')
    let timers = takeTimers(rd.strictRaw('timers'), 's.timers')
    let h = null
    let busy = false
    let genBusy = 0 //進行中之輪開始時之gen
    let again = false //待開: 進行中之輪已停而未結束時呼叫了run, 該輪結束後即開新輪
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
        genBusy = g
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
                    callStop(cb) //已停止後才登記者立即呼叫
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
        let r = { status: 'error', kind: '' }
        Promise.resolve()
            .then(() => (g === gen ? runRound(signal) : undefined)) //開始前已停止者不執行
            .then((res) => {
                let status = isPlainObj(res) && typeof res.status === 'string' ? res.status : ''
                let kind = isPlainObj(res) && typeof res.kind === 'string' ? res.kind : ''
                r = { status, kind }
            })
            .catch((err) => {
                console.log(`can not sync ${label} ${getDiagBriefErr(err, { format: 'text', nested: ['cause'] })}`)
            })
            .finally(() => {
                busy = false //放開只在此一處, 且先於syncDone: 於其回調內呼叫run者立即開新輪, 其後本輪不再放開(新輪可能已在進行)
                if (trace) {
                    trace('syncDone', { n: k, ...r })
                }
                if (again && !busy) { //busy: 於syncDone之回調內已開新輪, 該輪又停而再run者, 待該輪結束
                    again = false
                    arm()
                    core()
                }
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

    //arm, 自現在重新起算間隔
    let arm = () => {
        if (h !== null) {
            timers.cancel(h)
        }
        schedule()
    }

    let run = () => {
        running = true
        arm()
        if (busy && genBusy !== gen) {
            again = true //進行中之輪已停: 待其結束後開始(不並行; 不是略過, 故不送syncSkip); 多次呼叫只開一次
            return
        }
        core()
    }

    let stop = () => {
        running = false
        again = false
        gen++
        if (h !== null) {
            timers.cancel(h)
            h = null
        }
        let cbs = [...stopCbs]
        stopCbs.clear()
        for (let e of cbs) {
            callStop(e.cb)
        }
    }

    return { run, stop }
}


export { createSync }
export default createSync

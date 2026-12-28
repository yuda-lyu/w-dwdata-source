import { createFakeTimers } from './fakeTimers.mjs'


//syncSchedule, 同步任務之隨機排程檢查(供本套件之測試): 以種子產生run、stop、觀察回調內之run與stop、輪之快慢與成敗、時鐘推進之交錯, 並以獨立之模型(不取自實作)推算各時刻應有之狀態, 回傳不符之處


//createRand, 固定種子之亂數(mulberry32; 0以上、1以下)
let createRand = (seed) => {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6D2B79F5) >>> 0
        let t = a
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}


//flush, 等微任務與setImmediate清空(只供同一行程內之Promise鏈走完; 不等計時器)
let flush = async () => {
    for (let i = 0; i < 3; i++) {
        await new Promise((resolve) => setImmediate(resolve))
    }
}


/**
 * 以一個種子跑一段隨機排程並檢查(帳本SRC-SYNC-1)：任何時刻至多一輪；停止後不執行輪次、不呼叫觀察回調；run之後必有一輪於舊輪(已停而未結束者)結束後開始，且多次run只開一次、其間又stop者不開；未曾stop而於進行中run者只送syncSkip；syncDone之回調內run者立即開新輪；到點之輪距最近一次起算恰為間隔之整數倍。
 *
 * @async
 * @function checkSchedule
 * @param {Function} createSync - 受測之工廠
 * @param {Integer} seed - 種子
 * @param {Integer} [nStep=40] - 步數
 * @returns {Promise} resolve回傳 { errs(不符處之陣列), starts(開始之輪數), acts(各操作之次數) }
 */
let checkSchedule = async (createSync, seed, nStep = 40) => {
    let rnd = createRand(seed)
    let clock = createFakeTimers()
    let interval = 1000
    let errs = []
    let acts = {}
    let step = 0
    let bad = (s) => errs.push(`seed ${seed} step ${step}: ${s}`)
    let count = (k) => {
        acts[k] = (acts[k] || 0) + 1
    }
    let wanted = false //最後之操作為run
    let owed = false //應於舊輪結束後開始一輪(run於舊輪已停而未結束時呼叫)
    let live = null //進行中之輪 { stopped, called, settled, settle }
    let ticking = false
    let calling = false //run之呼叫中
    let armedAt = 0 //最近一次起算間隔之時刻
    let cur = 0
    let starts = 0
    let nSkip = 0
    let depth = 0
    let sc = null
    let isOver = (l) => l === null || l.settled || (l.stopped && !l.called)

    let doRun = () => {
        count('run')
        let s0 = starts
        let k0 = nSkip
        let mode = 'open'
        if (live !== null) {
            mode = live.stopped ? 'owe' : 'skip'
        }
        wanted = true
        owed = owed || mode === 'owe'
        armedAt = clock.mono()
        calling = mode === 'open'
        depth++
        sc.run()
        depth--
        calling = false
        if (mode === 'open' && starts === s0) {
            bad('run而無進行中之輪, 未立即開始')
        }
        if (mode === 'owe' && nSkip !== k0) {
            bad('待舊輪結束後開始者不應送syncSkip')
        }
        if (mode === 'skip' && (nSkip !== k0 + 1 || starts !== s0)) {
            bad('進行中(未停)而run者應只送一次syncSkip')
        }
    }
    let doStop = () => {
        count('stop')
        wanted = false
        owed = false
        if (live !== null) {
            live.stopped = true
        }
        sc.stop()
    }
    let act = () => {
        //觀察回調內之操作(至多兩層, 避免無窮遞迴)
        if (depth > 1 || rnd() > 0.3) {
            return
        }
        count('inCallback')
        let r = rnd()
        if (r < 0.35) {
            doRun()
        }
        else if (r < 0.65) {
            doStop()
        }
        else if (r < 0.9) {
            doStop()
            doRun()
        }
        else {
            doRun()
            doStop()
        }
    }
    let onTrace = (e) => {
        if (!wanted) {
            bad(`停止後仍呼叫觀察回調(${e.type})`)
        }
        if (e.type === 'syncRun') {
            if (!isOver(live)) {
                bad('前一輪未結束即開始新一輪')
            }
            if (!owed && !ticking && !calling) {
                bad('無由開始之輪')
            }
            if (ticking && !owed && (clock.mono() - armedAt) % interval !== 0) {
                bad('到點之輪不在間隔之整數倍')
            }
            if (owed) {
                armedAt = clock.mono()
            }
            owed = false
            calling = false
            starts++
            live = { stopped: false, called: false, settled: false, settle: null }
            act()
        }
        else if (e.type === 'syncSkip') {
            nSkip++
            if (live === null) {
                bad('無進行中之輪而送syncSkip')
            }
        }
        else if (e.type === 'syncDone') {
            if (live === null || !live.settled || live.stopped) {
                bad('syncDone與進行中之輪不符')
            }
            live = null
            act()
        }
    }
    let runRound = (signal) => {
        let l = live
        if (l === null || l.stopped || !wanted) {
            bad('停止後仍執行輪次')
            return Promise.resolve({ status: 'upToDate', kind: '' })
        }
        l.called = true
        cur++
        if (cur > 1) {
            bad('兩輪並行')
        }
        let fail = rnd() < 0.3
        return new Promise((resolve, reject) => {
            let settle = () => {
                if (l.settled) {
                    return
                }
                if (signal.stopped() !== l.stopped) {
                    bad('signal.stopped()與停止之狀態不符')
                }
                l.settled = true
                cur--
                if (fail) {
                    reject(new Error('x'))
                }
                else {
                    resolve({ status: 'upToDate', kind: '' })
                }
            }
            l.settle = settle
            if (rnd() < 0.3) {
                settle() //快輪: 立即結束
            }
        })
    }
    let check = () => {
        if (live !== null && isOver(live)) {
            live = null //已停之輪結束者無syncDone
        }
        if (owed && live === null) {
            bad('舊輪已結束而run之後無新一輪')
            owed = false
        }
    }

    sc = createSync(runRound, { timeSyncInterval: interval, label: 'demo', timers: clock, onTrace })
    for (step = 1; step <= nStep; step++) {
        let r = rnd()
        if (r < 0.25) {
            doRun()
        }
        else if (r < 0.45) {
            doStop()
        }
        else if (r < 0.7) {
            count('settle')
            if (live !== null && live.settle !== null) {
                live.settle()
            }
        }
        else {
            count('advance')
            ticking = true
            clock.advance([1, 499, 1000, 2500][Math.floor(rnd() * 4)])
            ticking = false
        }
        if (rnd() < 0.7) {
            await flush() //其餘者不等, 使操作落在同一個同步段內
            check()
        }
        else if (live !== null && live.settled) {
            await flush() //已結束而未送syncDone之間, 模型無從得知實作是否已放開, 故清空後才續
            check()
        }
    }
    doStop()
    if (live !== null && live.settle !== null) {
        live.settle()
    }
    await flush()
    check()
    if (clock.pending() !== 0) {
        bad('停止後仍有計時器')
    }
    return { errs, starts, acts }
}


export { checkSchedule, createRand }

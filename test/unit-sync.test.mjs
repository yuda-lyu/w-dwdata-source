import assert from 'assert'
import { createSync } from '../src/WDwdataSource.mjs'
import { createFakeTimers, waitUntil } from './tools/fakeTimers.mjs'
import { stopAtSyncDone } from './tools/syncStop.mjs'


//規格: sgud/rule/rulebook.md 之 SRC-SYNC-1(run先排下一輪再立即執行一輪; 未結束之輪到點略過〔syncSkip〕; 失敗只印固定詞彙; stop後不再呼叫觀察回調、onStop回呼使進行中之輪立即停止等待; 計時器經注入之timers〔X15〕)
//以假時鐘推進與事件同步(取代底稿之30毫秒否定窗; 設計報告§7.6、R28)


describe('unit-sync', function() {

    it('run立即執行一輪; 推進一個間隔再執行一輪; syncDone帶status與kind(不帶路徑); 於第2個syncDone之回調內同步停止(stopAtSyncDone)', async function() {
        let clock = createFakeTimers()
        let st = stopAtSyncDone(2)
        let ev = st.events
        let sc = st.bind(createSync(async () => ({ status: 'saved', kind: '', fd: 'C:/secret' }), { timeSyncInterval: 60000, label: 'demo', timers: clock, onTrace: st.onTrace }))
        sc.run()
        await waitUntil(() => ev.filter((e) => e.type === 'syncDone').length === 1)
        assert.deepStrictEqual(ev.map((e) => ({ ...e })), [{ type: 'syncRun', n: 1 }, { type: 'syncDone', n: 1, status: 'saved', kind: '' }])
        assert.ok(Object.isFrozen(ev[1]))
        clock.advance(59999)
        assert.strictEqual(ev.length, 2) //未到間隔(以假時鐘斷言, 不以真實之否定窗)
        clock.advance(1)
        let done = await st.done
        assert.strictEqual(done.n, 2)
        assert.strictEqual(ev[2].type, 'syncRun')
        assert.strictEqual(ev[2].n, 2)
        assert.strictEqual(clock.pending(), 0, 'stop已於回調內完成: 無下一輪之計時器')
        clock.advance(600000)
        assert.strictEqual(ev.length, 4, 'stop後不再有輪次與事件')
    })

    it('stopAtSyncDone: 第n個syncDone之前bind者亦生效; n須為正整數', async function() {
        let clock = createFakeTimers()
        let st = stopAtSyncDone(1)
        let sc = createSync(async () => ({ status: 'upToDate', kind: '' }), { timeSyncInterval: 1000, label: 'demo', timers: clock, onTrace: st.onTrace })
        sc.run()
        st.bind(sc)
        await st.done
        assert.strictEqual(clock.pending(), 0)
        assert.throws(() => stopAtSyncDone(0), /^Error: invalid n: must be a positive integer$/)
    })

    it('stopAtSyncDone: 停止於回調返回前同步完成(不延後至微任務); 另轉之回調拋錯亦已停止且done照結; 另轉回調之回傳值原樣交回', async function() {
        let calls = []
        let fake = { stop: () => calls.push('stop') }
        let st = stopAtSyncDone(2, {
            onTrace: (e) => {
                calls.push(`cb:${e.type}`)
                if (e.type === 'syncDone' && calls.filter((x) => x === 'cb:syncDone').length === 2) {
                    throw new Error('x')
                }
                return 'rv'
            }
        })
        st.bind(fake)
        assert.strictEqual(st.onTrace({ type: 'syncRun' }), 'rv')
        st.onTrace({ type: 'syncDone' })
        assert.deepStrictEqual(calls, ['cb:syncRun', 'cb:syncDone'], '第1個不停')
        assert.throws(() => st.onTrace({ type: 'syncDone' }), /^Error: x$/)
        assert.deepStrictEqual(calls.slice(2), ['stop', 'cb:syncDone'], '回調返回前已停止(先於另轉之回調)')
        let e = await st.done
        assert.strictEqual(e.type, 'syncDone')
    })

    it('上一輪未結束時到點之輪略過(syncSkip), 不重入', async function() {
        let clock = createFakeTimers()
        let ev = []
        let release = null
        let calls = 0
        let sc = createSync(() => {
            calls++
            return new Promise((resolve) => {
                release = () => resolve({ status: 'upToDate', kind: '' })
            })
        }, { timeSyncInterval: 1000, label: 'demo', timers: clock, onTrace: (e) => ev.push(e) })
        sc.run()
        await waitUntil(() => release !== null)
        clock.advance(1000)
        assert.deepStrictEqual(ev.map((e) => e.type), ['syncRun', 'syncSkip'])
        assert.strictEqual(calls, 1)
        release()
        await waitUntil(() => ev.some((e) => e.type === 'syncDone'))
        sc.stop()
    })

    it('stop: signal.stopped()為true、onStop回呼被呼叫、其後不再呼叫觀察回調與不再排下一輪', async function() {
        let clock = createFakeTimers()
        let ev = []
        let sig = null
        let stopCalled = 0
        let release = null
        let sc = createSync((signal) => {
            sig = signal
            signal.onStop(() => {
                stopCalled++
            })
            return new Promise((resolve) => {
                release = () => resolve({ status: 'saved', kind: '' }) //進行中之輪於stop後才結束
            })
        }, { timeSyncInterval: 1000, label: 'demo', timers: clock, onTrace: (e) => ev.push(e) })
        sc.run()
        await waitUntil(() => sig !== null)
        assert.strictEqual(sig.stopped(), false)
        sc.stop()
        assert.strictEqual(sig.stopped(), true)
        assert.strictEqual(stopCalled, 1)
        release()
        await new Promise((resolve) => setImmediate(resolve))
        await new Promise((resolve) => setImmediate(resolve))
        assert.deepStrictEqual(ev.map((e) => e.type), ['syncRun']) //stop後之syncDone不呼叫
        assert.strictEqual(clock.pending(), 0)
        clock.advance(5000)
        assert.strictEqual(ev.length, 1)
        let late = 0
        sig.onStop(() => {
            late++
        })
        assert.strictEqual(late, 1) //已停者登記即呼叫
    })

    it('某輪失敗只印固定詞彙(錯誤之種類與代碼, 不含訊息原文與資料名稱), syncDone之status為error', async function() {
        let clock = createFakeTimers()
        let st = stopAtSyncDone(1)
        let ev = st.events
        let logs = []
        let orig = console.log
        console.log = (...a) => logs.push(a.join(' '))
        try {
            let sc = st.bind(createSync(async () => {
                throw Object.assign(new Error('secret-name C:/x/y'), { code: 'EACCES' })
            }, { timeSyncInterval: 1000, label: 'demo', timers: clock, onTrace: st.onTrace }))
            sc.run()
            await st.done
        }
        finally {
            console.log = orig
        }
        assert.deepStrictEqual({ ...ev[1] }, { type: 'syncDone', n: 1, status: 'error', kind: '' })
        assert.strictEqual(logs.length, 1)
        assert.ok(logs[0].startsWith('can not sync demo '))
        assert.ok(!logs[0].includes('secret-name') && !logs[0].includes('C:/x'))
    })

    it('async之觀察回調reject不成為未處理之拒絕(交回回傳值予getTrace)', async function() {
        let got = []
        let h = (e) => got.push(e)
        process.on('unhandledRejection', h)
        try {
            let clock = createFakeTimers()
            let done = false
            let onTrace = async (e) => {
                if (e.type === 'syncDone') {
                    done = true
                }
                throw new Error('x')
            }
            let sc = createSync(async () => ({ status: 'saved', kind: '' }), { timeSyncInterval: 1000, label: 'demo', timers: clock, onTrace })
            sc.run()
            await waitUntil(() => done)
            await new Promise((resolve) => setImmediate(resolve))
            await new Promise((resolve) => setImmediate(resolve))
            sc.stop()
        }
        finally {
            process.off('unhandledRejection', h)
        }
        assert.strictEqual(new Set(got).size, 0)
    })

    it('設定不合即同步拋(工廠類); label不得含非代號之字元(不得放資料名稱)', function() {
        let f = async () => ({})
        assert.throws(() => createSync(null, { timeSyncInterval: 1, label: 'a' }), /^Error: invalid runRound: must be a function$/)
        assert.throws(() => createSync(f, { timeSyncInterval: 0, label: 'a' }), /^Error: invalid s\.timeSyncInterval: must be an integer from 1 to 2147483647$/)
        assert.throws(() => createSync(f, { timeSyncInterval: 2147483648, label: 'a' }), /^Error: invalid s\.timeSyncInterval/)
        assert.throws(() => createSync(f, { timeSyncInterval: 1, label: 'my data/x' }), /^Error: invalid s\.label/)
        assert.throws(() => createSync(f, { timeSyncInterval: 1, label: 'a', timers: { now: 1 } }), /^Error: invalid s\.timers/)
        assert.throws(() => createSync(f, { timeSyncInterval: 1, label: 'a', onTrace: 5 }), /^Error: invalid s\.onTrace: must be a function$/)
    })

    it('一輪開始前即停止者(syncRun之觀察回調內, 或run後隨即)不呼叫runRound; 其後再run照常執行', async function() {
        let tick = () => new Promise((resolve) => setImmediate(resolve))
        for (let how of ['syncRun', 'afterRun']) {
            let clock = createFakeTimers()
            let ev = []
            let rounds = []
            let stopIn = how === 'syncRun'
            let sc = createSync(async (signal) => {
                rounds.push(signal.stopped())
                return { status: 'saved', kind: '' }
            }, {
                timeSyncInterval: 1000,
                label: 'demo',
                timers: clock,
                onTrace: (e) => {
                    ev.push(e.type)
                    if (stopIn && e.type === 'syncRun') {
                        sc.stop()
                    }
                },
            })
            sc.run()
            if (how === 'afterRun') {
                sc.stop()
            }
            await tick()
            assert.deepStrictEqual(rounds, [], how)
            assert.deepStrictEqual(ev, ['syncRun'], how)
            assert.strictEqual(clock.pending(), 0)
            stopIn = false
            sc.run()
            await waitUntil(() => ev.includes('syncDone'))
            assert.deepStrictEqual(rounds, [false], '其後再run: 不視為上一輪未結束')
            assert.deepStrictEqual(ev, ['syncRun', 'syncRun', 'syncDone'])
            sc.stop()
        }
    })

    it('選填之timers為null者視為未給; label與onTrace只讀一次', function() {
        let sc = createSync(async () => ({}), { timeSyncInterval: 60000, label: 'demo', timers: null, onTrace: null })
        sc.stop()
        let reads = { label: 0, onTrace: 0 }
        let s = { timeSyncInterval: 60000 }
        Object.defineProperty(s, 'label', {
            enumerable: true,
            get: () => {
                reads.label++
                return reads.label === 1 ? 'demo' : 'my data/x'
            }
        })
        Object.defineProperty(s, 'onTrace', {
            enumerable: true,
            get: () => {
                reads.onTrace++
                return reads.onTrace === 1 ? null : 5
            }
        })
        createSync(async () => ({}), s).stop()
        assert.deepStrictEqual(reads, { label: 1, onTrace: 1 })
    })

})

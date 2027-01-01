import assert from 'assert'
import { createSync } from '../src/WDwdataSource.mjs'
import { createFakeTimers, waitUntil } from './tools/fakeTimers.mjs'
import { stopAtSyncDone } from './tools/syncStop.mjs'
import { checkSchedule } from './tools/syncSchedule.mjs'


//規格: sgud/rule/rulebook_request.md 之 SRC-SYNC-1(run先排下一輪再立即執行一輪; 未結束之輪到點略過〔syncSkip〕; 失敗只印固定詞彙; stop後不再呼叫觀察回調、onStop回呼使進行中之輪立即停止等待; 計時器經注入之timers〔X15〕)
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

    //heldRounds, 各輪由測試放行之同步任務: rel為各輪之放行函數(依開始序), max為同時進行之最多輪數; fail為true者以拋錯結束
    let heldRounds = (o = {}) => {
        let st = { clock: createFakeTimers(), ev: [], rel: [], cur: 0, max: 0, sc: null }
        let runRound = async () => {
            st.cur++
            st.max = Math.max(st.max, st.cur)
            let fail = await new Promise((resolve) => st.rel.push(resolve))
            st.cur--
            if (fail === true) {
                throw new Error('x')
            }
            return { status: 'upToDate', kind: '' }
        }
        let onTrace = (e) => {
            st.ev.push(`${e.type}${e.n}`)
            if (o.onTrace) {
                o.onTrace(e, st)
            }
        }
        st.sc = createSync(runRound, { timeSyncInterval: 1000, label: 'demo', timers: st.clock, onTrace })
        return st
    }
    let ticks = async () => {
        for (let i = 0; i < 4; i++) {
            await new Promise((resolve) => setImmediate(resolve))
        }
    }
    let muted = async (fn) => {
        let orig = console.log
        console.log = () => {}
        try {
            return await fn()
        }
        finally {
            console.log = orig
        }
    }

    it('於syncDone之觀察回調內run者立即執行新一輪(成功與拋錯皆然); 舊輪其後不再放開: 新一輪進行中到點者照舊略過', async function() {
        for (let fail of [false, true]) {
            await muted(async () => {
                let st = heldRounds({
                    onTrace: (e, s) => {
                        if (e.type === 'syncDone' && e.n === 1) {
                            s.sc.run()
                        }
                    }
                })
                st.sc.run()
                await ticks()
                st.rel[0](fail)
                await ticks()
                assert.deepStrictEqual(st.ev, ['syncRun1', 'syncDone1', 'syncRun2'], `拋錯${fail}`)
                assert.strictEqual(st.rel.length, 2, '新一輪已執行(未推進時鐘)')
                st.clock.advance(1000)
                await ticks()
                assert.deepStrictEqual(st.ev.slice(3), ['syncSkip2'], '新一輪進行中: 到點略過(舊輪未再放開)')
                assert.deepStrictEqual([st.rel.length, st.max], [2, 1])
                st.sc.stop()
                st.rel[1]()
                await ticks()
            })
        }
    })

    it('stop之後、舊輪未結束時再run: 舊輪結束(含拋錯)後立即開新輪, 不等間隔、不並行; 多次run只開一次; 間隔自新輪開始起算', async function() {
        for (let fail of [false, true]) {
            await muted(async () => {
                let st = heldRounds()
                st.sc.run()
                await ticks()
                st.sc.stop()
                st.sc.run()
                st.sc.run()
                st.clock.advance(400)
                await ticks()
                assert.deepStrictEqual([st.ev, st.rel.length], [['syncRun1'], 1], '舊輪未結束: 不開新輪, 亦非略過(不送syncSkip)')
                st.rel[0](fail)
                await ticks()
                assert.deepStrictEqual([st.ev, st.rel.length, st.max], [['syncRun1', 'syncRun2'], 2, 1], '舊輪結束即開一輪(停止之舊輪無syncDone)')
                st.rel[1]()
                await ticks()
                assert.deepStrictEqual(st.ev.slice(2), ['syncDone2'], '只開一次')
                st.clock.advance(999)
                await ticks()
                assert.strictEqual(st.rel.length, 2, '間隔自新輪開始起算')
                st.clock.advance(1)
                await ticks()
                assert.strictEqual(st.rel.length, 3)
                assert.strictEqual(st.clock.pending(), 1, '只有一個下一輪之計時器')
                st.sc.stop()
                st.rel[2]()
                await ticks()
                assert.strictEqual(st.clock.pending(), 0)
            })
        }
    })

    it('stop之後再run、其間又stop者: 舊輪結束後不開新輪; 待開期間到點者只送syncSkip而不並行', async function() {
        let st = heldRounds()
        st.sc.run()
        await ticks()
        st.sc.stop()
        st.sc.run()
        st.clock.advance(1000)
        await ticks()
        assert.deepStrictEqual([st.ev, st.rel.length], [['syncRun1', 'syncSkip1'], 1])
        st.sc.stop()
        st.rel[0]()
        await ticks()
        assert.deepStrictEqual([st.ev, st.rel.length, st.clock.pending()], [['syncRun1', 'syncSkip1'], 1, 0])
        st.sc.run()
        await ticks()
        assert.strictEqual(st.rel.length, 2, '其後再run照常立即執行')
        st.sc.stop()
        st.rel[1]()
        await ticks()
    })

    it('未曾stop而於進行中run者照舊: 送一次syncSkip並重新起算間隔, 該輪結束後不另開', async function() {
        //守既有行為
        let st = heldRounds()
        st.sc.run()
        await ticks()
        st.clock.advance(600)
        st.sc.run()
        assert.deepStrictEqual(st.ev, ['syncRun1', 'syncSkip1'])
        st.rel[0]()
        await ticks()
        assert.deepStrictEqual([st.ev.slice(2), st.rel.length], [['syncDone1'], 1])
        st.clock.advance(999)
        await ticks()
        assert.strictEqual(st.rel.length, 1, '間隔自第2次run起算')
        st.clock.advance(1)
        await ticks()
        assert.strictEqual(st.rel.length, 2)
        st.sc.stop()
        st.rel[1]()
        await ticks()
    })

    it('syncDone之status與kind取自該輪之回傳: 非一般物件、或二者非字串者為空字串, 皆不當成該輪失敗', async function() {
        //規格: SRC-SYNC-1
        let clock = createFakeTimers()
        let outs = [undefined, null, 'x', { status: 1, kind: 2 }, { status: 'saved' }, { kind: 'k' }, { status: 'failed', kind: 'network' }]
        let got = []
        let logs = []
        let i = 0
        let sc = createSync(async () => outs[i++], {
            timeSyncInterval: 1000,
            label: 'demo',
            timers: clock,
            onTrace: (e) => {
                if (e.type === 'syncDone') {
                    got.push([e.status, e.kind])
                }
            },
        })
        let origLog = console.log
        console.log = (...x) => logs.push(x.join(' '))
        try {
            sc.run()
            for (let n = 1; n <= outs.length; n++) {
                await waitUntil(() => got.length === n)
                if (n < outs.length) {
                    clock.advance(1000)
                }
            }
        }
        finally {
            console.log = origLog
            sc.stop()
        }
        assert.deepStrictEqual(got, [['', ''], ['', ''], ['', ''], ['', ''], ['saved', ''], ['', 'k'], ['failed', 'network']])
        assert.deepStrictEqual(logs, [], '不印失敗')
    })

    it('隨機排程(300個種子): 至多一輪、停止後不執行亦不通知、run之後必於舊輪結束後開始且只開一次', async function() {
        await muted(async () => {
            let errs = []
            let starts = 0
            let acts = {}
            for (let seed = 1; seed <= 300; seed++) {
                let r = await checkSchedule(createSync, seed)
                errs.push(...r.errs)
                starts += r.starts
                for (let k of Object.keys(r.acts)) {
                    acts[k] = (acts[k] || 0) + r.acts[k]
                }
            }
            assert.deepStrictEqual(errs.slice(0, 5), [])
            assert.ok(starts > 1000 && ['run', 'stop', 'settle', 'advance', 'inCallback'].every((k) => acts[k] > 300), '前提: 各種操作皆有足夠之次數')
        })
    })

})

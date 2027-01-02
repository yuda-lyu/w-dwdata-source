import assert from 'assert'
import { acquire, block } from '../src/gate.mjs'
import { takeTimers, realTimers, waitFor } from '../src/timers.mjs'
import { resetGates } from './tools/resetGates.mjs'
import { createFakeTimers, waitUntil } from './tools/fakeTimers.mjs'


//規格: sgud/rule/rulebook_request.md 之 SRC-REQ-4(以鍵節制: 同鍵任兩次送出之間隔取前後兩者之較大者、起始到起始; 在途上限; 冷卻記於節制器, 行程內跨輪有效、到期解除; 不同時基之狀態不混用; 設計報告X16)
//計時一律以假時鐘與等待事件(onWait)同步, 不以固定等待(dspec〈計時器〉P1、P5)


let mk = () => {
    let clock = createFakeTimers()
    let t = takeTimers(clock, 't')
    let waits = []
    let onWait = (ms, reason) => {
        waits.push({ ms, reason })
        let due = clock.mono() + ms
        queueMicrotask(() => clock.advanceTo(due))
    }
    return { clock, t, waits, onWait }
}


describe('unit-gate', function() {

    beforeEach(function() {
        resetGates()
    })

    it('同鍵之間隔取前後兩者之較大者(R13), 起始到起始', async function() {
        let { clock, t, waits, onWait } = mk()
        let o = (gap) => ({ gap, limit: 1, maxWaitBlocked: 60000, signal: null, onWait })
        let a = await acquire(t, 'h1', 's', o(3000))
        a.release()
        let t1 = clock.mono()
        let b = await acquire(t, 'h1', 's', o(100)) //前者gap 3000 → 等3000
        b.release()
        assert.strictEqual(clock.mono() - t1, 3000)
        let t2 = clock.mono()
        let c = await acquire(t, 'h1', 's', o(3000)) //本次gap 3000 → 等3000
        c.release()
        assert.strictEqual(clock.mono() - t2, 3000)
        assert.deepStrictEqual(waits.map((w) => w.reason), ['gap', 'gap'])
    })

    it('不同鍵互不等待', async function() {
        let { clock, t, waits, onWait } = mk()
        let o = { gap: 3000, limit: 1, maxWaitBlocked: 60000, signal: null, onWait }
        ;(await acquire(t, 'h1', 's', o)).release()
        ;(await acquire(t, 'h2', 's', o)).release()
        assert.strictEqual(clock.mono(), 0)
        assert.strictEqual(waits.length, 0)
    })

    it('在途上限1: 另一方持有後釋放, 等候者才取得(§9.2); 上限2可重疊', async function() {
        let { t, onWait } = mk()
        let o = (limit) => ({ gap: 0, limit, maxWaitBlocked: 60000, signal: null, onWait })
        let a = await acquire(t, 'h1', 's', o(1))
        let got = false
        let pb = acquire(t, 'h1', 's', o(1)).then((r) => {
            got = true
            return r
        })
        await new Promise((resolve) => setImmediate(resolve))
        assert.strictEqual(got, false, '持有者未釋放前不得取得')
        a.release()
        let b = await pb
        assert.strictEqual(b.kind, 'ok')
        b.release()
        let c = await acquire(t, 'h2', 's', o(2))
        let d = await acquire(t, 'h2', 's', o(2)) //上限2: 不等c釋放
        assert.strictEqual(d.kind, 'ok')
        c.release()
        d.release()
    })

    it('冷卻: 剩餘不超過maxWaitBlocked者等待, 超過者回傳blocked; 到期解除', async function() {
        let { clock, t, waits, onWait } = mk()
        block(t, 'key', 'h1', 5000)
        let r1 = await acquire(t, 'h1', 's', { gap: 0, limit: 1, maxWaitBlocked: 1000, signal: null, onWait })
        assert.strictEqual(r1.kind, 'blocked')
        assert.strictEqual(r1.scope, 'key')
        assert.strictEqual(clock.mono(), 0)
        let r2 = await acquire(t, 'h1', 's', { gap: 0, limit: 1, maxWaitBlocked: 10000, signal: null, onWait })
        assert.strictEqual(r2.kind, 'ok')
        assert.strictEqual(clock.mono(), 5000)
        assert.deepStrictEqual(waits, [{ ms: 5000, reason: 'cooldown' }])
        r2.release()
    })

    it('來源層之冷卻擋同來源之他鍵, 不擋他來源', async function() {
        let { t } = mk()
        block(t, 'source', 'srcA', 99999)
        let o = { gap: 0, limit: 1, maxWaitBlocked: 0, signal: null }
        let r1 = await acquire(t, 'any-key', 'srcA', o)
        assert.strictEqual(r1.kind, 'blocked')
        assert.strictEqual(r1.scope, 'source')
        let r2 = await acquire(t, 'any-key', 'srcB', o)
        assert.strictEqual(r2.kind, 'ok')
        r2.release()
    })

    it('不同時基之狀態不混用(假時鐘之冷卻不影響真時鐘)', async function() {
        let { t } = mk()
        block(t, 'key', 'h9', 99999)
        let r = await acquire(takeTimers(realTimers, 'r'), 'h9', 's', { gap: 0, limit: 1, maxWaitBlocked: 0, signal: null })
        assert.strictEqual(r.kind, 'ok')
        r.release()
    })

    it('等待中停止即回傳stopped(onStop中斷, 不等到期)', async function() {
        let clock = createFakeTimers()
        let t = takeTimers(clock, 't')
        let cbs = []
        let stopped = false
        let onStop = (cb) => {
            cbs.push(cb)
            return () => {}
        }
        let signal = { stopped: () => stopped, onStop }
        ;(await acquire(t, 'h1', 's', { gap: 5000, limit: 1, maxWaitBlocked: 0, signal })).release()
        let p = acquire(t, 'h1', 's', { gap: 5000, limit: 1, maxWaitBlocked: 0, signal })
        await waitUntil(() => clock.pending() === 1) //已開始等待間隔
        stopped = true
        cbs.forEach((cb) => cb())
        let r = await p
        assert.strictEqual(r.kind, 'stopped')
        assert.strictEqual(clock.mono(), 0)
    })

    it('R3: 已取之快照再傳入takeTimers原樣回傳(時基為原注入之物件), 不同快照之同一注入物共用冷卻', async function() {
        let clock = createFakeTimers()
        let t1 = takeTimers(clock, 't')
        assert.strictEqual(takeTimers(t1, 't'), t1)
        assert.strictEqual(takeTimers(t1, 't').base, clock)
        let t2 = takeTimers(clock, 't') //另一次呼叫之快照
        block(t1, 'key', 'h1', 99999)
        let r = await acquire(takeTimers(t2, 't'), 'h1', 's', { gap: 0, limit: 1, maxWaitBlocked: 0, signal: null })
        assert.strictEqual(r.kind, 'blocked')
    })

    it('R3: 本套件之他份副本(另一個模組實例)所取之快照與真時鐘亦原樣回傳(時基不分裂, 冷卻共用); 未登記而base為real者視為真時鐘', async function() {
        let B = await import('../src/timers.mjs?copy=b') //同一行程內之另一份副本
        assert.notStrictEqual(B.takeTimers, takeTimers)
        let clock = createFakeTimers()
        let tA = takeTimers(clock, 't')
        let tB = B.takeTimers(tA, 't')
        assert.strictEqual(tB, tA, '他份副本取之快照原樣回傳')
        assert.strictEqual(tB.base, clock)
        block(tA, 'key', 'h2', 99999)
        let r = await acquire(B.takeTimers(tA, 't'), 'h2', 's', { gap: 0, limit: 1, maxWaitBlocked: 0, signal: null })
        assert.strictEqual(r.kind, 'blocked', '經他份副本傳入之快照受同一冷卻')
        assert.strictEqual(takeTimers(B.realTimers, 't'), B.realTimers)
        assert.strictEqual(takeTimers(B.realTimers, 't').base, 'real')
        let old = { base: 'real', now: () => 0, mono: () => 0, sleep: async () => {}, timeout: () => 0, cancel: () => {} } //未登記快照之舊版副本之真時鐘
        assert.strictEqual(takeTimers(old, 't').base, 'real')
    })

    it('resetGates清空狀態', async function() {
        let { t } = mk()
        block(t, 'key', 'h1', 99999)
        resetGates()
        let r = await acquire(t, 'h1', 's', { gap: 0, limit: 1, maxWaitBlocked: 0, signal: null })
        assert.strictEqual(r.kind, 'ok')
        r.release()
    })

    //signalOf, 停止訊號: has為所具之函數('stopped'、'onStop'); count為未取消之登記數; offThrows為取消登記時拋錯
    let signalOf = (has, offThrows = false) => {
        let on = false
        let cbs = new Set()
        let signal = {}
        if (has.includes('stopped')) {
            signal.stopped = () => on
        }
        if (has.includes('onStop')) {
            signal.onStop = (cb) => {
                cbs.add(cb)
                return () => {
                    cbs.delete(cb)
                    if (offThrows) {
                        throw new Error('off')
                    }
                }
            }
        }
        return {
            signal,
            count: () => cbs.size,
            stop: () => {
                on = true
                for (let cb of [...cbs]) {
                    cb()
                }
            },
        }
    }
    let tick = () => new Promise((resolve) => setImmediate(resolve))

    it('排隊中(前面之呼叫者尚未取得許可)停止者立即返回stopped, 不待輪到; 其後之呼叫者依序取得, 名額不外流', async function() {
        for (let has of [['stopped', 'onStop'], ['onStop']]) {
            resetGates()
            let { t, onWait } = mk()
            let o = (signal = null) => ({ gap: 0, limit: 1, maxWaitBlocked: 60000, signal, onWait })
            let a = await acquire(t, 'h1', 's', o())
            let pb = acquire(t, 'h1', 's', o()) //無停止訊號者先排
            let sg = signalOf(has)
            let got = null
            let pc = acquire(t, 'h1', 's', o(sg.signal)).then((r) => {
                got = r
            })
            let pd = acquire(t, 'h1', 's', o())
            await tick()
            assert.strictEqual(got, null)
            sg.stop()
            await tick()
            assert.deepStrictEqual(got, { kind: 'stopped' }, `${has}: 停止時即返回`)
            await pc
            a.release()
            let b = await pb
            assert.strictEqual(b.kind, 'ok')
            b.release()
            let d = await pd
            assert.strictEqual(d.kind, 'ok')
            d.release()
            assert.strictEqual(sg.count(), 0, '登記已取消')
        }
    })

    it('呼叫時已停止者立即返回stopped, 不排隊(訊號無onStop者亦然)', async function() {
        let { t, onWait } = mk()
        let o = (signal = null) => ({ gap: 0, limit: 1, maxWaitBlocked: 60000, signal, onWait })
        let a = await acquire(t, 'h1', 's', o())
        let pb = acquire(t, 'h1', 's', o())
        let sg = signalOf(['stopped'])
        sg.stop()
        let got = null
        acquire(t, 'h1', 's', o(sg.signal)).then((r) => {
            got = r
        })
        await tick()
        assert.deepStrictEqual(got, { kind: 'stopped' })
        a.release()
        ;(await pb).release()
    })

    it('排隊後輪到而未停止者照常取得; 排隊時之登記於輪到時取消, 其後之停止不使已取得之名額外流', async function() {
        let { clock, t } = mk()
        let cbs = []
        let signal = {
            onStop: (cb) => {
                cbs.push(cb) //不提供取消登記之函數
            }
        }
        let o = (s, onWait) => ({ gap: 1000, limit: 1, maxWaitBlocked: 60000, signal: s, onWait })
        ;(await acquire(t, 'h1', 's', o(null))).release()
        let waits = 0
        let p = acquire(t, 'h1', 's', o(signal, () => {
            waits++
        }))
        await waitUntil(() => waits === 1)
        cbs[0]() //排隊時所登記者: 已輪到, 不再生效(等待中之停止由其後之登記處理)
        await tick()
        clock.advance(1000)
        let r = await p
        assert.strictEqual(r.kind, 'ok')
        r.release()

        let sg = signalOf(['stopped', 'onStop'])
        let r2 = await acquire(t, 'h2', 's', o(sg.signal))
        assert.strictEqual(r2.kind, 'ok')
        assert.strictEqual(sg.count(), 0)
        r2.release()
    })

    it('已輪到而等待在途者結束期間停止者立即返回stopped, 不待釋放; 其後之呼叫者於釋放後照常取得', async function() {
        for (let has of [['stopped', 'onStop'], ['onStop']]) {
            resetGates()
            let { t, onWait } = mk()
            let o = (signal = null) => ({ gap: 0, limit: 1, maxWaitBlocked: 60000, signal, onWait })
            let a = await acquire(t, 'h1', 's', o())
            let sg = signalOf(has)
            let got = null
            acquire(t, 'h1', 's', o(sg.signal)).then((r) => {
                got = r
            })
            await tick() //前無排隊者: 已輪到, 等待a結束
            assert.strictEqual(got, null)
            sg.stop()
            await tick()
            assert.deepStrictEqual(got, { kind: 'stopped' }, `${has}: a未釋放即返回`)
            let pc = acquire(t, 'h1', 's', o())
            a.release()
            let c = await pc
            assert.strictEqual(c.kind, 'ok')
            c.release()
        }
    })

    it('登記停止時拋錯而其後仍通知停止者, 輪到時回stopped, 不取得許可', async function() {
        let { t, onWait } = mk()
        let o = (signal = null) => ({ gap: 0, limit: 1, maxWaitBlocked: 60000, signal, onWait })
        let cbs = []
        let signal = {
            onStop: (cb) => {
                cbs.push(cb)
                throw new Error('onStop')
            }
        }
        let a = await acquire(t, 'h1', 's', o())
        let pb = acquire(t, 'h1', 's', o())
        let pc = acquire(t, 'h1', 's', o(signal))
        await tick()
        assert.strictEqual(cbs.length, 1)
        cbs[0]()
        a.release()
        ;(await pb).release()
        assert.deepStrictEqual(await pc, { kind: 'stopped' })
        let d = await acquire(t, 'h1', 's', o())
        assert.strictEqual(d.kind, 'ok', '名額未被佔用')
        d.release()
    })

    it('取消登記之函數拋錯者不影響等待之結束(間隔、在途上限、排隊)', async function() {
        let { clock, t } = mk()
        let sg = signalOf(['stopped', 'onStop'], true)
        assert.strictEqual(await waitFor(t, 0, sg.signal), false)
        let p = waitFor(t, 500, sg.signal)
        clock.advance(500)
        assert.strictEqual(await p, false)
        let o = (signal = null) => ({ gap: 0, limit: 1, maxWaitBlocked: 60000, signal })
        let a = await acquire(t, 'h1', 's', o())
        let pb = acquire(t, 'h1', 's', o(sg.signal))
        await tick()
        a.release()
        let b = await pb
        assert.strictEqual(b.kind, 'ok')
        b.release()
    })

    it('waited只計曾以onWait通知之等待: 真時鐘下未等待者恰為0(不是取得許可本身之耗時); 只等待在途者結束者為0且不通知; 曾等待者為實際等待之毫秒數', async function() {
        //規格: SRC-REQ-8(gate只在曾等待時)
        let waits = []
        let o = (over = {}) => ({ gap: 0, limit: 1, maxWaitBlocked: 60000, signal: null, onWait: (ms, reason) => waits.push(reason), ...over })
        let got = []
        for (let i = 0; i < 200; i++) {
            let a = await acquire(realTimers, `h-${i % 3}`, 's', o())
            got.push(a.waited)
            a.release()
        }
        assert.deepStrictEqual([...new Set(got)], [0], '真時鐘200次皆未等待')
        assert.deepStrictEqual(waits, [])

        //只等待在途者結束: 假時鐘於其間推進500毫秒
        let c = mk()
        let a1 = await acquire(c.t, 'h1', 's', o({ onWait: c.onWait }))
        let p2 = acquire(c.t, 'h1', 's', o({ onWait: c.onWait }))
        await tick()
        c.clock.advance(500)
        a1.release()
        let a2 = await p2
        assert.deepStrictEqual([a2.kind, a2.waited, c.waits], ['ok', 0, []])
        a2.release()

        //曾等待者(間隔; 冷卻): 為自輪到起至取得許可之毫秒數
        let b = await acquire(c.t, 'h1', 's', o({ gap: 700, onWait: c.onWait }))
        b.release()
        assert.deepStrictEqual([b.waited, c.waits], [700, [{ ms: 700, reason: 'gap' }]])
        block(c.t, 'key', 'h1', 900)
        let d = await acquire(c.t, 'h1', 's', o({ onWait: c.onWait }))
        d.release()
        assert.deepStrictEqual([d.waited, c.waits.map((w) => w.reason)], [900, ['gap', 'cooldown']])

        //曾等待而不足1毫秒者照實; 等待之後時基倒退者為0而不為負
        for (let [back, want] of [[0, 0.25], [5, 0]]) {
            let f = mk()
            let n = 0 //等待結束後讀取時基之次數(第1次為重驗, 第2次為計waited)
            let done = false
            let t = {
                ...f.t,
                timeout: (fn, ms) => f.t.timeout(() => {
                    done = true
                    fn()
                }, ms),
                mono: () => f.t.mono() - (done && ++n === 2 ? back : 0),
            }
            block(t, 'key', 'h2', 0.25)
            let g = await acquire(t, 'h2', 's', o({ onWait: f.onWait }))
            g.release()
            assert.deepStrictEqual([g.waited, f.waits], [want, [{ ms: 0.25, reason: 'cooldown' }]], `倒退${back}`)
        }
    })

    it('takeTimers: null視為未給(真時鐘)', function() {
        assert.strictEqual(takeTimers(null, 't'), realTimers)
        assert.strictEqual(takeTimers(undefined, 't'), realTimers)
        assert.throws(() => takeTimers(0, 't'), /^Error: invalid t: must be an object with functions now, mono, sleep, timeout and cancel$/)
    })

})

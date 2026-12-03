import assert from 'assert'
import { acquire, block } from '../src/gate.mjs'
import { takeTimers, realTimers } from '../src/timers.mjs'
import { resetGates } from './tools/resetGates.mjs'
import { createFakeTimers, waitUntil } from './tools/fakeTimers.mjs'


//規格: sgud/rule/rulebook.md 之 SRC-REQ-4(以鍵節制: 同鍵任兩次送出之間隔取前後兩者之較大者、起始到起始; 在途上限; 冷卻記於節制器, 行程內跨輪有效、到期解除; 不同時基之狀態不混用; 設計報告X16)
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

})

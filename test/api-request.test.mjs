import assert from 'assert'
import http from 'http'
import { createRequester } from '../src/WDwdataSource.mjs'
import { resetGates } from './tools/resetGates.mjs'
import { createFakeServer } from './tools/fakeServer.mjs'
import { createFakeTimers, traceAdvance, waitUntil, realSetTimeout } from './tools/fakeTimers.mjs'
import * as netGuard from './tools/netGuard.mjs'


//規格: sgud/rule/rulebook.md 之 SRC-REQ-1(請求端工廠: 設定不合即同步拋)、SRC-REQ-2(分類: 來源之classifyStatus可見本體並帶停抓範圍, 先於通用之HTTP分類; X6)、SRC-REQ-3(重試與Retry-After)、SRC-REQ-4(以鍵節制與冷卻跨輪; X16)、SRC-REQ-5(本體上限於讀取中中止; X10)、SRC-REQ-6(轉址政策; X17)、SRC-REQ-7(時鐘按實例注入, stop於送出前與重試等待中生效; X15)
//本機假伺服器(listen(0)); netGuard擋非本機之連線; 計時以假時鐘與事件(wait、retry)推進


let okClassify = (body) => {
    let s = body.toString('utf8')
    if (s.startsWith('{"empty"')) {
        return { kind: 'empty', result: 'none' }
    }
    if (!s.startsWith('{')) {
        return { kind: 'invalidResponse', retry: true, code: 'html' }
    }
    return { kind: 'ok', result: JSON.parse(s) }
}


describe('api-request', function() {
    let s1 = null
    let s2 = null
    let routes1 = null
    let routes2 = null

    before(async function() {
        netGuard.install()
        s1 = await createFakeServer((rq) => (routes1[rq.path] ? routes1[rq.path](rq) : { body: { path: rq.path } }))
        s2 = await createFakeServer((rq) => (routes2[rq.path] ? routes2[rq.path](rq) : { body: { path: rq.path, host: 2 } }))
    })

    after(async function() {
        await s1.close()
        await s2.close()
        assert.deepStrictEqual(netGuard.uninstall(), [])
    })

    beforeEach(function() {
        resetGates()
        routes1 = {}
        routes2 = {}
        s1.reqs.length = 0
        s2.reqs.length = 0
    })

    afterEach(function() {
        s1.releaseAll()
        s2.releaseAll()
    })

    let mk = (over = {}) => {
        let clock = createFakeTimers()
        let ev = []
        let rq = createRequester({ source: 'demo', timers: clock, onTrace: traceAdvance(clock, ev), retry: { retryTimes: 3, timeRetry: 1000, timeRetryMax: 60000 }, ...over })
        return { clock, ev, rq }
    }

    it('成功: classify之result與原樣本體; attempts為1; 事件不含網址與主機(V20)', async function() {
        let { ev, rq } = mk()
        let r = await rq.fetch({ method: 'GET', url: `${s1.base}a` }, okClassify)
        assert.strictEqual(r.kind, 'ok')
        assert.deepStrictEqual(r.result, { path: '/a' })
        assert.ok(Buffer.isBuffer(r.body))
        assert.strictEqual(r.attempts, 1)
        assert.strictEqual(r.halted, false)
        assert.strictEqual(r.key, s1.host)
        assert.ok(!JSON.stringify(ev).includes('127.0.0.1'))
        assert.deepStrictEqual(ev.map((e) => e.type), ['attempt', 'result', 'done'])
    })

    it('5xx重試: 等待timeRetry*3^(i-1)(假時鐘, 不真等), 第3次成功', async function() {
        let { clock, ev, rq } = mk()
        let n = 0
        routes1['/r'] = () => (++n < 3 ? { status: 503, body: 'x' } : { body: { ok: 1 } })
        let r = await rq.fetch({ method: 'GET', url: `${s1.base}r` }, okClassify)
        assert.strictEqual(r.kind, 'ok')
        assert.strictEqual(r.attempts, 3)
        assert.deepStrictEqual(ev.filter((e) => e.type === 'retry').map((e) => [e.n, e.ms, e.kind]), [[1, 1000, 'httpError'], [2, 3000, 'httpError']])
        assert.strictEqual(clock.mono(), 4000)
    })

    it('429帶Retry-After: 改等其值; 超過timeRetryMax即停抓同鍵(不再重試), 冷卻跨輪: 另一請求端同鍵不送、他鍵照送; 到期解除', async function() {
        let { clock, ev, rq } = mk()
        let n = 0
        routes1['/ra'] = () => (++n === 1 ? { status: 429, headers: { 'Retry-After': '2' } } : { body: { ok: 1 } })
        let r = await rq.fetch({ method: 'GET', url: `${s1.base}ra` }, okClassify)
        assert.strictEqual(r.kind, 'ok')
        assert.deepStrictEqual(ev.filter((e) => e.type === 'retry').map((e) => e.ms), [2000])
        routes1['/long'] = () => ({ status: 429, headers: { 'Retry-After': '3600' } })
        let r2 = await rq.fetch({ method: 'GET', url: `${s1.base}long` }, okClassify)
        assert.strictEqual(r2.kind, 'rateLimited')
        assert.strictEqual(r2.attempts, 1)
        assert.strictEqual(r2.halted, true)
        assert.strictEqual(r2.haltScope, 'key')
        let rqB = createRequester({ source: 'demo', timers: clock }) //另一輪(新請求端, 同一時鐘)
        let nBefore = s1.reqs.length
        let r3 = await rqB.fetch({ method: 'GET', url: `${s1.base}a` }, okClassify)
        assert.strictEqual(r3.kind, 'notRequested')
        assert.strictEqual(r3.halted, true)
        assert.strictEqual(s1.reqs.length, nBefore, '冷卻中之鍵不送出')
        let r4 = await rqB.fetch({ method: 'GET', url: `${s2.base}a` }, okClassify)
        assert.strictEqual(r4.kind, 'ok', '他鍵(他主機)照送')
        clock.advance(3600 * 1000)
        let r5 = await rqB.fetch({ method: 'GET', url: `${s1.base}a` }, okClassify)
        assert.strictEqual(r5.kind, 'ok', '冷卻到期解除')
    })

    it('403用盡重試即停抓(key); 404、400不重試', async function() {
        let { rq } = mk({ retry: { retryTimes: 1, timeRetry: 10, timeRetryMax: 100 } })
        routes1['/f'] = () => ({ status: 403 })
        let r = await rq.fetch({ method: 'GET', url: `${s1.base}f` }, okClassify)
        assert.strictEqual(r.kind, 'blocked')
        assert.strictEqual(r.attempts, 2)
        assert.strictEqual(r.haltScope, 'key')
        routes2['/nf'] = () => ({ status: 404 })
        let r2 = await rq.fetch({ method: 'GET', url: `${s2.base}nf` }, okClassify)
        assert.strictEqual(r2.kind, 'notFound')
        assert.strictEqual(r2.attempts, 1)
        assert.strictEqual(r2.halted, false)
    })

    it('classifyStatus可見本體(X6): 2xx而本體為限流碼者重試; 帶halt:source者立即停同來源之他鍵, 不停他來源', async function() {
        let classifyStatus = (status, headers, body) => {
            if (status === 418) {
                return { kind: 'blocked', halt: 'source' }
            }
            if (body && body.toString('utf8').includes('"code":10028')) {
                return { kind: 'rateLimited', retry: true }
            }
            return null
        }
        let { clock, ev, rq } = mk({ classifyStatus })
        let n = 0
        routes1['/b'] = () => (++n === 1 ? { body: { code: 10028 } } : { body: { ok: 1 } })
        let r = await rq.fetch({ method: 'GET', url: `${s1.base}b` }, okClassify)
        assert.strictEqual(r.kind, 'ok')
        assert.strictEqual(r.attempts, 2)
        assert.deepStrictEqual(ev.filter((e) => e.type === 'result').map((e) => e.kind), ['rateLimited', 'ok'])
        routes1['/ban'] = () => ({ status: 418 })
        let r2 = await rq.fetch({ method: 'GET', url: `${s1.base}ban` }, okClassify)
        assert.strictEqual(r2.kind, 'blocked')
        assert.strictEqual(r2.attempts, 1)
        assert.strictEqual(r2.haltScope, 'source')
        let r3 = await rq.fetch({ method: 'GET', url: `${s2.base}x` }, okClassify)
        assert.strictEqual(r3.kind, 'notRequested', '同來源之他鍵亦停')
        assert.strictEqual(r3.haltScope, 'source')
        let other = createRequester({ source: 'other', timers: clock }) //同一時基
        let r4 = await other.fetch({ method: 'GET', url: `${s2.base}x` }, okClassify)
        assert.strictEqual(r4.kind, 'ok', '他來源不受影響')
    })

    it('classify之kind不合法或拋錯歸unknownFormat(不重試)', async function() {
        let { rq } = mk()
        let r = await rq.fetch({ method: 'GET', url: `${s1.base}a` }, () => ({ kind: 'weird' }))
        assert.strictEqual(r.kind, 'unknownFormat')
        assert.strictEqual(r.code, 'kind')
        let r2 = await rq.fetch({ method: 'GET', url: `${s1.base}a` }, () => {
            throw new Error('x')
        })
        assert.strictEqual(r2.kind, 'unknownFormat')
        assert.strictEqual(r2.code, 'classify')
        assert.strictEqual(r2.attempts, 1)
    })

    it('本體上限(X10): content-length超過即拒; 無長度之串流於讀取中超過即中止, 不待收完', async function() {
        let { rq } = mk({ maxBodyBytes: 1000 })
        routes1['/big'] = () => ({ body: 'x'.repeat(5000), headers: { 'Content-Length': '5000' } })
        let r = await rq.fetch({ method: 'GET', url: `${s1.base}big` }, okClassify)
        assert.strictEqual(r.kind, 'tooLarge')
        assert.strictEqual(r.attempts, 1)
        //串流: 先送2000位元組而不結束回應
        let srv = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/plain' })
            res.write('y'.repeat(2000))
        })
        await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
        try {
            let p = rq.fetch({ method: 'GET', url: `http://127.0.0.1:${srv.address().port}/s` }, okClassify)
            let guard = new Promise((resolve) => realSetTimeout(() => resolve('hang'), 10000))
            let r2 = await Promise.race([p, guard])
            assert.notStrictEqual(r2, 'hang', '須於讀取中中止')
            assert.strictEqual(r2.kind, 'tooLarge')
        }
        finally {
            srv.closeAllConnections()
            await new Promise((resolve) => srv.close(resolve))
        }
    })

    it('轉址(X17): none不跟隨(3xx為invalidResponse, 用盡即停抓); sameOrigin跟隨同源、不連跨源之目標', async function() {
        routes1['/from'] = () => ({ status: 302, headers: { Location: '/to' } })
        routes1['/to'] = () => ({ body: { arrived: 1 } })
        routes1['/cross'] = () => ({ status: 302, headers: { Location: `${s2.base}evil` } })
        let a = mk({ retry: { retryTimes: 0, timeRetry: 0, timeRetryMax: 0 } })
        let r = await a.rq.fetch({ method: 'GET', url: `${s1.base}from` }, okClassify)
        assert.strictEqual(r.kind, 'invalidResponse')
        assert.strictEqual(r.code, 'redirect')
        assert.strictEqual(r.haltScope, 'key')
        assert.ok(!s1.reqs.some((q) => q.path === '/to'))
        resetGates()
        let b = mk({ redirect: 'sameOrigin', retry: { retryTimes: 0, timeRetry: 0, timeRetryMax: 0 } })
        let r2 = await b.rq.fetch({ method: 'GET', url: `${s1.base}from` }, okClassify)
        assert.strictEqual(r2.kind, 'ok')
        assert.deepStrictEqual(r2.result, { arrived: 1 })
        let r3 = await b.rq.fetch({ method: 'GET', url: `${s1.base}cross` }, okClassify)
        assert.strictEqual(r3.kind, 'invalidResponse')
        assert.strictEqual(s2.reqs.length, 0, '跨源之目標不連')
    })

    it('逾時經注入之timers(X15): 推進假時鐘至timeRequest即中止為timeout', async function() {
        let { clock, rq } = mk({ timeRequest: 5000, retry: { retryTimes: 0, timeRetry: 0, timeRetryMax: 0 } })
        routes1['/hold'] = () => new Promise(() => {})
        let p = rq.fetch({ method: 'GET', url: `${s1.base}hold` }, okClassify)
        await waitUntil(() => s1.reqs.length === 1)
        clock.advance(4999)
        let early = await Promise.race([p, new Promise((resolve) => setImmediate(() => resolve('pending')))])
        assert.strictEqual(early, 'pending')
        clock.advance(1)
        let r = await p
        assert.strictEqual(r.kind, 'timeout')
    })

    it('stop於重試等待中生效(X15): 回傳stopped且不再送出', async function() {
        let clock = createFakeTimers()
        let stopped = false
        let cbs = []
        let onStop = (cb) => {
            cbs.push(cb)
            return () => {}
        }
        let signal = { stopped: () => stopped, onStop }
        let onTrace = (e) => {
            if (e.type === 'retry') {
                queueMicrotask(() => {
                    stopped = true
                    cbs.forEach((cb) => cb())
                })
            }
        }
        let rq = createRequester({ source: 'demo', timers: clock, retry: { retryTimes: 3, timeRetry: 60000, timeRetryMax: 60000 }, onTrace })
        routes1['/e'] = () => ({ status: 500 })
        let r = await rq.fetch({ method: 'GET', url: `${s1.base}e` }, okClassify, signal)
        assert.strictEqual(r.kind, 'stopped')
        assert.strictEqual(r.attempts, 1)
        assert.strictEqual(s1.reqs.length, 1)
        assert.strictEqual(clock.mono(), 0, '未等到重試之時刻')
        let r2 = await rq.fetch({ method: 'GET', url: `${s1.base}a` }, okClassify, signal)
        assert.strictEqual(r2.kind, 'stopped', '已停者送出前即停')
        assert.strictEqual(r2.attempts, 0)
    })

    it('節制: 同鍵兩請求端之間隔取較大者(R13); 在途上限1使第二個請求於第一個結束後才送出', async function() {
        let clock = createFakeTimers()
        let ev = []
        let onTrace = traceAdvance(clock, ev)
        let A = createRequester({ source: 'demo', timers: clock, timeRequestGap: 3000, onTrace })
        let B = createRequester({ source: 'demo', timers: clock, timeRequestGap: 100, onTrace })
        await A.fetch({ method: 'GET', url: `${s1.base}1` }, okClassify)
        await B.fetch({ method: 'GET', url: `${s1.base}2` }, okClassify)
        assert.deepStrictEqual(ev.filter((e) => e.type === 'wait').map((e) => [e.ms, e.reason]), [[3000, 'gap']])
        //在途上限
        let release = null
        routes2['/slow'] = () => new Promise((resolve) => {
            release = () => resolve({ body: { slow: 1 } })
        })
        let C = createRequester({ source: 'demo', timers: clock })
        let p1 = C.fetch({ method: 'GET', url: `${s2.base}slow` }, okClassify)
        await waitUntil(() => release !== null)
        let p2 = C.fetch({ method: 'GET', url: `${s2.base}fast` }, okClassify)
        await new Promise((resolve) => setImmediate(resolve))
        await new Promise((resolve) => setImmediate(resolve))
        assert.strictEqual(s2.reqs.length, 1, '第一個未結束前不送第二個')
        release()
        let [r1, r2] = await Promise.all([p1, p2])
        assert.strictEqual(r1.kind, 'ok')
        assert.strictEqual(r2.kind, 'ok')
        assert.strictEqual(s2.reqs.length, 2)
    })

    it('退避之上限(timeRetryMax); 429之Retry-After重試前設同鍵冷卻, 同鍵之他呼叫者亦等待(cooldown)', async function() {
        let { ev, rq } = mk({ retry: { retryTimes: 3, timeRetry: 1000, timeRetryMax: 2000 } })
        routes1['/e5'] = () => ({ status: 500 })
        let r = await rq.fetch({ method: 'GET', url: `${s1.base}e5` }, okClassify)
        assert.strictEqual(r.attempts, 4)
        assert.deepStrictEqual(ev.filter((e) => e.type === 'retry').map((e) => e.ms), [1000, 2000, 2000])
        resetGates()
        let clock = createFakeTimers()
        let evA = []
        let evB = []
        let B = createRequester({ source: 'demo', timers: clock, onTrace: traceAdvance(clock, evB) })
        let pB = null
        let onTraceA = (e) => {
            evA.push(e)
            if (e.type === 'retry') {
                pB = B.fetch({ method: 'GET', url: `${s1.base}other` }, okClassify) //A等待Retry-After期間, 同鍵之B
                let due = clock.mono() + e.ms
                queueMicrotask(() => clock.advanceTo(due))
            }
        }
        let A = createRequester({ source: 'demo', timers: clock, onTrace: onTraceA })
        let n = 0
        routes1['/ra5'] = () => (++n === 1 ? { status: 429, headers: { 'Retry-After': '5' } } : { body: { ok: 1 } })
        let rA = await A.fetch({ method: 'GET', url: `${s1.base}ra5` }, okClassify)
        let rB = await pB
        assert.strictEqual(rA.kind, 'ok')
        assert.strictEqual(rB.kind, 'ok')
        assert.ok(evB.some((e) => e.type === 'wait' && e.reason === 'cooldown'), '同鍵之他呼叫者等待冷卻')
    })

    it('在途上限不同者取最小: 上限1者在途時, 上限2者亦等待', async function() {
        let clock = createFakeTimers()
        let release = null
        routes2['/hold1'] = () => new Promise((resolve) => {
            release = () => resolve({ body: { h: 1 } })
        })
        let C1 = createRequester({ source: 'demo', timers: clock, inflight: 1 })
        let C2 = createRequester({ source: 'demo', timers: clock, inflight: 2 })
        let p1 = C1.fetch({ method: 'GET', url: `${s2.base}hold1` }, okClassify)
        await waitUntil(() => release !== null)
        let p2 = C2.fetch({ method: 'GET', url: `${s2.base}x2` }, okClassify)
        await new Promise((resolve) => setImmediate(resolve))
        await new Promise((resolve) => setImmediate(resolve))
        assert.strictEqual(s2.reqs.length, 1)
        release()
        await Promise.all([p1, p2])
        assert.strictEqual(s2.reqs.length, 2)
    })

    it('冷卻至多24小時(過長之Retry-After); 503之Retry-After: 不超過上限者改等其值, 超過者不再重試且不停抓', async function() {
        let { clock, rq } = mk()
        routes1['/year'] = () => ({ status: 429, headers: { 'Retry-After': '31536000' } })
        let r = await rq.fetch({ method: 'GET', url: `${s1.base}year` }, okClassify)
        assert.strictEqual(r.haltScope, 'key')
        assert.strictEqual((await rq.fetch({ method: 'GET', url: `${s1.base}a` }, okClassify)).kind, 'notRequested')
        clock.advance(24 * 3600 * 1000)
        assert.strictEqual((await rq.fetch({ method: 'GET', url: `${s1.base}a` }, okClassify)).kind, 'ok', '24小時後解除')
        let b = mk()
        let n = 0
        routes2['/u'] = () => (++n === 1 ? { status: 503, headers: { 'Retry-After': '2' } } : { body: { ok: 1 } })
        let r2 = await b.rq.fetch({ method: 'GET', url: `${s2.base}u` }, okClassify)
        assert.strictEqual(r2.kind, 'ok')
        assert.deepStrictEqual(b.ev.filter((e) => e.type === 'retry').map((e) => e.ms), [2000])
        routes2['/u2'] = () => ({ status: 503, headers: { 'Retry-After': '3600' } })
        let r3 = await b.rq.fetch({ method: 'GET', url: `${s2.base}u2` }, okClassify)
        assert.strictEqual(r3.kind, 'httpError')
        assert.strictEqual(r3.attempts, 1)
        assert.strictEqual(r3.halted, false)
    })

    it('轉址: 無Location者不跟隨(不連/null); 同源轉址至多跟隨5次', async function() {
        let { rq } = mk({ redirect: 'sameOrigin', retry: { retryTimes: 0, timeRetry: 0, timeRetryMax: 0 } })
        routes1['/noloc'] = () => ({ status: 302 })
        let r = await rq.fetch({ method: 'GET', url: `${s1.base}noloc` }, okClassify)
        assert.strictEqual(r.kind, 'invalidResponse')
        assert.ok(!s1.reqs.some((q) => q.path.endsWith('/null')))
        resetGates()
        routes1['/loop'] = () => ({ status: 302, headers: { Location: '/loop' } })
        s1.reqs.length = 0
        let r2 = await mk({ redirect: 'sameOrigin', retry: { retryTimes: 0, timeRetry: 0, timeRetryMax: 0 } }).rq.fetch({ method: 'GET', url: `${s1.base}loop` }, okClassify)
        assert.strictEqual(r2.kind, 'invalidResponse')
        assert.strictEqual(s1.reqs.length, 6)
    })

    it('本體未收完(連線中斷)者不交classifyStatus, 依通用之分類為network', async function() {
        let calls = 0
        let classifyStatus = () => {
            calls++
            return { kind: 'ok' }
        }
        let { rq } = mk({ classifyStatus, retry: { retryTimes: 0, timeRetry: 0, timeRetryMax: 0 } })
        let srv = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': '1000' })
            res.write('partial')
            setImmediate(() => req.socket.destroy())
        })
        await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
        try {
            let r = await rq.fetch({ method: 'GET', url: `http://127.0.0.1:${srv.address().port}/p` }, okClassify)
            assert.strictEqual(r.kind, 'network')
            assert.strictEqual(r.body, null)
            assert.strictEqual(calls, 0)
        }
        finally {
            srv.closeAllConnections()
            await new Promise((resolve) => srv.close(resolve))
        }
    })

    it('userAgent: null不送本套件之值; 給了即送', async function() {
        let seen = []
        routes1['/ua'] = (rq) => {
            seen.push(rq.headers['user-agent'])
            return { body: {} }
        }
        await mk({ userAgent: 'Demo/1.0' }).rq.fetch({ method: 'GET', url: `${s1.base}ua` }, okClassify)
        await mk().rq.fetch({ method: 'GET', url: `${s1.base}ua` }, okClassify)
        assert.strictEqual(seen[0], 'Demo/1.0')
        assert.notStrictEqual(seen[1], 'Demo/1.0')
    })

    it('不合之請求回傳invalidRequest(不送出); 工廠之設定不合即同步拋', async function() {
        let { rq } = mk()
        assert.strictEqual((await rq.fetch({ url: 'ftp://x/' }, okClassify)).kind, 'invalidRequest')
        assert.strictEqual((await rq.fetch(null, okClassify)).kind, 'invalidRequest')
        assert.strictEqual((await rq.fetch({ url: `${s1.base}a` }, null)).kind, 'invalidRequest')
        assert.strictEqual(s1.reqs.length, 0)
        assert.throws(() => createRequester({}), /^Error: invalid settings\.source: must be/)
        assert.throws(() => createRequester(null), /^Error: invalid settings: must be a readable object$/)
        assert.throws(() => createRequester({ source: 'a', redirect: 'follow' }), /^Error: invalid settings\.redirect: must be one of 'none', 'sameOrigin'$/)
        assert.throws(() => createRequester({ source: 'a', timeRequest: 0 }), /^Error: invalid settings\.timeRequest/)
        assert.throws(() => createRequester({ source: 'a', retry: { retryTimes: -1 } }), /^Error: invalid settings\.retry\.retryTimes/)
        assert.throws(() => createRequester({ source: 'a', timers: {} }), /^Error: invalid settings\.timers/)
        assert.throws(() => createRequester({ source: 'a', inflight: 0 }), /^Error: invalid settings\.inflight/)
    })

})

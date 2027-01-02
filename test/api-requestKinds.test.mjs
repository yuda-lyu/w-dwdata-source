import assert from 'assert/strict'
import { createRequester } from '../src/WDwdataSource.mjs'
import { KINDS, REQ_KINDS } from '../src/request.mjs'
import { resetGates } from './tools/resetGates.mjs'
import { createFakeServer } from './tools/fakeServer.mjs'
import { createFakeTimers, traceAdvance, waitUntil } from './tools/fakeTimers.mjs'
import * as netGuard from './tools/netGuard.mjs'


//規格: sgud/rule/rulebook_request.md 之 SRC-REQ-13(settings.kinds: 來源自訂之分類名)、SRC-REQ-14(halt為'none': 只對invalidResponse有作用)、SRC-REQ-8(觀察事件: result與retry帶code; gate只在曾等待時)
//本機假伺服器(listen(0)); netGuard擋非本機之連線; 計時以假時鐘與事件推進


let MSG_KINDS = 'invalid settings.kinds: must be an array of at most 16 distinct names of 1 to 32 letters and digits starting with a letter, none of them a built-in kind'
let okClassify = () => ({ kind: 'ok', result: 1 })
let names = (n) => Array.from({ length: n }, (_, i) => `k${i}`)


describe('api-requestKinds', function() {
    let s1 = null
    let logs = []

    before(async function() {
        netGuard.install()
        s1 = await createFakeServer((rq) => ({ status: Number(rq.query.get('status') ?? 200), body: { path: rq.path } }))
    })

    after(async function() {
        await s1.close()
        assert.deepEqual(netGuard.uninstall(), [])
    })

    beforeEach(function() {
        resetGates()
        s1.reqs.length = 0
        logs = []
    })

    let mk = (over = {}) => {
        let clock = createFakeTimers()
        let ev = []
        let rq = createRequester({ source: 'demo', timers: clock, onTrace: traceAdvance(clock, ev), log: (msg) => logs.push(msg), retry: { retryTimes: 2, timeRetry: 1000, timeRetryMax: 60000 }, ...over })
        return { clock, ev, rq }
    }
    let of = (ev, type) => ev.filter((e) => e.type === type)
    let errOf = (kinds, more = {}) => {
        try {
            createRequester({ source: 'demo', kinds, ...more })
        }
        catch (err) {
            return err.message
        }
        return null
    }

    describe('settings.kinds之檢測', function() {
        let throwing = (i) => {
            let a = ['a1', 'b1']
            Object.defineProperty(a, i, {
                enumerable: true,
                get: () => {
                    throw new Error('getter')
                }
            })
            return a
        }
        let revoked = () => {
            let p = Proxy.revocable(['banned'], {})
            p.revoke()
            return p.proxy
        }
        let invalids = [
            ['字串', 'banned'], ['數字', 1], ['布林值', true], ['物件', { 0: 'banned', length: 1 }], ['Set', new Set(['banned'])], ['函數', () => ['banned']],
            ['有空位', ['a1', , 'b1']], //eslint-disable-line no-sparse-arrays
            ['含undefined', ['a1', undefined]], ['含null', [null]], ['含數字', [1]], ['含物件', [{}]], ['含String物件', [new String('banned')]], //eslint-disable-line no-new-wrappers
            ['空字串', ['']], ['純空白', [' ']], ['含空白', ['site down']], ['尾端空白', ['banned ']], ['尾端換行', ['banned\n']],
            ['數字起首', ['1banned']], ['含底線', ['site_down']], ['含連字號', ['site-down']], ['含點', ['a.b']], ['非ASCII', ['維護']], ['全形英文', ['\uff41bc']],
            ['33字元', ['a'.repeat(33)]], ['重複', ['banned', 'banned']], ['17個', names(17)],
            ['元素讀取即拋錯', throwing(1)], ['已撤銷之Proxy', revoked()],
        ]
        for (let [name, v] of invalids) {
            it(`無效者同步拋固定訊息(不帶值): ${name}`, function() {
                assert.equal(errOf(v), MSG_KINDS)
            })
        }

        it('無效者同步拋固定訊息: 與任一內建分類同名(含請求端自己之結果stopped、notRequested、invalidRequest)', function() {
            let want = ['ok', 'empty', 'invalidResponse', 'unknownFormat', 'badRequest', 'notFound', 'rateLimited', 'blocked', 'httpError', 'network', 'timeout', 'tooLarge', 'notRequested', 'stopped', 'invalidRequest']
            assert.deepEqual([...REQ_KINDS].sort(), [...want].sort(), '內建者之全集')
            assert.deepEqual([...KINDS].sort(), want.slice(0, 12).sort(), '來源可直接回傳者')
            for (let k of want) {
                assert.equal(errOf([k]), MSG_KINDS, k)
                assert.equal(errOf(['banned', k]), MSG_KINDS, k)
            }
        })

        it('無效者同步拋固定訊息: 鍵之讀取即拋錯', function() {
            let s = Object.defineProperty({ source: 'demo' }, 'kinds', {
                enumerable: true,
                get: () => {
                    throw new Error('getter')
                }
            })
            assert.throws(() => createRequester(s), { message: MSG_KINDS })
        })

        it('有效者照收: 未給、null、空陣列、1字元、32字元、大小寫不同於內建者、16個', function() {
            for (let v of [undefined, null, [], ['a'], ['Z9'], ['a'.repeat(32)], ['OK', 'Blocked'], names(16), Object.freeze(['banned'])]) {
                assert.equal(errOf(v), null, String(v))
            }
        })
    })

    it('已宣告之名稱: classify與classifyStatus皆可回傳, 原樣出現於回傳、result、retry、halt、done事件與紀錄', async function() {
        for (let via of ['classify', 'classifyStatus']) {
            resetGates()
            logs = []
            let c = () => ({ kind: 'maintenance', code: 'M1', retry: true })
            let { ev, rq } = mk({ kinds: ['maintenance', 'banned'], ...(via === 'classifyStatus' ? { classifyStatus: c } : {}) })
            let r = await rq.fetch({ url: `${s1.base}a` }, via === 'classify' ? c : okClassify)
            assert.deepEqual([r.kind, r.code, r.httpStatus, r.attempts, r.halted, r.haltScope], ['maintenance', 'M1', 200, 3, false, null], via)
            assert.deepEqual(of(ev, 'result').map((e) => [e.n, e.kind]), [[1, 'maintenance'], [2, 'maintenance'], [3, 'maintenance']])
            assert.deepEqual(of(ev, 'retry').map((e) => [e.n, e.kind]), [[1, 'maintenance'], [2, 'maintenance']])
            assert.deepEqual(of(ev, 'done').map((e) => [e.kind, e.attempts]), [['maintenance', 3]])
            assert.deepEqual(logs, ['retry 1/2 after 1000ms, kind[maintenance] status[200]', 'retry 2/2 after 3000ms, kind[maintenance] status[200]'])
        }
        resetGates()
        let { ev, rq } = mk({ kinds: ['maintenance', 'banned'], classifyStatus: () => ({ kind: 'banned', halt: 'key' }) })
        let r = await rq.fetch({ url: `${s1.base}a` }, okClassify)
        assert.deepEqual([r.kind, r.attempts, r.halted, r.haltScope], ['banned', 1, true, 'key'])
        assert.deepEqual(of(ev, 'halt').map((e) => [e.kind, e.scope]), [['banned', 'key']])
    })

    it('未宣告之名稱照舊歸unknownFormat(code為kind): 未給kinds者, 與宣告他名者; 名稱區分大小寫; 請求端自己之結果不得由來源回傳', async function() {
        for (let [kinds, kind] of [[undefined, 'banned'], [null, 'banned'], [[], 'banned'], [['maintenance'], 'banned'], [['banned'], 'Banned'], [['banned'], 'stopped'], [['banned'], 'notRequested'], [['banned'], 'invalidRequest']]) {
            for (let via of ['classify', 'classifyStatus']) {
                resetGates()
                let c = () => ({ kind, retry: true, halt: 'key', code: 'X' })
                let { rq } = mk({ kinds, ...(via === 'classifyStatus' ? { classifyStatus: c } : {}) })
                let r = await rq.fetch({ url: `${s1.base}a` }, via === 'classify' ? c : okClassify)
                assert.deepEqual([r.kind, r.code, r.attempts, r.halted], ['unknownFormat', 'kind', 1, false], `${via} ${kind}`)
            }
        }
    })

    it('kinds於建立時取複本: 建立後改動所給之陣列不影響; 各請求端各自宣告, 互不影響', async function() {
        let kinds = ['banned']
        let a = mk({ kinds })
        kinds[0] = 'maintenance'
        kinds.push('other')
        let kindOf = async (rq, kind) => (await rq.fetch({ url: `${s1.base}a` }, () => ({ kind }))).kind
        assert.equal(await kindOf(a.rq, 'banned'), 'banned')
        assert.equal(await kindOf(a.rq, 'maintenance'), 'unknownFormat')
        assert.equal(await kindOf(a.rq, 'other'), 'unknownFormat')
        assert.equal(await kindOf(mk().rq, 'banned'), 'unknownFormat')
    })

    it('自訂分類用盡重試不自行停抓(即使HTTP 429、403), 只依其halt; 同鍵之其後請求照送', async function() {
        for (let status of [200, 403, 429, 503]) {
            resetGates()
            let { rq } = mk({ kinds: ['maintenance'], classifyStatus: (s, h, body) => (body.toString('utf8').includes('/a') ? { kind: 'maintenance', retry: true } : null) })
            let r = await rq.fetch({ url: `${s1.base}a?status=${status}` }, okClassify)
            assert.deepEqual([r.kind, r.httpStatus, r.attempts, r.halted, r.haltScope], ['maintenance', status, 3, false, null])
            assert.equal((await rq.fetch({ url: `${s1.base}b` }, okClassify)).kind, 'ok', `${status} 同鍵其後照送`)
        }
        for (let [halt, scope] of [['key', 'key'], ['source', 'source'], ['none', null], ['other', null], [undefined, null]]) {
            resetGates()
            let { rq } = mk({ kinds: ['banned'] })
            let r = await rq.fetch({ url: `${s1.base}a` }, () => ({ kind: 'banned', retry: true, halt }))
            assert.deepEqual([r.kind, r.attempts, r.halted, r.haltScope], scope === null ? ['banned', 3, false, null] : ['banned', 1, true, scope], String(halt))
            let n = s1.reqs.length
            let r2 = await rq.fetch({ url: `${s1.base}b` }, okClassify)
            assert.deepEqual([r2.kind, s1.reqs.length - n], scope === null ? ['ok', 1] : ['notRequested', 0], String(halt))
        }
    })

    it('自訂分類不帶出result與body; 內建之ok與empty照舊帶出', async function() {
        let { rq } = mk({ kinds: ['maintenance'] })
        let get = async (kind) => {
            let r = await rq.fetch({ url: `${s1.base}a` }, () => ({ kind, result: { x: 1 } }))
            return [r.kind, r.result, Buffer.isBuffer(r.body)]
        }
        assert.deepEqual(await get('maintenance'), ['maintenance', null, false])
        assert.deepEqual(await get('ok'), ['ok', { x: 1 }, true])
        assert.deepEqual(await get('empty'), ['empty', { x: 1 }, true])
    })

    it('halt為none: invalidResponse用盡重試後不停抓, 同鍵之其後請求照送; 對照: 不帶者用盡即停抓', async function() {
        for (let via of ['classify', 'classifyStatus']) {
            for (let [halt, halted] of [['none', false], [undefined, true], [null, true], ['None', true], ['key', true]]) {
                resetGates()
                let c = (...a) => (a[a.length - 1] !== undefined ? { kind: 'invalidResponse', retry: true, halt, code: 'html' } : null)
                let { ev, rq } = mk(via === 'classifyStatus' ? { classifyStatus: (s, h, b) => (b.toString('utf8').includes('/a') ? c(1) : null) } : {})
                let r = await rq.fetch({ url: `${s1.base}a` }, via === 'classify' ? () => c(1) : okClassify)
                assert.deepEqual([r.kind, r.code, r.attempts, r.halted, r.haltScope], ['invalidResponse', 'html', halt === 'key' ? 1 : 3, halted, halted ? 'key' : null], `${via} ${halt}`)
                assert.equal(of(ev, 'halt').length, halted ? 1 : 0)
                assert.equal((await rq.fetch({ url: `${s1.base}b` }, okClassify)).kind, halted ? 'notRequested' : 'ok', `${via} ${halt}`)
            }
        }
    })

    it('halt為none對rateLimited與blocked不生效: 用盡重試照舊停抓(來源已明示限制, 使用端不得略過)', async function() {
        for (let kind of ['rateLimited', 'blocked']) {
            for (let via of ['classify', 'classifyStatus']) {
                resetGates()
                let c = () => ({ kind, retry: true, halt: 'none' })
                let { ev, rq } = mk(via === 'classifyStatus' ? { classifyStatus: c } : {})
                let r = await rq.fetch({ url: `${s1.base}a` }, via === 'classify' ? c : okClassify)
                assert.deepEqual([r.kind, r.attempts, r.halted, r.haltScope], [kind, 3, true, 'key'], via)
                assert.deepEqual(of(ev, 'halt').map((e) => [e.kind, e.scope]), [[kind, 'key']])
                let n = s1.reqs.length
                assert.equal((await rq.fetch({ url: `${s1.base}b` }, okClassify)).kind, 'notRequested')
                assert.equal(s1.reqs.length, n)
            }
        }
    })

    it('classifyStatus之回傳未帶retryAfter者, 取回應之Retry-After(秒數; HTTP日期依時鐘之現在): 503之自訂分類依其值等待', async function() {
        //規格: SRC-REQ-3(Retry-After)、SRC-REQ-13(自訂分類照舊適用重試之等待)
        for (let [header, want] of [['5', 5000], ['Thu, 01 Jan 2026 00:00:07 GMT', 7000], [null, 1000]]) { //假時鐘之起點為2026-01-01T00:00:00Z
            let n = 0
            let srv = await createFakeServer(() => (++n === 1 ? { status: 503, headers: header === null ? {} : { 'Retry-After': header }, body: {} } : { body: {} }))
            try {
                let { ev, rq } = mk({ kinds: ['maintenance'], classifyStatus: (status) => (status === 503 ? { kind: 'maintenance', retry: true } : null) })
                let r = await rq.fetch({ url: `${srv.base}a` }, okClassify)
                assert.deepEqual([r.kind, r.attempts], ['ok', 2], String(header))
                assert.deepEqual(of(ev, 'retry').map((e) => [e.kind, e.ms]), [['maintenance', want]], String(header))
            }
            finally {
                await srv.close()
            }
        }
    })

    it('result與retry事件帶該次分類之code(無則null), 其他事件不帶; 通用之HTTP分類與連線失敗者亦同', async function() {
        let codes = ['E1', undefined, 'E3']
        let { ev, rq } = mk()
        let i = 0
        let r = await rq.fetch({ url: `${s1.base}a` }, () => ({ kind: 'httpError', retry: true, code: codes[i++] }))
        assert.equal(r.code, 'E3')
        assert.deepEqual(of(ev, 'result').map((e) => ({ ...e })), ['E1', null, 'E3'].map((code, k) => ({ type: 'result', n: k + 1, kind: 'httpError', httpStatus: 200, code })))
        assert.deepEqual(of(ev, 'retry').map((e) => ({ ...e })), [{ type: 'retry', n: 1, ms: 1000, kind: 'httpError', code: 'E1' }, { type: 'retry', n: 2, ms: 3000, kind: 'httpError', code: null }])
        for (let e of ev) {
            assert.equal(Object.hasOwn(e, 'code'), e.type === 'result' || e.type === 'retry', e.type)
        }

        //通用之HTTP分類: 事件之code與回傳之code相同
        let b = mk()
        let rb = await b.rq.fetch({ url: `${s1.base}a?status=500` }, okClassify)
        assert.deepEqual(of(b.ev, 'result').map((e) => [e.kind, e.code]), Array(3).fill(['httpError', rb.code]))

        //連線失敗: 代碼為錯誤碼
        let gone = await createFakeServer(() => ({}))
        let base = gone.base
        await gone.close()
        let c = mk()
        let rc = await c.rq.fetch({ url: `${base}a` }, okClassify)
        assert.equal(rc.kind, 'network')
        assert.equal(rc.code, 'ECONNREFUSED')
        assert.deepEqual(of(c.ev, 'result').map((e) => e.code), Array(3).fill('ECONNREFUSED'))
        assert.deepEqual(of(c.ev, 'retry').map((e) => e.code), Array(2).fill('ECONNREFUSED'))
    })

    it('gate事件只在該次送出前曾有wait事件時送出, 並置於其後: 未曾等待者不送(真時鐘亦同); 只等待同鍵在途之請求結束者兩者皆不送', async function() {
        //真時鐘: 取得許可本身之耗時不是等待
        let ev = []
        let real = createRequester({ source: 'demo', onTrace: (e) => ev.push(e) })
        for (let i = 0; i < 10; i++) {
            assert.equal((await real.fetch({ url: `${s1.base}a` }, okClassify)).kind, 'ok')
        }
        assert.deepEqual([of(ev, 'attempt').length, of(ev, 'wait').length, of(ev, 'gate').length], [10, 0, 0])

        //曾等待者: 第2次起各一則, 毫秒數為實際等待者
        let c = mk({ timeRequestGap: 500 })
        for (let i = 0; i < 3; i++) {
            await c.rq.fetch({ url: `${s1.base}a` }, okClassify)
        }
        assert.deepEqual(c.ev.filter((e) => ['wait', 'gate', 'attempt'].includes(e.type)).map((e) => [e.type, e.ms]), [['attempt', undefined], ['wait', 500], ['gate', 500], ['attempt', undefined], ['wait', 500], ['gate', 500], ['attempt', undefined]])

        //只等待在途者結束: 另一請求扣住回應, 放行後才送出
        let go = null
        let hold = new Promise((resolve) => {
            go = resolve
        })
        s1.setRoute((rq) => (rq.path === '/hold' ? hold.then(() => ({ body: {} })) : { body: {} }))
        let d = mk()
        let p1 = d.rq.fetch({ url: `${s1.base}hold` }, okClassify)
        await waitUntil(() => s1.reqs.some((q) => q.path === '/hold'))
        let p2 = d.rq.fetch({ url: `${s1.base}after` }, okClassify)
        d.clock.advance(1234)
        assert.equal(s1.reqs.some((q) => q.path === '/after'), false)
        go()
        assert.deepEqual([(await p1).kind, (await p2).kind], ['ok', 'ok'])
        assert.deepEqual([of(d.ev, 'attempt').length, of(d.ev, 'wait').length, of(d.ev, 'gate').length], [2, 0, 0])
    })

})

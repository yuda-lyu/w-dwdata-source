import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { runSave, runDownload, runRead, readRun, readerOf, createRequester, createSync, defineAdapter, RUN_KEYS } from '../src/WDwdataSource.mjs'
import { HOOKS } from '../src/adapter.mjs'
import { resetGates } from './tools/resetGates.mjs'
import { createFakeServer } from './tools/fakeServer.mjs'
import { createFakeTimers, traceAdvance, waitUntil } from './tools/fakeTimers.mjs'
import { makeDailyAdapter, dailyRoute, makeMonthlyAdapter, monthlyRoute, genDaily } from './tools/toyAdapters.mjs'
import * as netGuard from './tools/netGuard.mjs'


//規格: sgud/rule/rulebook_contract.md 之 SRC-CB-1(可等待者: 給成async與同步者結果相同, 拒絕同拋錯)、SRC-CB-2(必須同步者: 收到thenable即以固定訊息拒絕, 不當成一般值)、SRC-CB-3(回傳不影響結果者: 其拒絕不成為未處理之拒絕)、SRC-CB-4(thenable之then只讀一次, 其拒絕標記為已處理)
//玩具來源為合成資料(test/tools/toyAdapters.mjs); 本機假伺服器計請求次數


let fdRoot = path.resolve('./test/_tmp/api-callbacks')
let DEF = { timeRequestGap: 0, timeRequest: 30000, timeGrace: 0, userAgent: null }
let rsOf = (opt = {}) => readRun(readerOf('w-dwdata-source', 'test', opt, RUN_KEYS), DEF)
let DAYS = ['2025-12-30', '2025-12-31', '2026-01-02', '2026-01-05']
let okClassify = (body) => ({ kind: 'ok', result: body.toString('utf8') })
let pick = (a) => Object.fromEntries(HOOKS.filter((k) => a[k] !== null && a[k] !== undefined).map((k) => [k, a[k]])) //鉤子之一般物件(供改寫個別鉤子後重新定義)
let tick = () => new Promise((resolve) => setImmediate(resolve))


//thenableOf, 非原生之thenable: 計then之讀取次數; how為'resolve'或'reject'
let thenableOf = (how, v, cnt) => {
    let o = {}
    Object.defineProperty(o, 'then', {
        get: () => {
            cnt.n++
            return (res, rej) => (how === 'resolve' ? res(v) : rej(v))
        },
    })
    return o
}


//withUnhandled, 執行fn並收集其間未處理之拒絕
let withUnhandled = async (fn) => {
    let got = []
    let h = (err) => got.push(String(err && err.message))
    process.on('unhandledRejection', h)
    try {
        await fn()
        await tick()
        await tick()
    }
    finally {
        process.off('unhandledRejection', h)
    }
    return got
}


describe('api-callbacks', function() {
    let s1 = null
    let st = null
    let origLog = console.log

    before(async function() {
        netGuard.install()
        s1 = await createFakeServer((rq) => st.route(rq))
        fs.rmSync(fdRoot, { recursive: true, force: true })
    })

    after(async function() {
        await s1.close()
        fs.rmSync(fdRoot, { recursive: true, force: true })
        assert.deepEqual(netGuard.uninstall(), [])
    })

    beforeEach(function() {
        resetGates()
        st = { over: { '2025-12-31': { body: { empty: 'unconfirmed' } } }, rowsPer: (d) => (d === '2026-01-02' ? 0 : 3) }
        st.route = dailyRoute(st)
        s1.reqs.length = 0
        console.log = () => {}
    })

    afterEach(function() {
        console.log = origLog
        s1.releaseAll()
    })

    let seq = 0
    let newRoot = () => path.join(fdRoot, `r${++seq}`)
    let settingsOf = (root, over = {}) => ({ root, endpoints: { toyd: s1.base, toym: s1.base }, from: null, to: null, refetchDays: [], refetchRecent: 0, recheckMissing: false, run: rsOf(), ...over })

    //dailyOf, 日單位之鉤子: 末日恆開放; today見於obtain者記入seen; over改寫個別鉤子(k為'dayOf'者改寫clock)
    let dailyOf = (seen, wrapK, wrap) => {
        let a = makeDailyAdapter({ days: DAYS })
        let d = pick(a)
        d.isOpen = (u) => u.key === '2026-01-05'
        d.obtain = async (u, env) => {
            seen.push(env.today)
            return a.obtain(u, env)
        }
        if (wrapK === 'dayOf') {
            d.clock = { dayOf: wrap(a.clock.dayOf), midnightOf: a.clock.midnightOf }
        }
        else if (wrapK) {
            d[wrapK] = wrap(d[wrapK])
        }
        return defineAdapter(d)
    }

    //scenarioDaily, 日單位(replace): 首存 → 再存(指定重抓一日、重驗缺列與未確認者、開放者) → 讀取 → 下載; 回傳各步之結果、事件、請求與所見之today
    let scenarioDaily = async (wrapK, wrap, firstPlain = false) => {
        resetGates()
        s1.reqs.length = 0
        let root = newRoot()
        let seen = []
        let ev = []
        let timers = createFakeTimers({ now: Date.parse('2026-01-05T12:00:00Z') })
        let run = rsOf({ onTrace: (e) => ev.push({ ...e }) })
        let a = dailyOf(seen, wrapK, wrap)
        let a0 = firstPlain ? dailyOf(seen, null, null) : a
        let keep = (r) => ({ ...r, fd: '' })
        let r1 = keep(await runSave([{ adapter: a0, datasets: ['rows'] }], settingsOf(root, { run, timers })))
        timers.advance(1000)
        let r2 = keep(await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { run, timers, refetchDays: ['2025-12-30'], recheckMissing: true })))
        let r3 = keep(await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { run, timers })))
        let rd = await runRead(a, { root, from: '2025-12-31', to: '2026-01-05', dataset: 'rows', codes: null }).catch((err) => err.message)
        let rAll = await runRead(a, { root, from: null, to: null, dataset: 'sum', codes: null }).catch((err) => err.message)
        let dl = await runDownload(a, { endpoint: s1.base, from: DAYS[0], to: DAYS[3], dataset: 'rows', run, timers })
        return { r1, r2, r3, rd, rAll, dl, ev, seen, reqs: s1.reqs.map((q) => q.path) }
    }

    //scenarioMonthly, 月單位(merge): 首存 → 改一值、加一日後再存(當月開放) → 讀取
    let scenarioMonthly = async (wrapK, wrap, firstPlain = false) => {
        resetGates()
        s1.reqs.length = 0
        let root = newRoot()
        let stm = { data: genDaily('2025-12-30', '2026-01-10') }
        st = { route: monthlyRoute(stm) }
        let ev = []
        let timers = createFakeTimers({ now: Date.parse('2026-01-10T12:00:00Z') })
        let run = rsOf({ onTrace: (e) => ev.push({ ...e }) })
        let a0 = makeMonthlyAdapter({ firstDay: '2025-12-30' })
        let a = a0
        if (wrapK) {
            let d = pick(a0)
            d[wrapK] = wrap(d[wrapK])
            a = defineAdapter(d)
        }
        let keep = (r) => ({ ...r, fd: '' })
        let r1 = keep(await runSave([{ adapter: firstPlain ? a0 : a, datasets: ['value'] }], settingsOf(root, { run, timers })))
        stm.data = [...genDaily('2025-12-30', '2026-01-11').map((x) => (x.day === '2026-01-03' ? { ...x, v: 7 } : x))]
        timers.advance(86400000)
        let r2 = keep(await runSave([{ adapter: a, datasets: ['value'] }], settingsOf(root, { run, timers })))
        let rd = await runRead(a, { root, from: null, to: null, dataset: 'value', codes: null }).catch((err) => err.message)
        return { r1, r2, rd, ev, reqs: s1.reqs.map((q) => q.path) }
    }

    let AWAITED_DAILY = ['bucketOf', 'dayOf', 'keysOf', 'unitKeyOfDay', 'isUnitKey', 'isOpen', 'classifyEmpty', 'checkStored', 'isMissing', 'rowsOf']
    let AWAITED_MONTHLY = ['keysOf', 'mergeBodies', 'isOpen', 'isUnitKey', 'checkStored', 'rowsOf'] //unitKeyOfDay與isMissing之結果於此情境不影響輸出, 由日單位之情境與〈首存、略過…皆記入missing〉驗

    describe('可等待之鉤子', function() {

        it('對照: 情境確實用到各鉤子之結果(指定重抓、缺列、未確認、開放、合併皆發生)', async function() {
            let b = await scenarioDaily(null, null)
            assert.equal(b.r1.status, 'saved')
            assert.deepEqual(b.r1.missing, [{ dataset: 'rows', unit: '2025-12-31' }, { dataset: 'rows', unit: '2026-01-02' }])
            assert.deepEqual(b.reqs.slice(4, 8), DAYS.map((d) => `/d/${d}`), '第二輪四日皆重取: 指定、未確認、缺列、開放')
            assert.deepEqual(b.reqs.slice(8, 9), ['/d/2026-01-05'], '第三輪只有開放者')
            assert.equal(b.rd.rows.length, 3)
            assert.deepEqual(b.rd.missing, ['2025-12-31', '2026-01-02'])
            assert.equal(b.rAll.rows.length, 3)
            assert.equal(b.dl.rows.length, 6)
            assert.ok(b.seen.length > 0 && b.seen.every((v) => v === '2026-01-05'))
            st = null
            let m = await scenarioMonthly(null, null)
            assert.deepEqual(m.r2.added.map((x) => [x.unit, x.n]), [['2026-01', 1]])
            assert.deepEqual(m.r2.changed.map((x) => [x.unit, x.n]), [['2026-01', 1]])
            assert.equal(m.rd.rows.length, 13)
        })

        for (let k of AWAITED_DAILY) {
            it(`${k}給成async: 存檔、讀取、下載之結果、事件與請求之次序皆與同步者相同`, async function() {
                let b = await scenarioDaily(null, null)
                let r = await scenarioDaily(k, (f) => async (...a) => {
                    await tick()
                    return f(...a)
                })
                assert.deepEqual(r, b)
            })
        }

        for (let k of AWAITED_MONTHLY) {
            it(`merge之${k}給成async: 結果、事件與請求之次序皆與同步者相同`, async function() {
                let b = await scenarioMonthly(null, null)
                let r = await scenarioMonthly(k, (f) => async (...a) => {
                    await tick()
                    return f(...a)
                })
                assert.deepEqual(r, b)
            })
        }

        for (let k of AWAITED_DAILY.filter((v) => v !== 'dayOf')) {
            it(`${k}之非同步拒絕與同步拋錯之結果相同, 不成為未處理之拒絕`, async function() {
                let b = await scenarioDaily(k, () => () => {
                    throw new Error('hook')
                }, true)
                let r = null
                let un = await withUnhandled(async () => {
                    r = await scenarioDaily(k, () => async () => {
                        throw new Error('hook')
                    }, true)
                })
                assert.deepEqual(un, [])
                assert.deepEqual(r, b)
            })
        }

        for (let k of ['mergeBodies', 'keysOf']) {
            it(`merge之${k}之非同步拒絕與同步拋錯之結果相同, 不成為未處理之拒絕`, async function() {
                let b = await scenarioMonthly(k, () => () => {
                    throw new Error('hook')
                }, true)
                let r = null
                let un = await withUnhandled(async () => {
                    r = await scenarioMonthly(k, () => async () => {
                        throw new Error('hook')
                    }, true)
                })
                assert.deepEqual(un, [])
                assert.deepEqual(r, b)
                assert.deepEqual(r.r2.failed.map((x) => x.kind), [k === 'keysOf' ? 'invalidKeys' : 'mergeError'])
            })
        }

        it('isMissing給成async: 首存、略過、內容未變、縮減與回空之單位皆記入missing(replace與merge)', async function() {
            let D = '2025-12-30'
            let a = defineAdapter({ ...pick(makeDailyAdapter({ days: [D] })), isMissing: async () => true })
            let root = newRoot()
            let one = async (refetchDays) => {
                let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { refetchDays }))
                assert.deepEqual(r.missing, [{ dataset: 'rows', unit: D }])
                return [r.nSaved, r.nSkipped, r.nUnchanged, r.shrunk.map((x) => x.nNew)]
            }
            assert.deepEqual(await one([]), [1, 0, 0, []], '首存')
            assert.deepEqual(await one([]), [0, 1, 0, []], '略過')
            assert.deepEqual(await one([D]), [0, 0, 1, []], '內容未變')
            st.rowsPer = () => 2
            assert.deepEqual(await one([D]), [0, 0, 0, [2]], '縮減')
            st.over[D] = { body: { empty: 'closed' } }
            assert.deepEqual(await one([D]), [0, 0, 0, [0]], '回空')

            let m = defineAdapter({ ...pick(makeMonthlyAdapter({ firstDay: D })), isMissing: async () => true })
            let rootM = newRoot()
            let timers = createFakeTimers({ now: Date.parse('2026-01-10T12:00:00Z') })
            st = { route: monthlyRoute({ data: genDaily(D, '2026-01-10') }) }
            for (let want of [[2, 0, 0], [0, 1, 1]]) { //第二輪: 已結束之月略過, 當月重取而內容未變
                let r = await runSave([{ adapter: m, datasets: ['value'] }], settingsOf(rootM, { timers }))
                assert.deepEqual([r.nSaved, r.nSkipped, r.nUnchanged], want)
                assert.deepEqual(r.missing.map((x) => x.unit).sort(), ['2025-12', '2026-01'])
            }
        })

        it('dayOf之非同步拒絕: 列舉失敗(同同步拋錯), 不送請求', async function() {
            for (let f of [() => {
                throw new Error('hook')
            }, async () => {
                throw new Error('hook')
            }]) {
                let a = dailyOf([], 'dayOf', () => f)
                let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(newRoot()))
                assert.deepEqual(r.failed.map((x) => x.kind), ['listError'])
            }
            assert.equal(s1.reqs.length, 0)
        })

        it('重驗缺列(recheckMissing)時isMissing拒絕者視為須重取(同拋錯)', async function() {
            let root = newRoot()
            await runSave([{ adapter: makeDailyAdapter({ days: ['2025-12-30'] }), datasets: ['rows'] }], settingsOf(root))
            let d = pick(makeDailyAdapter({ days: ['2025-12-30'] }))
            d.isMissing = async () => {
                throw new Error('hook')
            }
            s1.reqs.length = 0
            await runSave([{ adapter: defineAdapter(d), datasets: ['rows'] }], settingsOf(root, { recheckMissing: true }))
            assert.deepEqual(s1.reqs.map((q) => q.path), ['/d/2025-12-30'])
        })

        it('env.readStored經async之鉤子仍取得已存之完整內容', async function() {
            let root = newRoot()
            let got = []
            let mk = (async_) => {
                let a = makeDailyAdapter({ days: ['2025-12-30'] })
                let d = pick(a)
                d.isOpen = () => true
                if (async_) {
                    d.bucketOf = async (k) => k.slice(0, 4)
                    d.checkStored = async (...v) => a.checkStored(...v)
                }
                d.obtain = async (u, env) => {
                    let p = await env.readStored(u.key)
                    got.push(p === null ? null : p.rows.length)
                    return a.obtain(u, env)
                }
                return defineAdapter(d)
            }
            for (let v of [false, false, true]) {
                await runSave([{ adapter: mk(v), datasets: ['rows'] }], settingsOf(root))
            }
            assert.deepEqual(got, [null, 3, 3])
        })

        it('開放中而內容未變者以新取得時刻再問之isOpen亦等待其結果: 轉為false者只更新表頭, 其後不再重取', async function() {
            let root = newRoot()
            let timers = createFakeTimers({ now: Date.parse('2025-12-30T12:00:00Z') })
            let d = pick(makeDailyAdapter({ days: ['2025-12-30'] }))
            d.isOpen = async (u, env, stored) => stored.fetchedAt === null || stored.fetchedAt.slice(0, 10) <= u.key
            let a = defineAdapter(d)
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { timers }))
            timers.advance(2 * 86400000)
            let ev = []
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { timers, run: rsOf({ onTrace: (e) => ev.push(e) }) }))
            assert.equal(r.nUnchanged, 1)
            assert.deepEqual(ev.filter((e) => e.type === 'unit').map((e) => e.state), ['refreshed'])
            s1.reqs.length = 0
            let r2 = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { timers }))
            assert.equal(r2.nSkipped, 1)
            assert.equal(s1.reqs.length, 0)
        })

        it('非原生之thenable亦等待其結果, then只讀一次', async function() {
            let d = pick(makeDailyAdapter({ days: ['2025-12-30'] }))
            let cnt = { n: 0 }
            let calls = 0
            d.isUnitKey = () => {
                calls++
                return thenableOf('resolve', true, cnt)
            }
            let r = await runSave([{ adapter: defineAdapter(d), datasets: ['rows'] }], settingsOf(newRoot()))
            assert.equal(r.nSaved, 1)
            assert.ok(calls > 0)
            assert.equal(cnt.n, calls)
        })

    })

    describe('必須同步之回呼', function() {

        let mk = (over = {}) => {
            let clock = createFakeTimers()
            let ev = []
            let rq = createRequester({ source: 'demo', timers: clock, onTrace: traceAdvance(clock, ev), retry: { retryTimes: 3, timeRetry: 1000, timeRetryMax: 60000 }, ...over })
            return { clock, ev, rq }
        }

        it('gateKeyOf回傳Promise(履行或拒絕)者不送出: invalidRequest、code為gateKeyOf, 不改用主機', async function() {
            for (let f of [async () => 'k', async () => {
                throw new Error('hook')
            }]) {
                let un = await withUnhandled(async () => {
                    let { rq, ev } = mk({ gateKeyOf: f })
                    let r = await rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, okClassify)
                    assert.deepEqual([r.kind, r.code, r.attempts, r.key], ['invalidRequest', 'gateKeyOf', 0, null])
                    assert.deepEqual(ev, [])
                })
                assert.deepEqual(un, [])
            }
            assert.equal(s1.reqs.length, 0)
            //對照: 同步拋錯或非字串者仍用主機
            for (let f of [() => {
                throw new Error('hook')
            }, () => 5, () => '', () => null]) {
                let r = await mk({ gateKeyOf: f }).rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, okClassify)
                assert.deepEqual([r.kind, r.key], ['ok', s1.host])
            }
        })

        it('鉤子之gateKeyOf給成async: 各單位記為invalidRequest, 不送請求', async function() {
            let d = pick(makeDailyAdapter({ days: DAYS.slice(0, 2) }))
            d.gateKeyOf = async () => 'k'
            let a = defineAdapter(d)
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(newRoot()))
            assert.deepEqual(r.failed.map((x) => [x.unit, x.kind, x.attempts]), [[DAYS[0], 'invalidRequest', 0], [DAYS[1], 'invalidRequest', 0]])
            let dl = await runDownload(a, { endpoint: s1.base, from: DAYS[0], to: DAYS[1], dataset: 'rows', run: rsOf() })
            assert.deepEqual([dl.ok, dl.kind], [false, 'invalidRequest'])
            assert.equal(s1.reqs.length, 0)
        })

        it('classify與classifyStatus回傳Promise(履行或拒絕)者: unknownFormat而code指明該回呼, 不重試', async function() {
            let fs1 = [async () => ({ kind: 'ok', result: 1 }), async () => {
                throw new Error('hook')
            }]
            for (let f of fs1) {
                let un = await withUnhandled(async () => {
                    let r = await mk().rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, f)
                    assert.deepEqual([r.kind, r.code, r.attempts, r.httpStatus, r.result, r.body], ['unknownFormat', 'classifyAsync', 1, 200, null, null])
                    let r2 = await mk({ classifyStatus: f }).rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, okClassify)
                    assert.deepEqual([r2.kind, r2.code, r2.attempts, r2.httpStatus, r2.result, r2.body], ['unknownFormat', 'classifyStatusAsync', 1, 200, null, null])
                })
                assert.deepEqual(un, [])
            }
            assert.equal(s1.reqs.length, 4)
        })

        it('thenable之then只讀一次; 讀取then拋錯者依非thenable之既有規則', async function() {
            let cnt = { n: 0 }
            let r = await mk().rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, () => thenableOf('reject', new Error('x'), cnt))
            assert.deepEqual([r.code, cnt.n], ['classifyAsync', 1])
            let bad = {}
            Object.defineProperty(bad, 'then', {
                get: () => {
                    throw new Error('then')
                },
            })
            let r2 = await mk().rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, () => bad)
            assert.deepEqual([r2.kind, r2.code], ['unknownFormat', 'kind'])
            //then於呼叫時拋錯者亦不外洩
            let r3 = await mk().rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, () => ({
                then: () => {
                    throw new Error('then')
                },
            }))
            assert.deepEqual([r3.kind, r3.code], ['unknownFormat', 'classifyAsync'])
            //函數形之thenable亦同
            let fn = () => {}
            fn.then = (res) => res('k')
            let r4 = await mk({ gateKeyOf: () => fn }).rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, okClassify)
            assert.deepEqual([r4.kind, r4.code], ['invalidRequest', 'gateKeyOf'])
        })

        it('signal.stopped回傳Promise者: runSave與runDownload於連網與建夾之前reject固定訊息; 請求端回invalidRequest、code為signal', async function() {
            let msg = 'invalid signal.stopped: must be a function that returns a boolean, not a promise'
            for (let stopped of [async () => true, async () => false, async () => {
                throw new Error('hook')
            }]) {
                let un = await withUnhandled(async () => {
                    let a = makeDailyAdapter({ days: DAYS })
                    let root = newRoot()
                    await assert.rejects(runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root), { stopped }), (err) => err.message === msg)
                    assert.equal(fs.existsSync(root), false)
                    await assert.rejects(runDownload(a, { endpoint: s1.base, from: DAYS[0], to: DAYS[1], dataset: 'rows', run: rsOf() }, { stopped }), (err) => err.message === msg)
                    let r = await mk().rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, okClassify, { stopped })
                    assert.deepEqual([r.kind, r.code, r.attempts], ['invalidRequest', 'signal', 0])
                })
                assert.deepEqual(un, [])
            }
            assert.equal(s1.reqs.length, 0)
            //對照: 同步者照常; stopped拋錯者視為未停止(既有規則)
            let r = await mk().rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, okClassify, { stopped: () => false })
            assert.equal(r.kind, 'ok')
            let r2 = await mk().rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, okClassify, {
                stopped: () => {
                    throw new Error('hook')
                },
            })
            assert.equal(r2.kind, 'ok')
        })

        it('signal.stopped其後才回傳Promise者視為已停止: 不再送出請求', async function() {
            let late = false
            let d = pick(makeDailyAdapter({ days: DAYS }))
            let a0 = makeDailyAdapter({ days: DAYS })
            d.obtain = async (u, env) => {
                let o = await a0.obtain(u, env)
                late = true
                return o
            }
            let r = null
            let un = await withUnhandled(async () => {
                r = await runSave([{ adapter: defineAdapter(d), datasets: ['rows'] }], settingsOf(newRoot()), {
                    stopped: () => (late ? Promise.reject(new Error('hook')) : false),
                })
            })
            assert.equal(r.stopped, true)
            assert.equal(s1.reqs.length, 1)
            assert.deepEqual(un, [])
        })

        it('timers.now與timers.mono回傳Promise者: 各入口以固定訊息拒絕, 不送請求', async function() {
            let base = createFakeTimers()
            let a = makeDailyAdapter({ days: DAYS })
            for (let k of ['now', 'mono']) {
                for (let f of [async () => 0, async () => {
                    throw new Error('hook')
                }]) {
                    let un = await withUnhandled(async () => {
                        let timers = { ...base, [k]: f }
                        let is = (nm) => (err) => err.message === `invalid ${nm}.${k}: must be a function that returns a number, not a promise`
                        assert.throws(() => createRequester({ source: 'demo', timers }), is('settings.timers'))
                        assert.throws(() => createSync(async () => {}, { timeSyncInterval: 1000, label: 'demo', timers }), is('s.timers'))
                        await assert.rejects(runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(newRoot(), { timers })), is('settings.timers'))
                        await assert.rejects(runDownload(a, { endpoint: s1.base, from: DAYS[0], to: DAYS[1], dataset: 'rows', run: rsOf(), timers }), is('ctx.timers'))
                    })
                    assert.deepEqual(un, [])
                }
            }
            assert.equal(s1.reqs.length, 0)
        })

    })

    describe('回傳值不影響結果之回呼', function() {

        it('timers.timeout與timers.cancel之回傳為拒絕中之Promise者不成為未處理之拒絕; timeout之回傳原樣交回cancel', async function() {
            let base = createFakeTimers()
            let handles = []
            let cancelled = []
            let timers = {
                ...base,
                timeout: (fn, ms) => {
                    base.timeout(fn, ms)
                    let p = Promise.reject(new Error('timeout'))
                    handles.push(p)
                    return p
                },
                cancel: async (h) => {
                    cancelled.push(h)
                    throw new Error('cancel')
                },
            }
            let un = await withUnhandled(async () => {
                let rq = createRequester({ source: 'demo', timers })
                let r = await rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, okClassify)
                assert.equal(r.kind, 'ok')
            })
            assert.deepEqual(un, [])
            assert.equal(handles.length, 1)
            assert.equal(cancelled.length, 1)
            assert.ok(cancelled[0] === handles[0], '控制代碼原樣交回')
        })

        it('signal.onStop回傳Promise者等待其取消登記之函數: 等待結束後呼叫一次; 其拒絕與取消函數之拒絕皆不成為未處理之拒絕', async function() {
            let clock = createFakeTimers()
            let offs = 0
            let mkSignal = (how) => ({
                stopped: () => false,
                onStop: async () => {
                    await tick()
                    if (how === 'reject') {
                        throw new Error('onStop')
                    }
                    if (how === 'none') {
                        return undefined
                    }
                    return async () => {
                        offs++
                        throw new Error('off')
                    }
                },
            })
            for (let [how, want] of [['off', 1], ['reject', 0], ['none', 0]]) {
                offs = 0
                let un = await withUnhandled(async () => {
                    resetGates()
                    let rq = createRequester({ source: 'demo', timers: clock, onTrace: traceAdvance(clock) })
                    let r = await rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, okClassify, mkSignal(how))
                    assert.equal(r.kind, 'ok')
                    await tick()
                    await tick()
                })
                assert.deepEqual(un, [], how)
                assert.equal(offs, want, how) //一次送出只於排隊登記一次
            }
        })

        it('取消登記之函數(同步給予)回傳拒絕中之Promise者不成為未處理之拒絕', async function() {
            let offs = 0
            let un = await withUnhandled(async () => {
                let { rq } = mkRq()
                await rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, okClassify, {
                    stopped: () => false,
                    onStop: () => async () => {
                        offs++
                        throw new Error('off')
                    },
                })
            })
            assert.deepEqual(un, [])
            assert.equal(offs, 1)
        })

        let mkRq = () => {
            let clock = createFakeTimers()
            return { rq: createRequester({ source: 'demo', timers: clock, onTrace: traceAdvance(clock) }) }
        }

        it('createSync之各輪以signal.onStop所登記之回呼回傳拒絕中之Promise者: stop時與停止後才登記者皆不成為未處理之拒絕', async function() {
            let n = 0
            let cb = async () => {
                n++
                throw new Error('cb')
            }
            let sig = null
            let un = await withUnhandled(async () => {
                let sc = createSync((signal) => {
                    sig = signal
                    signal.onStop(cb)
                    return new Promise(() => {})
                }, { timeSyncInterval: 1000, label: 'demo', timers: createFakeTimers() })
                sc.run()
                await waitUntil(() => sig !== null)
                sc.stop()
                assert.equal(n, 1)
                sig.onStop(cb)
                assert.equal(n, 2)
            })
            assert.deepEqual(un, [])
        })

        it('createSync之各輪以signal.onStop所登記之回呼同步拋錯者: stop時與停止後才登記者皆不外流, 該輪之結果與其他回呼不受影響', async function() {
            //規格: SRC-SYNC-1、SRC-CB-3(以onStop登記之回呼不影響結果)
            let logs = []
            console.log = (...a) => logs.push(a.join(' '))
            let called = []
            let bad = (tag) => () => {
                called.push(tag)
                throw new Error('cb')
            }
            let sig = null
            let late = null
            let release = null
            let ended = null
            let gate = new Promise((resolve) => {
                release = resolve
            })
            let done = new Promise((resolve) => {
                ended = resolve
            })
            let sc = createSync(async (signal) => {
                try {
                    signal.onStop(bad('a'))
                    signal.onStop(() => called.push('b'))
                    sig = signal
                    await gate
                    late = signal.onStop(bad('late')) //已停止: 立即呼叫
                    return { status: 'stopped', kind: '' }
                }
                finally {
                    ended()
                }
            }, { timeSyncInterval: 1000, label: 'demo', timers: createFakeTimers() })
            sc.run()
            await waitUntil(() => sig !== null)
            sc.stop()
            assert.deepEqual(called, ['a', 'b'])
            release()
            await done
            await tick()
            assert.deepEqual(called, ['a', 'b', 'late'])
            assert.equal(typeof late, 'function')
            assert.equal(late(), undefined)
            assert.deepEqual(logs, []) //該輪不記為失敗(不印can not sync)
        })

    })

})

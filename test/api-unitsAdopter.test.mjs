import assert from 'assert'
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { runSave, runDownload, runRead, readRun, readerOf, defineAdapter, RUN_KEYS } from '../src/WDwdataSource.mjs'
import { HOOKS } from '../src/adapter.mjs'
import { resetGates } from './tools/resetGates.mjs'
import { createFakeServer } from './tools/fakeServer.mjs'
import { createFakeTimers } from './tools/fakeTimers.mjs'
import { makeDailyAdapter, dailyRoute, makeMonthlyAdapter, monthlyRoute, makeYearlyAdapter, yearlyRoute, genDaily, valOf } from './tools/toyAdapters.mjs'
import * as netGuard from './tools/netGuard.mjs'


//規格: sgud/rule/rulebook_contract.md 之 SRC-REQ-7(同一注入之時鐘於多次呼叫共用節制與冷卻; R3)、SRC-UNIT-2(不合格之已存檔無從重建者不覆寫、記unrepaired; R8)、SRC-UNIT-8(env.fetch之標籤、env.shared、env.stored; R2、R9)、SRC-UNIT-9(failed之request; R12)、SRC-UNIT-14(isOpen之stored與「轉為不開放者只更新表頭」; R4)、帳本SRC-UNIT-8之分頁型範例(計數查詢核對回應完整; R7)、SRC-UNIT-11(下載之invalid、讀取辨識只有本體之單位; 主控裁示)
//需求出處: 採用端回饋(第831項 R1~R12); 合成資料之玩具來源(test/tools/toyAdapters.mjs)


let fdRoot = path.resolve('./test/_tmp/api-unitsAdopter')
let DEF = { timeRequestGap: 0, timeRequest: 30000, timeGrace: 0, userAgent: null }
let rsOf = (opt = {}) => readRun(readerOf('w-dwdata-source', 'test', opt, RUN_KEYS), DEF)
let DAYS = ['2025-12-30', '2025-12-31', '2026-01-02', '2026-01-05']
let filesOf = (root, source, dir, bucket, key) => {
    let base = bucket === null ? path.join(root, source, ...dir, key) : path.join(root, source, ...dir, bucket, key)
    return { head: `${base}.head.json`, body: `${base}.body.gz` }
}


describe('api-unitsAdopter', function() {
    let s1 = null
    let st1 = null
    let logs = []
    let origLog = console.log

    before(async function() {
        netGuard.install()
        s1 = await createFakeServer((rq) => st1.route(rq))
        fs.rmSync(fdRoot, { recursive: true, force: true })
    })

    after(async function() {
        await s1.close()
        fs.rmSync(fdRoot, { recursive: true, force: true })
        assert.deepStrictEqual(netGuard.uninstall(), [])
    })

    beforeEach(function() {
        resetGates()
        st1 = { over: {}, rowsPer: () => 3 }
        st1.route = dailyRoute(st1)
        s1.reqs.length = 0
        logs = []
        console.log = (...a) => logs.push(a.join(' '))
    })

    afterEach(function() {
        console.log = origLog
        s1.releaseAll()
    })

    let rootOf = (name) => path.join(fdRoot, name)
    let settingsOf = (root, endpoints, over = {}) => ({ root, endpoints, from: null, to: null, refetchDays: [], refetchRecent: 0, recheckMissing: false, run: rsOf(over.opt), ...over.s })
    let daily = () => makeDailyAdapter({ days: DAYS })
    let pick = (a) => Object.fromEntries(HOOKS.filter((k) => a[k] !== null && a[k] !== undefined).map((k) => [k, a[k]])) //鉤子之一般物件(供改寫個別鉤子後再defineAdapter)

    it('R3: 同一注入之假時鐘相鄰兩次存檔, 第二次受第一次之停抓冷卻(不送出)', async function() {
        let root = rootOf('r3')
        let clock = createFakeTimers()
        st1.over['2025-12-31'] = { status: 429, headers: { 'Retry-After': '3600' } }
        let r1 = await runSave([{ adapter: daily(), datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { timers: clock } }))
        assert.deepStrictEqual(r1.haltedKeys, [s1.host])
        let n1 = s1.reqs.length
        delete st1.over['2025-12-31']
        let r2 = await runSave([{ adapter: daily(), datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { timers: clock } }))
        assert.strictEqual(s1.reqs.length, n1, '冷卻中之鍵於下一次呼叫亦不送出')
        assert.ok(r2.failed.length === 3 && r2.failed.every((x) => x.kind === 'notRequested'))
        assert.deepStrictEqual(r2.failed.map((x) => [x.attempts, x.request]), [[0, 1], [0, 2], [0, 3]], 'request為env.fetch之呼叫序號: 未送出者(attempts為0)亦各占一號')
        clock.advance(3600 * 1000)
        let r3 = await runSave([{ adapter: daily(), datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { timers: clock } }))
        assert.strictEqual(r3.nSaved, 3, '冷卻到期後照抓')
    })

    describe('R8: 不合格之已存檔無從重建時不覆寫', function() {

        it('本體損毀而本輪回空(unconfirmed): 不寫記號、原位元組保留, 記unrepaired', async function() {
            let root = rootOf('r8a')
            let a = daily()
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let f = filesOf(root, 'toyd', ['daily'], '2025', '2025-12-31')
            fs.writeFileSync(f.body, Buffer.from('broken bytes'))
            let headBefore = fs.readFileSync(f.head, 'utf8')
            st1.over['2025-12-31'] = { body: { empty: 'unconfirmed' } }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2025-12-31', 'unrepaired']])
            assert.strictEqual(r.nMarked, 0)
            assert.strictEqual(fs.readFileSync(f.body, 'utf8'), 'broken bytes')
            assert.strictEqual(fs.readFileSync(f.head, 'utf8'), headBefore)
            assert.ok(logs.some((s) => s.startsWith('can not repair toyd report[daily] unit[2025-12-31]')))
            delete st1.over['2025-12-31']
            let r2 = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.strictEqual(r2.nSaved, 1, '來源有資料時即修復')
        })

        it('本輪回空而屬transient或outOfWindow亦記unrepaired(壞檔不靜默留存)', async function() {
            let root = rootOf('r8b')
            let a = daily()
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            for (let d of ['2025-12-31', '2026-01-02']) {
                fs.writeFileSync(filesOf(root, 'toyd', ['daily'], d.slice(0, 4), d).body, Buffer.from('x'))
            }
            st1.over['2025-12-31'] = { body: { empty: 'transient' } }
            st1.over['2026-01-02'] = { body: { empty: 'outOfWindow' } }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2025-12-31', 'unrepaired'], ['2026-01-02', 'unrepaired']])
            assert.strictEqual(r.nPending, 0)
            assert.deepStrictEqual(r.unavailable, [])
        })

        it('只有本體(表頭遺失): 本體可解析者為基準(回空不覆蓋, shrunk); 無法解壓者記unrepaired', async function() {
            let root = rootOf('r8c')
            let a = daily()
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let f = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02')
            let g = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-05')
            let body = fs.readFileSync(f.body)
            fs.rmSync(f.head)
            fs.rmSync(g.head)
            fs.writeFileSync(g.body, Buffer.from('not gzip'))
            st1.over['2026-01-02'] = { body: { empty: 'unconfirmed' } }
            st1.over['2026-01-05'] = { body: { empty: 'unconfirmed' } }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual(r.shrunk.map((x) => [x.unit, x.nOld, x.nNew]), [['2026-01-02', 3, 0]])
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2026-01-05', 'unrepaired']])
            assert.ok(fs.readFileSync(f.body).equals(body))
            assert.ok(!fs.existsSync(f.head) && !fs.existsSync(g.head))
            assert.strictEqual(fs.readFileSync(g.body, 'utf8'), 'not gzip')
        })

        it('合格之記號而端點不同者可由新記號取代(無資料可失)', async function() {
            let root = rootOf('r8d')
            let a = daily()
            st1.over['2026-01-02'] = { body: { empty: 'unconfirmed' } }
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let s2 = await createFakeServer((rq) => st1.route(rq))
            try {
                let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s2.base }))
                assert.strictEqual(r.nMarked, 1)
                assert.ok(!r.failed.some((x) => x.kind === 'unrepaired'))
                assert.strictEqual(JSON.parse(fs.readFileSync(filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02').head, 'utf8')).endpoint, s2.base)
            }
            finally {
                await s2.close()
            }
        })

    })

    describe('R4: isOpen之第三參數stored(月中取得者月後再取一次)', function() {

        it('月中取得之月於月後重取; 位元組相同者只更新表頭之取得時刻, 其後不再重取; 月後補入之日依鍵合併', async function() {
            let root = rootOf('r4')
            st1 = { data: genDaily('2025-12-01', '2026-01-20') }
            st1.route = monthlyRoute(st1)
            let a = makeMonthlyAdapter({ firstDay: '2025-12-01' })
            let clock = createFakeTimers({ now: Date.parse('2026-01-20T12:00:00Z') })
            let ev = []
            let st = () => settingsOf(root, { toym: s1.base }, { s: { timers: clock }, opt: { onTrace: (e) => ev.push(e) } })
            await runSave([{ adapter: a, datasets: ['value'] }], st())
            let jan = filesOf(root, 'toym', ['monthly'], null, '2026-01')
            assert.strictEqual(JSON.parse(fs.readFileSync(jan.head, 'utf8')).fetchedAt, '2026-01-20T12:00:00.000Z')
            let bodyJan = fs.readFileSync(jan.body)
            clock.advanceTo(Date.parse('2026-02-02T00:00:00Z') - Date.parse('2026-01-20T12:00:00Z'))
            ev.length = 0
            let r2 = await runSave([{ adapter: a, datasets: ['value'] }], st())
            assert.strictEqual(JSON.parse(fs.readFileSync(jan.head, 'utf8')).fetchedAt, '2026-02-02T00:00:00.000Z', '月後重取: 表頭之取得時刻更新')
            assert.ok(fs.readFileSync(jan.body).equals(bodyJan), '本體位元組相同, 不重寫本體')
            assert.ok(ev.some((e) => e.type === 'unit' && e.unit === '2026-01' && e.state === 'refreshed'))
            assert.strictEqual(r2.nUnchanged, 1)
            assert.strictEqual(r2.nSkipped, 1, '12月(月後取得)略過')
            clock.advance(86400000)
            ev.length = 0
            let r3 = await runSave([{ adapter: a, datasets: ['value'] }], st())
            assert.ok(ev.some((e) => e.type === 'unit' && e.unit === '2026-01' && e.state === 'skipped'), '月後取得者不再重取')
            assert.strictEqual(r3.nSkipped, 2)
            //月後補入之日: 另一個於月中取得之月, 月後重取時合併
            let root2 = rootOf('r4b')
            let c2 = createFakeTimers({ now: Date.parse('2026-01-25T00:00:00Z') })
            st1.data = genDaily('2025-12-01', '2026-01-24')
            await runSave([{ adapter: a, datasets: ['value'] }], settingsOf(root2, { toym: s1.base }, { s: { timers: c2 } }))
            st1.data = genDaily('2025-12-01', '2026-01-31')
            c2.advanceTo(Date.parse('2026-02-03T00:00:00Z') - Date.parse('2026-01-25T00:00:00Z'))
            let r4 = await runSave([{ adapter: a, datasets: ['value'] }], settingsOf(root2, { toym: s1.base }, { s: { timers: c2 } }))
            assert.deepStrictEqual(r4.added.map((x) => [x.unit, x.n]), [['2026-01', 7]])
        })

    })

    it('R9: env.stored、env.storedKeys、env.readStored為本輪第一段之已存狀態(先於obtain)', async function() {
        let root = rootOf('r9')
        st1.over['2026-01-02'] = { body: { empty: 'unconfirmed' } }
        await runSave([{ adapter: daily(), datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
        fs.writeFileSync(filesOf(root, 'toyd', ['daily'], '2025', '2025-12-31').body, Buffer.from('x'))
        let d = daily()
        let seen = []
        let base = Object.fromEntries(HOOKS.filter((k) => d[k] !== null && d[k] !== undefined).map((k) => [k, d[k]]))
        let obtain = async (unit, env) => {
            if (seen.length === 0) {
                seen.push({
                    keys: env.storedKeys(),
                    marks: env.storedKeys('unconfirmed'),
                    bad: env.storedKeys('bad'),
                    s30: env.stored('2025-12-30'),
                    s31: env.stored('2025-12-31'),
                    none: env.stored('1999-01-01'),
                    rows: (await env.readStored('2025-12-30')).rows.length,
                    badRead: await env.readStored('2025-12-31'),
                })
            }
            return d.obtain(unit, env)
        }
        let a = defineAdapter({ ...base, obtain })
        await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { refetchDays: ['2025-12-30'] } }))
        let v = seen[0]
        assert.deepStrictEqual(v.keys, ['2025-12-30', '2026-01-05'])
        assert.deepStrictEqual(v.marks, ['2026-01-02'])
        assert.deepStrictEqual(v.bad, ['2025-12-31'])
        assert.strictEqual(v.s30.state, 'data')
        assert.ok(typeof v.s30.fetchedAt === 'string' && Object.isFrozen(v.s30))
        assert.deepStrictEqual({ ...v.s31 }, { state: 'bad', fetchedAt: null })
        assert.strictEqual(v.none, null)
        assert.strictEqual(v.rows, 3)
        assert.strictEqual(v.badRead, null)
    })

    it('R2: listUnits之輔助請求以標籤紀錄; env.shared於同一次呼叫內同來源之各報表共用(只請求一次), 不跨呼叫留存', async function() {
        let rows = []
        for (let y of [2021, 2022]) {
            for (let i = 0; i < 4; i++) {
                let day = `${y}-0${1 + i}-1${i}`
                rows.push({ id: `${y}#${i}`, day, v: valOf(day, i) })
            }
        }
        st1 = { rows, pageSize: 3 }
        st1.route = yearlyRoute(st1)
        let a = makeYearlyAdapter({ startYear: 2021, years: ['2021', '2022'], verifyCounts: true })
        let b = makeYearlyAdapter({ startYear: 2021, years: ['2021', '2022'], verifyCounts: true, dir: ['yearly', 'alt'] })
        let root = rootOf('r2')
        let r = await runSave([{ adapter: a, datasets: ['pos'] }, { adapter: b, datasets: ['pos'] }], settingsOf(root, { toyy: s1.base }))
        assert.strictEqual(r.nSaved, 4)
        assert.strictEqual(s1.reqs.filter((q) => q.path === '/counts').length, 1, '同來源之兩報表共用一次輔助請求')
        await runSave([{ adapter: a, datasets: ['pos'] }], settingsOf(root, { toyy: s1.base }))
        assert.strictEqual(s1.reqs.filter((q) => q.path === '/counts').length, 2, '不跨呼叫留存')
        st1.countsOver = { status: 500 }
        let r3 = await runSave([{ adapter: a, datasets: ['pos'] }], settingsOf(rootOf('r2b'), { toyy: s1.base }, { opt: { retryTimes: 0 } }))
        assert.deepStrictEqual(r3.failed.map((x) => [x.unit, x.kind, x.httpStatus]), [['counts', 'httpError', 500]])
        assert.ok(Number.isSafeInteger(r3.failed[0].request) && r3.failed[0].request > 0)
        assert.ok(logs.some((s) => s.startsWith('can not get toyy report[yearly/mkt] unit[list] req[counts]')), '輔助請求之失敗紀錄帶標籤')
    })

    it('R7: 分頁型之回應完整核對(計數查詢): 漏頁之年不寫(invalid), 完整後補齊', async function() {
        let rows = []
        for (let y of [2021, 2022, 2023]) {
            for (let i = 0; i < 4; i++) {
                let day = `${y}-0${1 + i}-1${i}`
                rows.push({ id: `${y}#${i}`, day, v: valOf(day, i) })
            }
        }
        st1 = { rows, pageSize: 3, dropPage: 2 }
        st1.route = yearlyRoute(st1)
        let a = makeYearlyAdapter({ startYear: 2021, years: ['2021', '2022', '2023'], verifyCounts: true })
        let root = rootOf('r7')
        let r = await runSave([{ adapter: a, datasets: ['pos'] }], settingsOf(root, { toyy: s1.base }))
        assert.ok(r.failed.length > 0 && r.failed.every((x) => x.kind === 'invalid'))
        assert.ok(logs.some((s) => s.includes('code[incomplete]')))
        let bad = r.failed.map((x) => x.unit)
        for (let y of bad) {
            assert.ok(!fs.existsSync(filesOf(root, 'toyy', ['yearly', 'mkt'], null, y).head))
        }
        delete st1.dropPage
        let r2 = await runSave([{ adapter: a, datasets: ['pos'] }], settingsOf(root, { toyy: s1.base }))
        assert.deepStrictEqual(r2.added.map((x) => x.unit).sort(), [...bad].sort())
        assert.deepStrictEqual(r2.failed, [])
    })

    it('R12: 一請求供多單位而失敗時, failed逐單位一筆且帶同一request', async function() {
        st1 = { data: genDaily('2025-11-03', '2026-01-20'), respond: () => ({ status: 500 }) }
        st1.route = monthlyRoute(st1)
        let a = makeMonthlyAdapter({ firstDay: '2025-11-03' })
        let clock = createFakeTimers({ now: Date.parse('2026-01-21T12:00:00Z') })
        let r = await runSave([{ adapter: a, datasets: ['value'] }], settingsOf(rootOf('r12'), { toym: s1.base }, { s: { timers: clock }, opt: { retryTimes: 0 } }))
        assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind, x.attempts, x.request]), [['2025-11', 'httpError', 1, 1], ['2025-12', 'httpError', 1, 1], ['2026-01', 'httpError', 1, 1]])
        assert.strictEqual(s1.reqs.length, 1)
    })

    describe('外審之補測(R2、R4、R5、R7、R8、R9、R12)', function() {
        let gz = (s) => zlib.gzipSync(Buffer.from(s, 'utf8'))
        let rowsOfYears = (ys) => {
            let rows = []
            for (let y of ys) {
                for (let i = 0; i < 4; i++) {
                    let day = `${y}-0${1 + i}-1${i}`
                    rows.push({ id: `${y}#${i}`, day, v: valOf(day, i) })
                }
            }
            return rows
        }

        it('R8: 雜湊不符而本體不可作為基準(非資料亦非記號)者, 回空時記unrepaired、兩檔位元組保留', async function() {
            let root = rootOf('r8e')
            let a = daily()
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let f = filesOf(root, 'toyd', ['daily'], '2025', '2025-12-31')
            let orig = zlib.gunzipSync(fs.readFileSync(f.body)).toString('utf8')
            fs.writeFileSync(f.body, gz(orig.replace(/"/g, '\''))) //可解壓、大小相同而雜湊不符(內容非JSON)
            let hb = fs.readFileSync(f.head)
            let bb = fs.readFileSync(f.body)
            st1.over['2025-12-31'] = { body: { empty: 'unconfirmed' } }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2025-12-31', 'unrepaired']])
            assert.ok(fs.readFileSync(f.head).equals(hb) && fs.readFileSync(f.body).equals(bb))
            assert.ok(logs.some((s) => s.includes('unit[2025-12-31]') && s.includes('why[bodyHash]')))
        })

        it('R8: 記號之雜湊不符(本體仍可過記號之驗)者不由新記號取代: 記unrepaired、原位元組保留', async function() {
            let root = rootOf('r8f')
            let a = daily()
            st1.over['2026-01-02'] = { body: { empty: 'unconfirmed' } }
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let f = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02')
            fs.writeFileSync(f.body, gz('{"empty":"unconfirmed","x":1}'))
            let hb = fs.readFileSync(f.head)
            let bb = fs.readFileSync(f.body)
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2026-01-02', 'unrepaired']])
            assert.strictEqual(r.nMarked, 0)
            assert.ok(fs.readFileSync(f.head).equals(hb) && fs.readFileSync(f.body).equals(bb))
        })

        it('R8: 只有端點不同之合格記號, 其本體即使亦可過資料之驗, 仍由新記號取代(不當成舊資料而卡住)', async function() {
            let root = rootOf('r8g')
            let d = daily()
            let a = defineAdapter({
                ...pick(d),
                checkStored: (body, head, unit, codes) => {
                    let j = null
                    try {
                        j = JSON.parse(body.toString('utf8'))
                    }
                    catch (err) {
                        j = null
                    }
                    if (head.state === 'data' && j !== null && j.empty !== undefined) {
                        return { ok: true, parsed: { day: unit.key, rows: [] } } //寬鬆之來源: 記號之本體亦過資料之驗
                    }
                    return d.checkStored(body, head, unit, codes)
                }
            })
            st1.over['2026-01-02'] = { body: { empty: 'unconfirmed' } }
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let s2 = await createFakeServer((rq) => st1.route(rq))
            try {
                let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s2.base }))
                assert.strictEqual(r.nMarked, 1)
                assert.deepStrictEqual(r.shrunk, [])
                assert.strictEqual(JSON.parse(fs.readFileSync(filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02').head, 'utf8')).endpoint, s2.base)
            }
            finally {
                await s2.close()
            }
        })

        it('R8: 已存資料以空Set驗過而完整解析(codes為null)不過者, 回空時不被記號覆寫(unrepaired)', async function() {
            let root = rootOf('r8h')
            let d = daily()
            let legacy = new Set()
            let a = defineAdapter({ ...pick(d), checkStored: (body, head, unit, codes) => (codes === null && legacy.has(unit.key) ? { ok: false, parsed: null } : d.checkStored(body, head, unit, codes)) })
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            legacy.add('2025-12-30') //列無法轉換(如舊格式)
            let f = filesOf(root, 'toyd', ['daily'], '2025', '2025-12-30')
            let hb = fs.readFileSync(f.head)
            let bb = fs.readFileSync(f.body)
            st1.over['2025-12-30'] = { body: { empty: 'unconfirmed' } }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { refetchDays: ['2025-12-30'] } }))
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2025-12-30', 'unrepaired']])
            assert.strictEqual(r.nMarked, 0)
            assert.ok(fs.readFileSync(f.head).equals(hb) && fs.readFileSync(f.body).equals(bb))
        })

        it('R4: 一請求供多單位而處理中跨過月結束: 後處理之月以該請求之時刻為取得時刻(月中取得者月後仍重取)', async function() {
            let root = rootOf('r4c')
            st1 = { data: genDaily('2025-12-01', '2026-01-31') }
            st1.route = monthlyRoute(st1)
            let m = makeMonthlyAdapter({ firstDay: '2025-12-01' })
            let t0 = Date.parse('2026-01-31T23:59:00Z')
            let clock = createFakeTimers({ now: t0 })
            let n = 0
            let a = defineAdapter({
                ...pick(m),
                obtain: async (unit, env) => {
                    let r = await m.obtain(unit, env)
                    if (n++ === 0) {
                        clock.advance(120000) //處理第一個月後, 時間越過月結束
                    }
                    return r
                }
            })
            await runSave([{ adapter: a, datasets: ['value'] }], settingsOf(root, { toym: s1.base }, { s: { timers: clock } }))
            let jan = filesOf(root, 'toym', ['monthly'], null, '2026-01')
            assert.strictEqual(JSON.parse(fs.readFileSync(jan.head, 'utf8')).fetchedAt, '2026-01-31T23:59:00.000Z', '取得時刻為全史請求之時刻')
            clock.advanceTo(Date.parse('2026-02-02T00:00:00Z') - t0)
            let ev = []
            await runSave([{ adapter: a, datasets: ['value'] }], settingsOf(root, { toym: s1.base }, { s: { timers: clock }, opt: { onTrace: (e) => ev.push(e) } }))
            assert.ok(ev.some((e) => e.type === 'unit' && e.unit === '2026-01' && e.state === 'refreshed'), '月中取得之月於月後重取')
        })

        it('R4: 開放中之單位重取而舊鍵不在新回應者, 取得時刻不前進(仍開放、每輪回報notInResponse; 位元組相同或合併有變皆然)', async function() {
            let root = rootOf('r4d')
            st1 = { data: genDaily('2025-12-01', '2026-01-20') }
            st1.route = monthlyRoute(st1)
            let a = makeMonthlyAdapter({ firstDay: '2025-12-01' })
            let t0 = Date.parse('2026-01-20T12:00:00Z')
            let clock = createFakeTimers({ now: t0 })
            let st = () => settingsOf(root, { toym: s1.base }, { s: { timers: clock } })
            let jan = filesOf(root, 'toym', ['monthly'], null, '2026-01')
            let atOf = () => JSON.parse(fs.readFileSync(jan.head, 'utf8')).fetchedAt
            await runSave([{ adapter: a, datasets: ['value'] }], st())
            st1.data = st1.data.filter((x) => x.day !== '2026-01-05')
            clock.advanceTo(Date.parse('2026-02-02T00:00:00Z') - t0)
            let r2 = await runSave([{ adapter: a, datasets: ['value'] }], st())
            assert.deepStrictEqual(r2.notInResponse.map((x) => [x.unit, x.n]), [['2026-01', 1]])
            assert.strictEqual(atOf(), '2026-01-20T12:00:00.000Z', '位元組相同: 不更新表頭')
            clock.advance(86400000)
            let r3 = await runSave([{ adapter: a, datasets: ['value'] }], st())
            assert.deepStrictEqual(r3.notInResponse.map((x) => [x.unit, x.n]), [['2026-01', 1]], '仍開放: 下一輪仍重取並回報')
            st1.data = st1.data.map((x) => (x.day === '2026-01-06' ? { ...x, v: x.v + 1 } : x))
            clock.advance(86400000)
            let r4 = await runSave([{ adapter: a, datasets: ['value'] }], st())
            assert.deepStrictEqual(r4.changed.map((x) => [x.unit, x.n]), [['2026-01', 1]])
            assert.strictEqual(atOf(), '2026-01-20T12:00:00.000Z', '合併有變而仍缺鍵: 寫入新本體, 取得時刻不前進')
            clock.advance(86400000)
            let r5 = await runSave([{ adapter: a, datasets: ['value'] }], st())
            assert.deepStrictEqual(r5.notInResponse.map((x) => [x.unit, x.n]), [['2026-01', 1]])
        })

        it('R4: isOpen以env.stored判斷者, 重判時env.stored(該單位)與第三參數一致(轉為不開放者只更新表頭, 其後不再重取)', async function() {
            let root = rootOf('r4f')
            st1 = { data: genDaily('2025-12-01', '2026-01-20') }
            st1.route = monthlyRoute(st1)
            let m = makeMonthlyAdapter({ firstDay: '2025-12-01' })
            let nextOf = (k) => (k.slice(5, 7) === '12' ? `${Number(k.slice(0, 4)) + 1}-01` : `${k.slice(0, 4)}-${String(Number(k.slice(5, 7)) + 1).padStart(2, '0')}`)
            let a = defineAdapter({
                ...pick(m),
                isOpen: (unit, env) => {
                    let s = env.stored(unit.key)
                    return unit.key === env.today.slice(0, 7) || (s !== null && typeof s.fetchedAt === 'string' && s.fetchedAt < `${nextOf(unit.key)}-01T00:00:00.000Z`)
                }
            })
            let t0 = Date.parse('2026-01-20T12:00:00Z')
            let clock = createFakeTimers({ now: t0 })
            let ev = []
            let st = () => settingsOf(root, { toym: s1.base }, { s: { timers: clock }, opt: { onTrace: (e) => ev.push(e) } })
            await runSave([{ adapter: a, datasets: ['value'] }], st())
            clock.advanceTo(Date.parse('2026-02-02T00:00:00Z') - t0)
            await runSave([{ adapter: a, datasets: ['value'] }], st())
            let jan = filesOf(root, 'toym', ['monthly'], null, '2026-01')
            assert.strictEqual(JSON.parse(fs.readFileSync(jan.head, 'utf8')).fetchedAt, '2026-02-02T00:00:00.000Z')
            clock.advance(86400000)
            ev.length = 0
            await runSave([{ adapter: a, datasets: ['value'] }], st())
            assert.ok(ev.some((e) => e.type === 'unit' && e.unit === '2026-01' && e.state === 'skipped'))
        })

        it('R4: replace之單位開放中而重取、位元組相同者亦只更新表頭, 其後不再重取', async function() {
            let root = rootOf('r4e')
            let d = daily()
            let CUT = '2026-01-10T01:00:00.000Z'
            let a = defineAdapter({ ...pick(d), isOpen: (unit, env, stored) => stored !== null && stored.state === 'data' && stored.fetchedAt < CUT })
            let clock = createFakeTimers({ now: Date.parse('2026-01-10T00:00:00Z') })
            let ev = []
            let st = () => settingsOf(root, { toyd: s1.base }, { s: { timers: clock }, opt: { onTrace: (e) => ev.push(e) } })
            await runSave([{ adapter: a, datasets: ['rows'] }], st())
            let f = filesOf(root, 'toyd', ['daily'], '2025', '2025-12-30')
            let b0 = fs.readFileSync(f.body)
            clock.advance(2 * 3600000)
            ev.length = 0
            let n0 = s1.reqs.length
            await runSave([{ adapter: a, datasets: ['rows'] }], st())
            assert.strictEqual(s1.reqs.length - n0, 4)
            assert.strictEqual(ev.filter((e) => e.type === 'unit' && e.state === 'refreshed').length, 4)
            assert.strictEqual(JSON.parse(fs.readFileSync(f.head, 'utf8')).fetchedAt, '2026-01-10T02:00:00.000Z')
            assert.ok(fs.readFileSync(f.body).equals(b0))
            let n1 = s1.reqs.length
            let r3 = await runSave([{ adapter: a, datasets: ['rows'] }], st())
            assert.strictEqual(s1.reqs.length, n1, '轉為不開放後不再重取')
            assert.strictEqual(r3.nSkipped, 4)
        })

        it('R9: env.stored之各狀態(closed、absent、bad、error)皆可查; isOpen所見為整報表之已存狀態(不依單位之序)', async function() {
            let root = rootOf('r9b')
            let days = ['2025-12-30', '2025-12-31', '2026-01-02', '2026-01-05', '2026-01-06']
            let d = makeDailyAdapter({ days })
            st1.over['2025-12-31'] = { body: { empty: 'closed' } }
            await runSave([{ adapter: d, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let fa = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02')
            fs.rmSync(fa.head)
            fs.rmSync(fa.body)
            let fe = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-05')
            fs.rmSync(fe.head)
            fs.mkdirSync(fe.head) //表頭之路徑為資料夾: 無法讀取
            fs.writeFileSync(filesOf(root, 'toyd', ['daily'], '2026', '2026-01-06').body, Buffer.from('x'))
            let seen = null
            let atOpen
            let a = defineAdapter({
                ...pick(d),
                isOpen: (unit, env) => {
                    if (atOpen === undefined) {
                        atOpen = env.stored('2026-01-06') //只取第一個單位(2025-12-30)之isOpen所見
                    }
                    return false
                },
                obtain: async (unit, env) => {
                    if (seen === null) {
                        seen = { closed: env.storedKeys('closed'), absent: env.storedKeys('absent'), error: env.storedKeys('error'), bad: env.storedKeys('bad'), sErr: env.stored('2026-01-05'), sAbs: env.stored('2026-01-02') }
                    }
                    return d.obtain(unit, env)
                },
            })
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual(seen.closed, ['2025-12-31'])
            assert.deepStrictEqual(seen.absent, ['2026-01-02'])
            assert.deepStrictEqual(seen.error, ['2026-01-05'])
            assert.deepStrictEqual(seen.bad, ['2026-01-06'])
            assert.deepStrictEqual({ ...seen.sErr }, { state: 'error', fetchedAt: null })
            assert.deepStrictEqual({ ...seen.sAbs }, { state: 'absent', fetchedAt: null })
            assert.ok(atOpen !== null && atOpen !== undefined && atOpen.state === 'bad', '第一個單位之isOpen已見末單位之已存狀態')
            assert.ok(r.failed.some((x) => x.unit === '2026-01-05' && x.kind === 'readError'))
        })

        it('R2: env.shared依來源分開: 同一次呼叫內兩個來源之同名輔助資料各自請求', async function() {
            st1 = { rows: rowsOfYears([2021, 2022]), pageSize: 3 }
            st1.route = yearlyRoute(st1)
            let a = makeYearlyAdapter({ startYear: 2021, years: ['2021', '2022'], verifyCounts: true })
            let b = makeYearlyAdapter({ startYear: 2021, years: ['2021', '2022'], verifyCounts: true, source: 'toyz' })
            let r = await runSave([{ adapter: a, datasets: ['pos'] }, { adapter: b, datasets: ['pos'] }], settingsOf(rootOf('r2c'), { toyy: s1.base, toyz: s1.base }))
            assert.strictEqual(r.nSaved, 4)
            assert.strictEqual(s1.reqs.filter((q) => q.path === '/counts').length, 2)
        })

        it('R7: 整年漏回(計數>0而無列)、計數缺該年、頁序不合者皆invalid不寫(缺值不當成零、不當成終頁)', async function() {
            let rows = rowsOfYears([2021, 2022, 2023])
            let years = ['2021', '2022', '2023']
            st1 = { rows, pageSize: 10, dropYear: '2022' }
            st1.route = yearlyRoute(st1)
            let a = makeYearlyAdapter({ startYear: 2021, years, verifyCounts: true })
            let r = await runSave([{ adapter: a, datasets: ['pos'] }], settingsOf(rootOf('r7b'), { toyy: s1.base }))
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2022', 'invalid']])
            assert.strictEqual(r.nSaved, 2)
            assert.strictEqual(r.nMarked, 0)
            assert.ok(!fs.existsSync(filesOf(rootOf('r7b'), 'toyy', ['yearly', 'mkt'], null, '2022').head))
            assert.ok(logs.some((s) => s.includes('unit[2022]') && s.includes('code[incomplete]')))
            st1 = { rows, pageSize: 10, countsOver: { body: { counts: { 2021: 4, 2022: 4 } } } }
            st1.route = yearlyRoute(st1)
            let r2 = await runSave([{ adapter: a, datasets: ['pos'] }], settingsOf(rootOf('r7c'), { toyy: s1.base }))
            assert.deepStrictEqual(r2.failed.map((x) => [x.unit, x.kind]), [['2023', 'invalid']])
            assert.ok(logs.some((s) => s.includes('unit[2023]') && s.includes('code[noCount]')))
            st1 = { rows, pageSize: 3, nextOver: (page, next) => (next === null ? null : String(next)) }
            st1.route = yearlyRoute(st1)
            s1.reqs.length = 0
            let b = makeYearlyAdapter({ startYear: 2021, years })
            let r3 = await runSave([{ adapter: b, datasets: ['pos'] }], settingsOf(rootOf('r7d'), { toyy: s1.base }))
            assert.deepStrictEqual(r3.failed.map((x) => [x.unit, x.kind, x.request]), [['2021', 'invalid', 1], ['2022', 'invalid', 1], ['2023', 'invalid', 1]])
            assert.strictEqual(s1.reqs.length, 1, '頁序不合即止(不無限請求)')
            assert.ok(logs.some((s) => s.includes('code[page]')))
        })

        it('R12: 同一輪兩個獨立請求各供多單位而失敗: 組內同號、組間異號; 回應不完整(invalid)者帶判定所依之request', async function() {
            st1 = { rows: rowsOfYears([2020, 2021, 2022, 2023, 2024]), pageSize: 10 }
            st1.route = yearlyRoute(st1)
            let root = rootOf('r12b')
            await runSave([{ adapter: makeYearlyAdapter({ startYear: 2020, years: ['2022'] }), datasets: ['pos'] }], settingsOf(root, { toyy: s1.base }))
            st1.route = (rq) => (rq.path === '/q' ? { status: 500 } : yearlyRoute(st1)(rq))
            let r = await runSave([{ adapter: makeYearlyAdapter({ startYear: 2020, years: ['2020', '2021', '2022', '2023', '2024'] }), datasets: ['pos'] }], settingsOf(root, { toyy: s1.base }, { opt: { retryTimes: 0 } }))
            let g = Object.fromEntries(r.failed.map((x) => [x.unit, x.request]))
            assert.deepStrictEqual(Object.keys(g).sort(), ['2020', '2021', '2023', '2024'])
            assert.ok(Number.isSafeInteger(g['2020']) && g['2020'] === g['2021'], '組內同號')
            assert.ok(Number.isSafeInteger(g['2023']) && g['2023'] === g['2024'], '組內同號')
            assert.notStrictEqual(g['2020'], g['2023'], '組間異號')
            st1 = { data: genDaily('2025-11-10', '2026-01-20') }
            st1.route = monthlyRoute(st1)
            let clock = createFakeTimers({ now: Date.parse('2026-01-21T12:00:00Z') })
            let r2 = await runSave([{ adapter: makeMonthlyAdapter({ firstDay: '2025-11-03' }), datasets: ['value'] }], settingsOf(rootOf('r12c'), { toym: s1.base }, { s: { timers: clock } }))
            assert.deepStrictEqual(r2.failed.map((x) => [x.unit, x.kind, x.request]), [['2025-11', 'invalid', 1], ['2025-12', 'invalid', 1], ['2026-01', 'invalid', 1]])
        })

        it('R5: 執行參數之timeGrace為負者runSave拒收(與readRun一致), 不送出請求', async function() {
            await assert.rejects(async () => runSave([{ adapter: daily(), datasets: ['rows'] }], settingsOf(rootOf('r5'), { toyd: s1.base }, { s: { run: { ...rsOf(), timeGrace: -1 } } })), /^Error: invalid settings\.run: must be the result of readRun$/)
            assert.strictEqual(s1.reqs.length, 0)
        })

    })

    describe('下載與讀取之分類與存檔一致(SRC-UNIT-11; 外審B#14、B#15, 主控裁示)', function() {

        it('runDownload: obtain回{ kind: invalid }者回kind為invalid(與runSave之分類一致), 遇第一個失敗即返回; 不合之回傳仍為obtainError', async function() {
            let d = daily()
            let seen = []
            let a = defineAdapter({
                ...pick(d),
                obtain: async (unit, env) => {
                    seen.push(unit.key)
                    if (unit.key === '2025-12-31') {
                        return { kind: 'invalid', code: 'rowCheck' } //逐列之內容檢核不合(R6之指引)
                    }
                    return d.obtain(unit, env)
                }
            })
            let dl = await runDownload(a, { endpoint: s1.base, from: '2025-12-30', to: '2026-01-05', dataset: 'rows', run: rsOf() })
            assert.deepStrictEqual(dl, { ok: false, rows: null, kind: 'invalid' })
            assert.deepStrictEqual(seen, ['2025-12-30', '2025-12-31'], '遇第一個失敗即返回, 其後之單位不取')
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(rootOf('dl-invalid'), { toyd: s1.base }))
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2025-12-31', 'invalid']], '存檔之分類同為invalid')
            let dlOf = async (obtain) => runDownload(defineAdapter({ ...pick(d), obtain }), { endpoint: s1.base, from: '2025-12-30', to: '2026-01-05', dataset: 'rows', run: rsOf() })
            assert.deepStrictEqual(await dlOf(async () => ({ kind: 'weird' })), { ok: false, rows: null, kind: 'obtainError' }, '未知之kind仍為obtainError')
            assert.deepStrictEqual(await dlOf(async () => null), { ok: false, rows: null, kind: 'obtainError' }, '非物件之回傳為obtainError(不reject)')
            assert.deepStrictEqual(await dlOf(async () => ({ kind: 'ok', body: 'x' })), { ok: false, rows: null, kind: 'invalidBody' }, '回ok而本體非Buffer者為invalidBody(與runSave同)')
            let rOk = await runSave([{ adapter: defineAdapter({ ...pick(d), obtain: async () => ({ kind: 'ok', body: 'x' }) }), datasets: ['rows'] }], settingsOf(rootOf('dl-okbody'), { toyd: s1.base }))
            assert.ok(rOk.failed.length === 4 && rOk.failed.every((x) => x.kind === 'invalidBody'), '存檔之分類同為invalidBody')
        })

        it('runRead: 只有本體之單位(表頭遺失)不靜默略過——重讀仍缺表頭即以壞檔之固定訊息reject; 分桶或鍵不合、範圍外之孤立本體照舊略過; 兩檔齊之單位只讀一次', async function() {
            let root = rootOf('rd-orphan')
            let a = daily()
            let ctx = (o = {}) => ({ root, from: null, to: null, dataset: 'rows', codes: null, ...o })
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let full = await runRead(a, ctx())
            assert.strictEqual(full.rows.length, 12, '4日各3列, 每單位只讀一次')
            assert.strictEqual(new Set(full.rows.map((x) => x.id)).size, 12)
            let f = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02')
            fs.rmSync(f.head) //只有本體(寫到一半或表頭遺失)
            await assert.rejects(runRead(a, ctx()), (err) => err.message === 'invalid data file: must be a complete file written by the save function (save again to fetch it), report[daily] unit[2026-01-02]')
            let rdOut = await runRead(a, ctx({ to: '2025-12-31' }))
            assert.deepStrictEqual(rdOut.rows, full.rows.filter((x) => x.day <= '2025-12-31'), '範圍外之孤立本體不讀')
            fs.rmSync(f.body)
            fs.copyFileSync(filesOf(root, 'toyd', ['daily'], '2026', '2026-01-05').body, filesOf(root, 'toyd', ['daily'], '2025', '2026-01-02').body) //分桶不合之孤立本體
            fs.writeFileSync(path.join(root, 'toyd', 'daily', '2026', 'notakey.body.gz'), Buffer.from('x')) //非單位鍵
            let rd2 = await runRead(a, ctx())
            assert.deepStrictEqual(rd2.rows, full.rows.filter((x) => x.day !== '2026-01-02'), '分桶或鍵不合之孤立本體略過')
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual((await runRead(a, ctx())).rows, full.rows, '補存後(兩檔齊)照常讀')
            fs.mkdirSync(path.join(root, 'toyd', 'daily', '2026', '2026-01-06.body.gz')) //與單位檔同名之資料夾(鍵在範圍內、分桶相符)
            assert.deepStrictEqual((await runRead(a, ctx())).rows, full.rows, '與單位檔同名之資料夾略過')
        })

        it('runRead: 無分桶(根層)之只有本體之單位亦reject(含鍵恰為範圍之端點); 不合者重讀一次, 第二次合格者照常讀(與進行中之存檔交錯)', async function() {
            let root = rootOf('rd-orphan-root')
            st1 = { data: genDaily('2025-11-03', '2026-01-20') }
            st1.route = monthlyRoute(st1)
            let m = makeMonthlyAdapter({ firstDay: '2025-11-03' })
            let clock = createFakeTimers({ now: Date.parse('2026-01-21T12:00:00Z') })
            await runSave([{ adapter: m, datasets: ['value'] }], settingsOf(root, { toym: s1.base }, { s: { timers: clock } }))
            let ctx = (o = {}) => ({ root, from: '2025-11-03', to: '2025-12-31', dataset: 'value', codes: null, ...o })
            let full = await runRead(m, ctx())
            assert.strictEqual(full.rows.length, 59, '11/03~12/31之各日一列')
            let dec = filesOf(root, 'toym', ['monthly'], null, '2025-12')
            let hDec = fs.readFileSync(dec.head)
            fs.rmSync(dec.head)
            await assert.rejects(runRead(m, ctx()), (err) => err.message === 'invalid data file: must be a complete file written by the save function (save again to fetch it), report[monthly] unit[2025-12]', '根層之孤立本體(鍵為範圍末端之月)')
            fs.writeFileSync(dec.head, hDec)
            //checkStored第一次不合、第二次合格(暫時不配對): 同一次runRead重讀後成功
            let n = 0
            let flaky = defineAdapter({ ...pick(m), checkStored: (body, head, unit, codes) => (unit.key === '2025-12' && n++ === 0 ? { ok: false, parsed: null } : m.checkStored(body, head, unit, codes)) })
            assert.deepStrictEqual((await runRead(flaky, ctx())).rows, full.rows)
            assert.strictEqual(n, 2, '該單位讀兩次')
        })

    })

})

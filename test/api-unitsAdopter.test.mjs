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


//規格: sgud/rule/rulebook_request.md、rulebook_unit.md 之 SRC-REQ-7(同一注入之時鐘於多次呼叫共用節制與冷卻; R3)、SRC-UNIT-2(不合格之已存檔無從重建者不覆寫、記unrepaired; R8)、SRC-UNIT-8(env.fetch之標籤、env.shared、env.stored; R2、R9)、SRC-UNIT-9(failed之request; R12)、SRC-UNIT-14(isOpen之stored與「轉為不開放者只更新表頭」; R4)、帳本SRC-UNIT-8之分頁型範例(計數查詢核對回應完整; R7)、SRC-UNIT-11(下載之invalid、讀取辨識只有本體之單位; 主控裁示)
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

        it('只有本體(表頭遺失)而來源回空: 本體可否解析皆記unrepaired、原檔不動、不記shrunk', async function() {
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
            assert.deepStrictEqual(r.shrunk, [], 'shrunk只用於合格之已存單位')
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2026-01-02', 'unrepaired'], ['2026-01-05', 'unrepaired']])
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

    describe('已存資料之單位而本輪回空、以連結保存之單位(第838項; SRC-UNIT-3、SRC-UNIT-11)', function() {
        let bytesOf = (f) => [fs.readFileSync(f.head), fs.readFileSync(f.body)]
        let idsOf = (ps) => ps.map((p) => {
            let s = fs.statSync(p, { bigint: true })
            return [p, s.ino, s.mtimeNs] //原子寫入換檔(ino變)、就地寫入改時刻(mtime變): 皆可觀察, 位元組相同之重寫亦然
        })
        let unitEvs = (ev, key) => ev.filter((e) => e.type === 'unit' && e.unit === key).map((e) => [e.state, e.kind])

        //fs之替身(本機無權建檔案符號連結時): links所列之路徑之目錄項報為連結(stat跟隨仍為一般檔), extra為各資料夾另列之連結名(磁碟上可不存在), errs為stat與readFile拋之錯誤碼, statErrs為只有stat拋之錯誤碼(讀檔照常)
        let fakeLink = (name) => ({ name, isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true, isBlockDevice: () => false, isCharacterDevice: () => false, isFIFO: () => false, isSocket: () => false })
        let withFsStandIn = async ({ links = new Set(), extra = new Map(), errs = new Map(), statErrs = new Map() }, fn) => {
            let fsp = fs.promises
            let orig = { readdir: fsp.readdir, stat: fsp.stat, readFile: fsp.readFile }
            let throwIf = (p, m = errs) => {
                let c = typeof p === 'string' ? m.get(path.resolve(p)) : undefined
                if (c !== undefined) {
                    let e = new Error(c)
                    e.code = c
                    throw e
                }
            }
            fsp.readdir = async (p, opt) => {
                let es = await orig.readdir.call(fsp, p, opt)
                if (!opt || opt.withFileTypes !== true) {
                    return es
                }
                let out = es.map((e) => (links.has(path.resolve(p, e.name)) ? fakeLink(e.name) : e))
                for (let n of extra.get(path.resolve(p)) || []) {
                    out.push(fakeLink(n))
                }
                return out
            }
            fsp.stat = async (p, ...a) => {
                throwIf(p)
                throwIf(p, statErrs)
                return orig.stat.call(fsp, p, ...a)
            }
            fsp.readFile = async (p, ...a) => {
                throwIf(p)
                return orig.readFile.call(fsp, p, ...a)
            }
            try {
                return await fn()
            }
            finally {
                Object.assign(fsp, orig)
            }
        }
        //把單位檔移到他處並以檔案符號連結指回; 本機無權(EPERM)時複製回原位並登記於links(以替身報為連結)
        let linkBack = (fp, away, links) => {
            fs.mkdirSync(path.dirname(away), { recursive: true })
            fs.renameSync(fp, away)
            try {
                fs.symlinkSync(away, fp, 'file')
            }
            catch (err) {
                if (err.code !== 'EPERM') {
                    throw err
                }
                fs.copyFileSync(away, fp)
                links.add(path.resolve(fp))
            }
        }
        //拆除目錄連結(junction; 不遞迴進目標)並回驗已不存在
        let unlinkDir = (p) => {
            try {
                fs.unlinkSync(p)
            }
            catch (err) {
                fs.rmdirSync(p)
            }
            assert.throws(() => fs.lstatSync(p), (err) => err.code === 'ENOENT')
        }

        it('merge: 開放中之單位已存資料而整單位自來源消失(空回應為transient)者, 記notInResponse(舊鍵數)、status為anomaly, 不只計nPending; 原檔不動', async function() {
            //規格: 有已存資料而本輪回空(含transient)者回報縮減(merge沿用notInResponse), 不得只計nPending而status為upToDate(主控裁示①, 原則3)
            let root = rootOf('e838-merge')
            st1 = { data: genDaily('2025-12-01', '2026-01-20') }
            st1.route = monthlyRoute(st1)
            let a = makeMonthlyAdapter({ firstDay: '2025-12-01' })
            let clock = createFakeTimers({ now: Date.parse('2026-01-20T12:00:00Z') })
            let st = (ev) => settingsOf(root, { toym: s1.base }, { s: { timers: clock }, opt: { onTrace: (e) => ev.push(e) } })
            await runSave([{ adapter: a, datasets: ['value'] }], st([]))
            let jan = filesOf(root, 'toym', ['monthly'], null, '2026-01')
            let before = bytesOf(jan)
            let idsBefore = idsOf([jan.head, jan.body])
            let nJan = st1.data.filter((x) => x.day.startsWith('2026-01')).length
            assert.ok(nJan > 1, '前提: 當月已存多個鍵')
            st1.data = st1.data.filter((x) => !x.day.startsWith('2026-01')) //當月之資料整月自來源消失(來源回空, classifyEmpty為transient)
            clock.advance(86400000)
            let ev = []
            let r = await runSave([{ adapter: a, datasets: ['value'] }], st(ev))
            assert.deepStrictEqual(r.notInResponse.map((x) => [x.unit, x.n]), [['2026-01', nJan]], '舊鍵數記入notInResponse')
            assert.strictEqual(r.status, 'anomaly')
            assert.strictEqual(r.nPending, 0, '已存資料之單位不當成待公布')
            assert.deepStrictEqual(bytesOf(jan), before, '不寫、不動原檔(原則3)')
            assert.deepStrictEqual(idsOf([jan.head, jan.body]), idsBefore, '兩檔皆未被重寫(表頭之取得時刻不前進)')
            assert.deepStrictEqual(unitEvs(ev, '2026-01'), [['notInResponse', 'transient']], '事件之kind為空回應之類別')
            let ev3 = []
            clock.advance(86400000)
            let r3 = await runSave([{ adapter: a, datasets: ['value'] }], st(ev3))
            assert.deepStrictEqual(r3.notInResponse.map((x) => [x.unit, x.n]), [['2026-01', nJan]], '每輪皆報(至使用者處置)')
        })

        it('replace: 已存資料之單位而本輪回空為transient者記shrunk(nNew為0)、status為anomaly; outOfWindow(窗外)照舊記unavailable(非資料之縮減); 未存或只存記號之單位照舊(transient計pending)', async function() {
            //規格: 同上(replace沿用shrunk); 窗外之單位來源已不提供, 不提示刪檔重建(刪後無從重取); 無資料可失者(未存、記號)之分類不變
            let root = rootOf('e838-replace')
            let a = daily()
            st1.over['2026-01-05'] = { body: { empty: 'closed' } }
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let f30 = filesOf(root, 'toyd', ['daily'], '2025', '2025-12-30')
            let f31 = filesOf(root, 'toyd', ['daily'], '2025', '2025-12-31')
            let f02 = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02')
            let f05 = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-05')
            let before = [bytesOf(f31), bytesOf(f02), bytesOf(f05)]
            fs.rmSync(f30.head)
            fs.rmSync(f30.body) //未存之單位
            st1.over = { '2025-12-30': { body: { empty: 'transient' } }, '2025-12-31': { body: { empty: 'transient' } }, '2026-01-02': { body: { empty: 'outOfWindow' } }, '2026-01-05': { body: { empty: 'transient' } } }
            let ev = []
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { refetchDays: DAYS }, opt: { onTrace: (e) => ev.push(e) } }))
            assert.deepStrictEqual(r.shrunk, [{ source: 'toyd', report: 'daily', unit: '2025-12-31', nOld: 3, nNew: 0, nLost: 3 }])
            assert.strictEqual(r.status, 'anomaly')
            assert.strictEqual(r.nPending, 2, '未存(12-30)與只存記號(01-05)之單位: transient照舊計pending')
            assert.deepStrictEqual(r.unavailable.map((x) => x.unit), ['2026-01-02'], '已存資料而outOfWindow者照舊記unavailable, 不記shrunk')
            assert.deepStrictEqual(r.failed, [])
            assert.deepStrictEqual([bytesOf(f31), bytesOf(f02), bytesOf(f05)], before, '不寫、不動原檔')
            assert.ok(!fs.existsSync(f30.head) && !fs.existsSync(f30.body), 'transient不寫')
            assert.deepStrictEqual(['2025-12-30', '2025-12-31', '2026-01-02', '2026-01-05'].map((k) => unitEvs(ev, k)), [[['pending', null]], [['shrunk', 'transient']], [['unavailable', null]], [['pending', null]]])
        })

        it('已存資料而鍵數為0者回空為transient照舊計pending(無可縮減); 已存本體之鍵不合(keysOf不合)者回空記invalidKeys(不當成0鍵而靜默); 他類照舊', async function() {
            //規格: 縮減之回報以已存之鍵為準; 鍵無從判斷者以固定之失敗分類提示(原則3; 同依鍵提交之ok段之invalidKeys)
            let root = rootOf('e838-keys')
            st1.rowsPer = (day) => (day === '2025-12-31' ? 0 : 3)
            let d = daily()
            let badKeys = false
            let a = defineAdapter({ ...pick(d), keysOf: (p) => (badKeys && p.day === '2026-01-02' ? null : d.keysOf(p)) })
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            st1.over = { '2025-12-31': { body: { empty: 'transient' } }, '2026-01-02': { body: { empty: 'transient' } }, '2026-01-05': { body: { empty: 'unconfirmed' } } }
            badKeys = true
            let ev = []
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { refetchDays: ['2025-12-31', '2026-01-02', '2026-01-05'] }, opt: { onTrace: (e) => ev.push(e) } }))
            assert.strictEqual(r.nPending, 1, '0鍵之已存資料(12-31): transient照舊計pending')
            assert.deepStrictEqual(unitEvs(ev, '2025-12-31'), [['pending', null]])
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2026-01-02', 'invalidKeys']], '已存本體之鍵不合: invalidKeys')
            assert.deepStrictEqual(r.shrunk.map((x) => [x.unit, x.nOld, x.nLost]), [['2026-01-05', 3, 3]], '他類(unconfirmed)之已存資料照舊記shrunk')
        })

        it('合格之已存資料而回空為closed者回報縮減, 可解析之壞檔(只有本體)而回空為transient者記unrepaired; 兩者之檔皆未被重寫', async function() {
            //規格: 回空為closed、notListed、unconfirmed、transient者不寫、不動原檔; 合格之已存資料回報縮減, 不合格之已存檔(本體可否解析不論)記unrepaired(SRC-UNIT-3、-6)
            let root = rootOf('e838-guard')
            let a = makeDailyAdapter({ days: ['2025-12-30', '2025-12-31'] })
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let f30 = filesOf(root, 'toyd', ['daily'], '2025', '2025-12-30')
            let f31 = filesOf(root, 'toyd', ['daily'], '2025', '2025-12-31')
            fs.rmSync(f31.head) //只有本體(可解析)
            let ids = idsOf([f30.head, f30.body, f31.body])
            let b31 = fs.readFileSync(f31.body)
            st1.over = { '2025-12-30': { body: { empty: 'closed' } }, '2025-12-31': { body: { empty: 'transient' } } }
            let ev = []
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { refetchDays: ['2025-12-30', '2025-12-31'] }, opt: { onTrace: (e) => ev.push(e) } }))
            assert.deepStrictEqual(r.shrunk.map((x) => [x.unit, x.nOld, x.nNew, x.nLost]), [['2025-12-30', 3, 0, 3]])
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2025-12-31', 'unrepaired']])
            assert.deepStrictEqual([r.status, r.nPending, r.nMarked], ['failed', 0, 0])
            assert.deepStrictEqual([unitEvs(ev, '2025-12-30'), unitEvs(ev, '2025-12-31')], [[['shrunk', 'closed']], [['failed', 'unrepaired']]])
            assert.deepStrictEqual(idsOf([f30.head, f30.body, f31.body]), ids, '兩單位之檔皆未被重寫(記號不覆寫資料)')
            assert.ok(fs.readFileSync(f31.body).equals(b31) && !fs.existsSync(f31.head), '只有本體者維持原狀(不補表頭)')
        })

        it('runRead: 分桶夾為目錄連結(junction)者照常列舉其內之單位(存檔經路徑讀取視為已存, 讀取一致); 目標已不存在之連結略過(同不存在)', async function() {
            //規格: 讀取之列舉與存檔之判定一致(SRC-UNIT-11); 連結依其目標(stat跟隨)
            let root = rootOf('e838-junction')
            let a = daily()
            let ctx = { root, from: null, to: null, dataset: 'rows', codes: null }
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let full = await runRead(a, ctx)
            assert.strictEqual(full.rows.length, 12)
            let b26 = path.join(root, 'toyd', 'daily', '2026')
            let away = path.join(fdRoot, 'e838-junction-away', '2026')
            let b27 = path.join(root, 'toyd', 'daily', '2027')
            let gone = path.join(fdRoot, 'e838-junction-away', '2027')
            fs.mkdirSync(path.dirname(away), { recursive: true })
            fs.renameSync(b26, away)
            fs.symlinkSync(away, b26, 'junction')
            fs.mkdirSync(gone)
            fs.symlinkSync(gone, b27, 'junction')
            fs.rmdirSync(gone) //目標已不存在之連結
            try {
                assert.ok(fs.lstatSync(b26).isSymbolicLink() && !fs.readdirSync(path.dirname(b26), { withFileTypes: true }).find((e) => e.name === '2026').isDirectory(), '前提: 分桶夾之目錄項為連結(非資料夾)')
                let rd = await runRead(a, ctx)
                assert.deepStrictEqual(rd.rows, full.rows, '連結之分桶夾內之單位照常讀取')
                let n = s1.reqs.length
                let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
                assert.strictEqual(r.nSkipped, 4, '存檔經路徑讀取: 連結之分桶夾內之單位視為已存')
                assert.strictEqual(s1.reqs.length, n)
            }
            finally {
                unlinkDir(b27)
                unlinkDir(b26)
            }
            assert.ok(fs.existsSync(path.join(away, '2026-01-02.head.json')) && fs.existsSync(path.join(away, '2026-01-05.body.gz')), '連結之目標完好')
        })

        it('runRead: 單位檔為檔案符號連結(目標為一般檔)者照常讀取, 分桶夾內與根層皆然(本機無權建立時以readdir之替身報為連結)', async function() {
            //規格: 同上; 連結之單位檔不因Dirent非一般檔而靜默略過
            let root = rootOf('e838-filelink')
            let links = new Set()
            let a = daily()
            let ctx = { root, from: null, to: null, dataset: 'rows', codes: null }
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let full = await runRead(a, ctx)
            let f02 = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02')
            linkBack(f02.head, path.join(fdRoot, 'e838-filelink-away', 'd.head.json'), links)
            linkBack(f02.body, path.join(fdRoot, 'e838-filelink-away', 'd.body.gz'), links)
            st1 = { data: genDaily('2025-11-03', '2026-01-20') }
            st1.route = monthlyRoute(st1)
            let m = makeMonthlyAdapter({ firstDay: '2025-11-03' })
            let clock = createFakeTimers({ now: Date.parse('2026-01-21T12:00:00Z') })
            await runSave([{ adapter: m, datasets: ['value'] }], settingsOf(root, { toym: s1.base }, { s: { timers: clock } }))
            let mctx = { root, from: '2025-11-03', to: '2025-12-31', dataset: 'value', codes: null }
            let mfull = await runRead(m, mctx)
            assert.strictEqual(mfull.rows.length, 59)
            let dec = filesOf(root, 'toym', ['monthly'], null, '2025-12')
            linkBack(dec.head, path.join(fdRoot, 'e838-filelink-away', 'm.head.json'), links)
            linkBack(dec.body, path.join(fdRoot, 'e838-filelink-away', 'm.body.gz'), links)
            await withFsStandIn({ links }, async () => {
                let ds = fs.promises.readdir
                let es = await ds(path.dirname(f02.head), { withFileTypes: true })
                let ms = await ds(path.dirname(dec.head), { withFileTypes: true })
                assert.ok([...es, ...ms].filter((e) => e.name.startsWith('2026-01-02.') || e.name.startsWith('2025-12.')).every((e) => e.isSymbolicLink() && !e.isFile()), '前提: 四個單位檔之目錄項皆為連結')
                assert.deepStrictEqual((await runRead(a, ctx)).rows, full.rows, '分桶夾內之連結')
                assert.deepStrictEqual((await runRead(m, mctx)).rows, mfull.rows, '根層之連結')
                assert.deepStrictEqual((await runRead(a, { ...ctx, to: '2026-01-01' })).rows, full.rows.filter((x) => x.day <= '2026-01-01'), '連結之單位亦經範圍篩選')
                assert.deepStrictEqual((await runRead(m, { ...mctx, to: '2025-11-30' })).rows, mfull.rows.filter((x) => x.day <= '2025-11-30'), '根層連結之單位亦經範圍篩選')
                fs.rmSync(f02.head) //只剩本體之連結(表頭遺失)
                await assert.rejects(runRead(a, ctx), (err) => err.message === 'invalid data file: must be a complete file written by the save function (save again to fetch it), report[daily] unit[2026-01-02]', '只有本體之連結單位亦列入而以壞檔reject(不靜默少列)')
            })
        })

        it('runRead: 連結之目標不存在(ENOENT、ENOTDIR)者略過(同不存在); 目標無法判定者——單位檔交讀取判定(讀不到以無法讀取reject、讀得到照常)、可能有分桶之報表之根層他項以資料夾無法讀取reject(不靜默漏讀)、無分桶之報表之根層他項略過(不誤拒)', async function() {
            //規格: 同存檔(兩檔皆不存在為不存在; 檔案存在而無法讀取為readError, 讀取reject can not read data file); 讀資料夾失敗reject can not read data folder; 外審B1、B2
            let root = rootOf('e838-linkerr')
            let a = daily()
            let ctx = { root, from: null, to: null, dataset: 'rows', codes: null }
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let full = await runRead(a, ctx)
            let rep = path.resolve(root, 'toyd', 'daily')
            let b26 = path.join(rep, '2026')
            let rowsWith = async (o, c = ctx, ad = a) => withFsStandIn(o, async () => (await runRead(ad, c)).rows)
            assert.deepStrictEqual(await rowsWith({ extra: new Map([[b26, ['2026-01-07.head.json', '2026-01-07.body.gz']]]) }), full.rows, '目標不存在(ENOENT)之連結略過')
            assert.deepStrictEqual(await rowsWith({ extra: new Map([[b26, ['2026-01-09.head.json']]]), errs: new Map([[path.join(b26, '2026-01-09.head.json'), 'ENOTDIR']]) }), full.rows, '目標路徑中段非資料夾(ENOTDIR)之連結略過')
            let inBucket = { extra: new Map([[b26, ['2026-01-08.head.json']]]), errs: new Map([[path.join(b26, '2026-01-08.head.json'), 'ELOOP']]) }
            await assert.rejects(withFsStandIn(inBucket, async () => runRead(a, ctx)), (err) => err.message === 'can not read data file: report[daily] unit[2026-01-08] code[ELOOP]')
            assert.deepStrictEqual(await rowsWith(inBucket, { ...ctx, to: '2026-01-05' }), full.rows, '範圍外之無法判定之單位檔不列')
            let f05 = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-05')
            assert.deepStrictEqual(await rowsWith({ links: new Set([path.resolve(f05.head)]), statErrs: new Map([[f05.head, 'EACCES']]) }), full.rows, '只有stat失敗而讀得到者照常讀取(交讀取判定)')
            let atRoot = { extra: new Map([[rep, ['loop']]]), errs: new Map([[path.join(rep, 'loop'), 'EACCES']]) }
            await assert.rejects(withFsStandIn(atRoot, async () => runRead(a, ctx)), (err) => err.message === 'can not read data folder: report[daily] code[EACCES]', '可能有分桶之報表: 根層之無法判定之他項可能為分桶夾')
            let rootUnit = { extra: new Map([[rep, ['2026-01-08.head.json']]]), errs: new Map([[path.join(rep, '2026-01-08.head.json'), 'ELOOP']]) }
            await assert.rejects(withFsStandIn(rootUnit, async () => runRead(a, ctx)), (err) => err.message === 'can not read data folder: report[daily] code[ELOOP]', '可能有分桶之報表: 根層之單位檔名而分桶不合者亦可能為分桶夾(名稱不足以判定)')
            assert.deepStrictEqual(await rowsWith({ extra: new Map([[b26, ['notes.txt']]]), errs: new Map([[path.join(b26, 'notes.txt'), 'ELOOP']]) }), full.rows, '分桶夾內之非單位檔名不判定(略過)')
            st1 = { data: genDaily('2025-11-03', '2026-01-20') }
            st1.route = monthlyRoute(st1)
            let m = makeMonthlyAdapter({ firstDay: '2025-11-03' })
            let clock = createFakeTimers({ now: Date.parse('2026-01-21T12:00:00Z') })
            await runSave([{ adapter: m, datasets: ['value'] }], settingsOf(root, { toym: s1.base }, { s: { timers: clock } }))
            let mrep = path.resolve(root, 'toym', 'monthly')
            let mctx = { root, from: null, to: null, dataset: 'value', codes: null }
            let mfull = await runRead(m, mctx)
            let mUnit = { extra: new Map([[mrep, ['2025-10.head.json']]]), errs: new Map([[path.join(mrep, '2025-10.head.json'), 'ELOOP']]) }
            await assert.rejects(withFsStandIn(mUnit, async () => runRead(m, mctx)), (err) => err.message === 'can not read data file: report[monthly] unit[2025-10] code[ELOOP]', '無分桶之報表: 根層之單位檔以無法讀取reject')
            assert.deepStrictEqual(await rowsWith(mUnit, { ...mctx, from: '2025-11-03' }, m), mfull.rows.filter((x) => x.day >= '2025-11-03'), '範圍外之根層無法判定之單位檔不列')
            assert.deepStrictEqual(await rowsWith({ extra: new Map([[mrep, ['scratch', 'x.head.json']]]), errs: new Map([[path.join(mrep, 'scratch'), 'ELOOP'], [path.join(mrep, 'x.head.json'), 'EACCES']]) }, mctx, m), mfull.rows, '無分桶(未給bucketOf)之報表: 根層之無法判定之他項略過(不可能遮住單位, 不誤拒)')
        })

    })

})

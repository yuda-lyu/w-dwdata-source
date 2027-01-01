import assert from 'assert'
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { runSave, runDownload, runRead, readRun, readerOf, createSync, defineAdapter, RUN_KEYS } from '../src/WDwdataSource.mjs'
import { HOOKS } from '../src/adapter.mjs'
import { resetGates } from './tools/resetGates.mjs'
import { createFakeServer } from './tools/fakeServer.mjs'
import { createFakeTimers, waitUntil } from './tools/fakeTimers.mjs'
import { makeDailyAdapter, dailyRoute, makeMonthlyAdapter, monthlyRoute, makeYearlyAdapter, yearlyRoute, genDaily, valOf } from './tools/toyAdapters.mjs'
import * as netGuard from './tools/netGuard.mjs'


//規格: sgud/rule/rulebook_unit.md 之 SRC-UNIT-1(單位迴圈: 列單位→判斷已存→取得→驗證→提交→記帳)、SRC-UNIT-2(中間單位缺、壞、寫一半、雜湊不符、端點不同即重取; G1、X13)、SRC-UNIT-3(空回應之五類; unconfirmed記號待重驗; G2)、SRC-UNIT-4(單位失敗續抓他單位; G3)、SRC-UNIT-5(停抓只停同鍵, 冷卻跨輪)、SRC-UNIT-6(依鍵提交: replace新鍵集須涵蓋舊鍵集、merge以穩定鍵合併且舊鍵保留; 不自動刪除舊鍵; G13、H1、X11)、SRC-UNIT-7(寫前驗新本體、位元組相同不寫; X12)、SRC-UNIT-8(obtain: 一請求多單位〔全史分月〕、相鄰缺年一請求、跨頁去重; X2)、SRC-UNIT-9(結果物件; X18)、SRC-UNIT-10(紀錄與事件不含資料名稱、路徑與網址; X19、V20)、SRC-UNIT-11(讀取與下載之範圍裁切)
//玩具來源為合成資料(test/tools/toyAdapters.mjs), 非任何真實來源; 兩個本機假伺服器為兩個節制鍵(listen(0), 埠不同即主機不同)


let fdRoot = path.resolve('./test/_tmp/api-units')
let DEF = { timeRequestGap: 0, timeRequest: 30000, timeGrace: 0, userAgent: null }
let rsOf = (opt = {}) => readRun(readerOf('w-dwdata-source', 'test', opt, RUN_KEYS), DEF)
let DAYS = ['2025-12-30', '2025-12-31', '2026-01-02', '2026-01-05']


//files, 單位檔之路徑
let filesOf = (root, source, dir, bucket, key) => {
    let base = bucket === null ? path.join(root, source, ...dir, key) : path.join(root, source, ...dir, bucket, key)
    return { head: `${base}.head.json`, body: `${base}.body.gz` }
}
let readBody = (f) => zlib.gunzipSync(fs.readFileSync(f.body)).toString('utf8')


describe('api-units', function() {
    let s1 = null
    let s2 = null
    let st1 = null
    let st2 = null
    let logs = []
    let origLog = console.log

    before(async function() {
        netGuard.install()
        s1 = await createFakeServer((rq) => st1.route(rq))
        s2 = await createFakeServer((rq) => st2.route(rq))
        fs.rmSync(fdRoot, { recursive: true, force: true })
    })

    after(async function() {
        await s1.close()
        await s2.close()
        fs.rmSync(fdRoot, { recursive: true, force: true })
        assert.deepStrictEqual(netGuard.uninstall(), [])
    })

    beforeEach(function() {
        resetGates()
        st1 = { over: {}, rowsPer: () => 3 }
        st1.route = dailyRoute(st1)
        st2 = { over: {}, rowsPer: () => 3 }
        st2.route = dailyRoute(st2)
        s1.reqs.length = 0
        s2.reqs.length = 0
        logs = []
        console.log = (...a) => logs.push(a.join(' '))
    })

    afterEach(function() {
        console.log = origLog
        s1.releaseAll()
        s2.releaseAll()
    })

    let rootOf = (name) => path.join(fdRoot, name)
    let settingsOf = (root, endpoints, over = {}) => ({ root, endpoints, from: null, to: null, refetchDays: [], refetchRecent: 0, recheckMissing: false, run: rsOf(over.opt), ...over.s })
    let daily = () => makeDailyAdapter({ days: DAYS })

    describe('日單位原樣快照(replace)', function() {

        it('首次全存、再次全略過(不請求); 分桶為年; 結果物件', async function() {
            let root = rootOf('d-basic')
            let a = daily()
            let r = await runSave([{ adapter: a, datasets: ['rows', 'sum'] }], settingsOf(root, { toyd: s1.base }))
            assert.strictEqual(r.status, 'saved')
            assert.strictEqual(r.nSaved, 4)
            assert.strictEqual(r.first, '2025-12-30')
            assert.strictEqual(r.last, '2026-01-05')
            assert.deepStrictEqual(r.added.map((x) => [x.unit, x.n]), DAYS.map((d) => [d, 3]))
            assert.deepStrictEqual(r.failed, [])
            assert.strictEqual(r.fd, root)
            assert.ok(fs.existsSync(filesOf(root, 'toyd', ['daily'], '2025', '2025-12-30').head))
            assert.ok(fs.existsSync(filesOf(root, 'toyd', ['daily'], '2026', '2026-01-05').body))
            assert.strictEqual(s1.reqs.length, 4)
            let r2 = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.strictEqual(r2.status, 'upToDate')
            assert.strictEqual(r2.nSkipped, 4)
            assert.strictEqual(s1.reqs.length, 4, '已存且合格者不請求')
        })

        it('G1: 中間單位刪除、本體損毀、只有本體(寫到一半)者皆補回, 只請求該單位', async function() {
            let root = rootOf('d-g1')
            let a = daily()
            let st = () => settingsOf(root, { toyd: s1.base })
            await runSave([{ adapter: a, datasets: ['rows'] }], st())
            let f = filesOf(root, 'toyd', ['daily'], '2025', '2025-12-31')
            fs.rmSync(f.head)
            fs.rmSync(f.body)
            s1.reqs.length = 0
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], st())
            assert.strictEqual(r.nSaved, 1)
            assert.deepStrictEqual(s1.reqs.map((q) => q.path), ['/d/2025-12-31'])
            let g = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02')
            fs.writeFileSync(g.body, Buffer.from('broken'))
            let h = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-05')
            fs.rmSync(h.head)
            s1.reqs.length = 0
            let r2 = await runSave([{ adapter: a, datasets: ['rows'] }], st())
            assert.strictEqual(r2.nSaved, 2)
            assert.deepStrictEqual(s1.reqs.map((q) => q.path).sort(), ['/d/2026-01-02', '/d/2026-01-05'])
            assert.strictEqual(JSON.parse(readBody(g)).rows.length, 3)
        })

        it('X13: 本體換成同大小之他內容(表頭雜湊不符)即重抓; 端點改變者全部重抓(G15)', async function() {
            let root = rootOf('d-x13')
            let a = daily()
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let g = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02')
            let txt = readBody(g)
            let forged = txt.replace(`"v":${valOf('2026-01-02', 0)}`, `"v":${valOf('2026-01-02', 0) + 1}`)
            assert.strictEqual(forged.length, txt.length)
            assert.notStrictEqual(forged, txt)
            fs.writeFileSync(g.body, zlib.gzipSync(Buffer.from(forged)))
            s1.reqs.length = 0
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual(s1.reqs.map((q) => q.path), ['/d/2026-01-02'])
            assert.strictEqual(r.nSaved, 1)
            assert.strictEqual(readBody(g), txt)
            let r2 = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s2.base }))
            assert.strictEqual(r2.nSaved, 4)
            assert.strictEqual(s2.reqs.length, 4)
            assert.strictEqual(JSON.parse(fs.readFileSync(g.head, 'utf8')).endpoint, s2.base)
        })

        it('G2: 已過寬限之空回應寫unconfirmed記號並記入missing, 其後不自動重抓; recheckMissing重驗後補上; transient不寫、outOfWindow記入unavailable、closed為終態', async function() {
            let root = rootOf('d-g2')
            let a = daily()
            st1.over['2026-01-02'] = { body: { empty: 'unconfirmed' } }
            st1.over['2026-01-05'] = { body: { empty: 'transient' } }
            st1.over['2025-12-31'] = { body: { empty: 'closed' } }
            st1.over['2025-12-30'] = { body: { empty: 'outOfWindow' } }
            let r = await runSave([{ adapter: a, datasets: ['rows', 'sum'] }], settingsOf(root, { toyd: s1.base }))
            assert.strictEqual(r.nMarked, 2)
            assert.strictEqual(r.nPending, 1)
            assert.deepStrictEqual(r.unavailable.map((x) => x.unit), ['2025-12-30'])
            assert.deepStrictEqual(r.missing, [{ dataset: 'rows', unit: '2026-01-02' }, { dataset: 'sum', unit: '2026-01-02' }])
            assert.strictEqual(r.status, 'saved')
            assert.ok(!fs.existsSync(filesOf(root, 'toyd', ['daily'], '2026', '2026-01-05').head))
            assert.strictEqual(JSON.parse(fs.readFileSync(filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02').head, 'utf8')).state, 'unconfirmed')
            s1.reqs.length = 0
            let r2 = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.ok(!s1.reqs.some((q) => q.path === '/d/2026-01-02' || q.path === '/d/2025-12-31'), '記號之單位不自動重抓')
            assert.deepStrictEqual(r2.missing, [{ dataset: 'rows', unit: '2026-01-02' }])
            delete st1.over['2026-01-02']
            let r3 = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { recheckMissing: true } }))
            assert.ok(r3.nSaved >= 1)
            assert.deepStrictEqual(r3.missing, [])
            let rd = await runRead(a, { root, from: null, to: null, dataset: 'rows', codes: null })
            assert.ok(rd.rows.some((x) => x.day === '2026-01-02'))
        })

        it('G3: 單位失敗記入failed、續抓他單位; 下次自然補抓', async function() {
            let root = rootOf('d-g3')
            let a = daily()
            st1.over['2025-12-31'] = { status: 500, body: 'err' }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { opt: { retryTimes: 0 } }))
            assert.strictEqual(r.status, 'failed')
            assert.strictEqual(r.nSaved, 3)
            assert.deepStrictEqual(r.failed, [{ source: 'toyd', report: 'daily', unit: '2025-12-31', kind: 'httpError', httpStatus: 500, attempts: 1, request: 2 }])
            assert.strictEqual(r.kind, 'httpError')
            delete st1.over['2025-12-31']
            let r2 = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.strictEqual(r2.nSaved, 1)
            assert.strictEqual(r2.status, 'saved')
        })

        it('限流只停同鍵: 一鍵之Retry-After過長即停該鍵其後之單位(notRequested), 他鍵照抓; 冷卻跨輪', async function() {
            let root = rootOf('d-halt')
            let a = daily()
            let b = makeDailyAdapter({ days: DAYS, source: 'toye' })
            st1.over['2025-12-31'] = { status: 429, headers: { 'Retry-After': '3600' } }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }, { adapter: b, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base, toye: s2.base }))
            assert.strictEqual(r.status, 'failed')
            assert.strictEqual(r.halted, true)
            assert.deepStrictEqual(r.haltedKeys, [s1.host])
            assert.deepStrictEqual(r.failed.map((x) => [x.source, x.unit, x.kind]), [['toyd', '2025-12-31', 'rateLimited'], ['toyd', '2026-01-02', 'notRequested'], ['toyd', '2026-01-05', 'notRequested']])
            assert.deepStrictEqual(s1.reqs.map((q) => q.path), ['/d/2025-12-30', '/d/2025-12-31'])
            assert.strictEqual(s2.reqs.length, 4, '他鍵照抓')
            let r2 = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.strictEqual(s1.reqs.length, 2, '冷卻中之鍵於下一輪亦不送出')
            assert.ok(r2.failed.every((x) => x.kind === 'notRequested'))
        })

        it('依鍵提交replace(X11、G13、H1): 少鍵與等量換鍵皆不覆蓋(shrunk, anomaly); 超集寫入(added); 位元組相同不寫; 鍵不減而值改變寫入(changed); 既有資料而回空不覆蓋', async function() {
            let root = rootOf('d-commit')
            let a = daily()
            let st = (opt) => settingsOf(root, { toyd: s1.base }, { s: { refetchDays: ['2026-01-02'] }, opt })
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let g = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02')
            let orig = fs.readFileSync(g.body)
            let rows = (ids) => ({ body: { day: '2026-01-02', rows: ids.map((i) => ({ id: `2026-01-02#${i}`, v: valOf('2026-01-02', i) })) } })
            st1.over['2026-01-02'] = rows([0, 1])
            let r1 = await runSave([{ adapter: a, datasets: ['rows'] }], st())
            assert.deepStrictEqual(r1.shrunk, [{ source: 'toyd', report: 'daily', unit: '2026-01-02', nOld: 3, nNew: 2, nLost: 1 }])
            assert.strictEqual(r1.status, 'anomaly')
            assert.ok(fs.readFileSync(g.body).equals(orig))
            st1.over['2026-01-02'] = rows([0, 1, 9]) //等量換鍵(R1)
            let r2 = await runSave([{ adapter: a, datasets: ['rows'] }], st())
            assert.deepStrictEqual(r2.shrunk.map((x) => [x.nOld, x.nNew, x.nLost]), [[3, 3, 1]])
            assert.ok(fs.readFileSync(g.body).equals(orig))
            st1.over['2026-01-02'] = rows([0, 1, 2, 3])
            let r3 = await runSave([{ adapter: a, datasets: ['rows'] }], st())
            assert.strictEqual(r3.status, 'saved')
            assert.deepStrictEqual(r3.added.map((x) => [x.unit, x.n]), [['2026-01-02', 1]])
            let headTxt = fs.readFileSync(g.head, 'utf8')
            let r4 = await runSave([{ adapter: a, datasets: ['rows'] }], st())
            assert.strictEqual(r4.nUnchanged, 1)
            assert.strictEqual(r4.status, 'upToDate')
            assert.strictEqual(fs.readFileSync(g.head, 'utf8'), headTxt, '位元組相同不寫(表頭之取得時刻不變)')
            st1.over['2026-01-02'] = { body: { day: '2026-01-02', rows: [0, 1, 2, 3].map((i) => ({ id: `2026-01-02#${i}`, v: 7 + i })) } }
            let r5 = await runSave([{ adapter: a, datasets: ['rows'] }], st())
            assert.deepStrictEqual(r5.changed.map((x) => [x.unit, x.n]), [['2026-01-02', null]])
            st1.over['2026-01-02'] = { body: { empty: 'unconfirmed' } }
            let before = fs.readFileSync(g.body)
            let r6 = await runSave([{ adapter: a, datasets: ['rows'] }], st())
            assert.deepStrictEqual(r6.shrunk.map((x) => [x.nOld, x.nNew]), [[4, 0]])
            assert.ok(fs.readFileSync(g.body).equals(before))
        })

        it('X12: 新本體不過checkStored者該單位失敗且不寫(不覆蓋既有之檔)', async function() {
            let root = rootOf('d-x12')
            let a = daily()
            st1.over['2026-01-05'] = { body: { day: '2026-01-04', rows: [] } }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2026-01-05', 'invalidBody']])
            assert.ok(!fs.existsSync(filesOf(root, 'toyd', ['daily'], '2026', '2026-01-05').head))
            st1.over['2026-01-02'] = { body: { day: '2026-01-02', rows: [{ id: 5 }] } }
            let g = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02')
            let orig = fs.readFileSync(g.body)
            let r2 = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { refetchDays: ['2026-01-02'] } }))
            assert.ok(r2.failed.some((x) => x.unit === '2026-01-02' && x.kind === 'invalidBody'))
            assert.ok(fs.readFileSync(g.body).equals(orig))
        })

        it('stop: 下一個單位前停止送出', async function() {
            let root = rootOf('d-stop')
            let a = daily()
            let stopped = false
            let onTrace = (e) => {
                if (e.type === 'unit' && e.state === 'saved') {
                    stopped = true
                }
            }
            let signal = { stopped: () => stopped, onStop: () => () => {}, onTrace }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }), signal)
            assert.strictEqual(r.nSaved, 1)
            assert.strictEqual(r.stopped, true)
            assert.strictEqual(s1.reqs.length, 1)
        })

        it('同步之stop於重試等待中生效(X15): 該輪立即結束(stopped), 不等重試之時刻、不再送出', async function() {
            let root = rootOf('d-syncstop')
            let a = daily()
            let clock = createFakeTimers()
            st1.over['2025-12-30'] = { status: 500 }
            let p = null
            let sc = null
            let onTrace = (e) => {
                if (e.type === 'retry') {
                    queueMicrotask(() => sc.stop())
                }
            }
            sc = createSync((signal) => {
                p = runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { timers: clock }, opt: { timeRetry: 60000 } }), signal)
                return p
            }, { timeSyncInterval: 3600000, label: 'toyd', timers: clock, onTrace })
            sc.run()
            await waitUntil(() => p !== null)
            let r = await p
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2025-12-30', 'stopped']])
            assert.strictEqual(r.nSaved, 0)
            assert.strictEqual(s1.reqs.length, 1)
            assert.strictEqual(clock.mono(), 0)
            assert.strictEqual(clock.pending(), 0, '計時器皆已取消')
        })

        it('X19、V20: 紀錄與事件不含資料名稱、儲存路徑與網址; 寫檔失敗記saveError(只印錯誤碼)', async function() {
            let root = rootOf('secretName')
            let a = daily()
            fs.mkdirSync(path.join(root, 'toyd', 'daily'), { recursive: true })
            fs.writeFileSync(path.join(root, 'toyd', 'daily', '2025'), 'file in the way') //分桶之路徑為檔案: 讀為不存在, 寫入必敗
            let ev = []
            st1.over['2025-12-31'] = { status: 404 }
            st1.over['2026-01-05'] = { status: 429, headers: { 'Retry-After': '3600' } } //停抓事件亦不含主機
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { opt: { useShowLog: true, onTrace: (e) => ev.push(e) } }))
            assert.ok(r.failed.some((x) => x.unit === '2025-12-30' && x.kind === 'saveError'))
            assert.ok(r.failed.some((x) => x.unit === '2025-12-31' && x.kind === 'notFound'))
            assert.ok(logs.some((s) => s.startsWith('can not save toyd report[daily] unit[2025-12-30]')))
            assert.ok(logs.some((s) => s.startsWith('can not get toyd report[daily] unit[2025-12-31]')))
            let all = logs.join('\n') + JSON.stringify(ev)
            assert.ok(!all.includes('secretName'), '不含資料名稱')
            assert.ok(!all.includes(fdRoot), '不含路徑')
            assert.ok(!all.includes('127.0.0.1'), '不含網址與主機')
            assert.ok(ev.some((e) => e.type === 'unit' && e.state === 'saved'))
            assert.ok(ev.some((e) => e.type === 'halt') && ev.some((e) => e.type === 'done'))
        })

        it('runRead: 範圍裁切、missing、壞檔即reject(不含路徑)、資料夾不存在回空; runDownload: 範圍內之列、失敗回ok為false', async function() {
            let root = rootOf('d-read')
            let a = daily()
            st1.over['2026-01-02'] = { body: { empty: 'unconfirmed' } }
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let rd = await runRead(a, { root, from: '2025-12-31', to: '2026-01-05', dataset: 'rows', codes: null })
            assert.deepStrictEqual([...new Set(rd.rows.map((x) => x.day))], ['2025-12-31', '2026-01-05'])
            assert.deepStrictEqual(rd.missing, ['2026-01-02'])
            assert.strictEqual(rd.rows[0].v, valOf('2025-12-31', 0))
            assert.deepStrictEqual((await runRead(a, { root, from: '2026-01-03', to: null, dataset: 'rows', codes: null })).missing, [], '範圍外之記號不列')
            let sum = await runRead(a, { root, from: null, to: null, dataset: 'sum', codes: null })
            assert.deepStrictEqual(sum.rows.map((x) => x.day), ['2025-12-30', '2025-12-31', '2026-01-05'])
            assert.deepStrictEqual(await runRead(a, { root: rootOf('none'), from: null, to: null, dataset: 'rows', codes: null }), { rows: [], missing: [] })
            fs.writeFileSync(filesOf(root, 'toyd', ['daily'], '2025', '2025-12-31').body, Buffer.from('x'))
            await assert.rejects(runRead(a, { root, from: null, to: null, dataset: 'rows', codes: null }), (err) => err.message === 'invalid data file: must be a complete file written by the save function (save again to fetch it), report[daily] unit[2025-12-31]')
            delete st1.over['2026-01-02']
            let dl = await runDownload(a, { endpoint: s1.base, from: '2025-12-31', to: '2026-01-02', dataset: 'rows', run: rsOf() })
            assert.strictEqual(dl.ok, true)
            assert.deepStrictEqual([...new Set(dl.rows.map((x) => x.day))], ['2025-12-31', '2026-01-02'])
            st1.over['2026-01-02'] = { status: 404 }
            let dl2 = await runDownload(a, { endpoint: s1.base, from: '2025-12-31', to: '2026-01-02', dataset: 'rows', run: rsOf() })
            assert.deepStrictEqual(dl2, { ok: false, rows: null, kind: 'notFound' })
        })

        it('設定不合即reject固定訊息; 鉤子須經defineAdapter', async function() {
            let a = daily()
            await assert.rejects(runSave([], {}), /^Error: invalid groups: must be a non-empty array/)
            await assert.rejects(runSave([{ adapter: { ...a }, datasets: ['rows'] }], {}), /^Error: invalid groups\[0\]: must be/)
            await assert.rejects(runSave([{ adapter: a, datasets: ['nope'] }], {}), /^Error: invalid groups\[0\]: must be/)
            await assert.rejects(runSave([{ adapter: a, datasets: ['rows'] }], settingsOf('relative/x', { toyd: s1.base })), /^Error: invalid settings\.root: must be an absolute path$/)
            await assert.rejects(runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(rootOf('x'), { toyd: 'http://127.0.0.1:1/?q' })), /^Error: invalid settings\.endpoints/)
            await assert.rejects(runSave([{ adapter: a, datasets: ['rows'] }], { ...settingsOf(rootOf('x'), { toyd: s1.base }), run: {} }), /^Error: invalid settings\.run: must be the result of readRun$/)
            await assert.rejects(runRead({}, {}), /^Error: invalid adapter: must be a result of defineAdapter$/)
            await assert.rejects(runDownload(a, { endpoint: s1.base }), /^Error: invalid ctx/)
            assert.strictEqual(s1.reqs.length, 0)
        })

    })

    describe('失敗之分類、守門與其他契約(複審補案)', function() {
        let mkCustom = (over) => {
            let d = daily()
            let base = Object.fromEntries(HOOKS.filter((k) => d[k] !== null && d[k] !== undefined).map((k) => [k, d[k]]))
            return defineAdapter({ ...base, ...over })
        }

        it('檔案存在而無法讀取者記readError、不請求、不覆寫(不當成壞檔)', async function() {
            let root = rootOf('c-readerr')
            let a = daily()
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let f = filesOf(root, 'toyd', ['daily'], '2025', '2025-12-31')
            let body = fs.readFileSync(f.body)
            fs.rmSync(f.head)
            fs.mkdirSync(f.head)
            s1.reqs.length = 0
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2025-12-31', 'readError']])
            assert.strictEqual(s1.reqs.length, 0)
            assert.ok(fs.readFileSync(f.body).equals(body))
            assert.ok(logs.some((s) => s.startsWith('can not read toyd report[daily] unit[2025-12-31]')))
        })

        it('端點改變或雜湊不符之舊檔仍作為依鍵提交之基準: 新回應少鍵者不覆蓋(shrunk), 鍵不減者照寫(含位元組相同)', async function() {
            let root = rootOf('c-guard')
            let a = daily()
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let g = filesOf(root, 'toyd', ['daily'], '2026', '2026-01-02')
            let orig = fs.readFileSync(g.body)
            st2.over['2026-01-02'] = { body: { day: '2026-01-02', rows: [0, 1].map((i) => ({ id: `2026-01-02#${i}`, v: valOf('2026-01-02', i) })) } }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s2.base }))
            assert.deepStrictEqual(r.shrunk.map((x) => [x.unit, x.nOld, x.nNew]), [['2026-01-02', 3, 2]])
            assert.strictEqual(r.nSaved, 3, '其餘單位(位元組相同)仍重寫表頭之端點')
            assert.ok(fs.readFileSync(g.body).equals(orig))
            assert.strictEqual(JSON.parse(fs.readFileSync(filesOf(root, 'toyd', ['daily'], '2026', '2026-01-05').head, 'utf8')).endpoint, s2.base)
        })

        it('同鍵連續netFailTimes次連線失敗即停該鍵(其後notRequested)', async function() {
            let root = rootOf('c-netfail')
            let a = daily()
            for (let d of DAYS) {
                st1.over[d] = 'destroy'
            }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { opt: { retryTimes: 0, netFailTimes: 2 } }))
            assert.deepStrictEqual(r.failed.map((x) => x.kind), ['network', 'network', 'notRequested', 'notRequested'])
            assert.deepStrictEqual(r.haltedKeys, [s1.host])
            assert.strictEqual(s1.reqs.length, 2)
        })

        it('classifyStatus帶halt:source(冷卻為0)者本次執行其後之單位皆不送(來源層停抓)', async function() {
            let root = rootOf('c-srchalt')
            let a = mkCustom({ classifyStatus: (status) => (status === 418 ? { kind: 'blocked', halt: 'source', retryAfter: 0 } : null) })
            st1.over['2025-12-31'] = { status: 418 }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual(r.haltedSources, ['toyd'])
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2025-12-31', 'blocked'], ['2026-01-02', 'notRequested'], ['2026-01-05', 'notRequested']])
            assert.strictEqual(s1.reqs.length, 2)
        })

        it('refetchRecent只重取範圍內最近之單位; recheckMissing重取資料集無列之單位', async function() {
            let root = rootOf('c-refetch')
            let a = daily()
            st1.rowsPer = (d) => (d === '2026-01-02' ? 0 : 3)
            let r0 = await runSave([{ adapter: a, datasets: ['rows', 'sum'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual(r0.missing, [{ dataset: 'rows', unit: '2026-01-02' }])
            s1.reqs.length = 0
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { refetchRecent: 1 } }))
            assert.deepStrictEqual(s1.reqs.map((q) => q.path), ['/d/2026-01-05'])
            s1.reqs.length = 0
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.strictEqual(s1.reqs.length, 0)
            st1.rowsPer = () => 3
            let r3 = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { recheckMissing: true } }))
            assert.deepStrictEqual(s1.reqs.map((q) => q.path), ['/d/2026-01-02'])
            assert.deepStrictEqual(r3.added.map((x) => [x.unit, x.n]), [['2026-01-02', 3]])
        })

        it('鉤子之不合皆歸固定之失敗分類(invalidKeys、invalidEmpty、invalidUnit、listError、obtainError), 不外露來源之錯誤原文', async function() {
            let root = rootOf('c-kinds')
            let s = () => settingsOf(root, { toyd: s1.base })
            let r1 = await runSave([{ adapter: mkCustom({ keysOf: () => ['a', 'a'] }), datasets: ['rows'] }], s())
            assert.ok(r1.failed.length === 4 && r1.failed.every((x) => x.kind === 'invalidKeys'))
            st1.over['2026-01-02'] = { body: { empty: 'weird' } }
            let r2 = await runSave([{ adapter: daily(), datasets: ['rows'] }], s())
            assert.deepStrictEqual(r2.failed.map((x) => [x.unit, x.kind]), [['2026-01-02', 'invalidEmpty']])
            let lister = async () => ({ units: [{ key: '../x' }, { key: '2026-01-07' }], failed: [{ unit: '2026-01', kind: 'calendar', httpStatus: 500, attempts: 2 }], pending: 0 })
            let r3 = await runSave([{ adapter: mkCustom({ listUnits: lister, isUnitKey: () => true }), datasets: ['rows'] }], s())
            assert.deepStrictEqual(r3.failed.map((x) => [x.unit, x.kind, x.httpStatus, x.attempts]), [['..?x', 'invalidUnit', null, 0], ['2026-01', 'calendar', 500, 2]])
            assert.strictEqual(r3.nSaved, 1)
            let boom = async () => {
                throw new Error('SecretHookText')
            }
            let r4 = await runSave([{ adapter: mkCustom({ listUnits: boom }), datasets: ['rows'] }], s())
            assert.deepStrictEqual(r4.failed, [{ source: 'toyd', report: 'daily', unit: null, kind: 'listError', httpStatus: null, attempts: 0, request: null }])
            let r5 = await runSave([{ adapter: mkCustom({ obtain: boom }), datasets: ['rows'] }], settingsOf(rootOf('c-kinds2'), { toyd: s1.base }))
            assert.ok(r5.failed.length === 4 && r5.failed.every((x) => x.kind === 'obtainError'))
            assert.ok(!logs.join('\n').includes('SecretHookText'))
        })

        it('rowsOf拋錯: runRead以固定訊息reject(不含來源之錯誤原文), runDownload回rowsError', async function() {
            let root = rootOf('c-rows')
            await runSave([{ adapter: daily(), datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let rowsOf = () => {
                throw new Error('SecretRowText')
            }
            let bad = mkCustom({ rowsOf })
            await assert.rejects(runRead(bad, { root, from: null, to: null, dataset: 'rows', codes: null }), (err) => err.message === 'can not convert rows: report[daily] unit[2025-12-30]')
            let dl = await runDownload(bad, { endpoint: s1.base, from: '2025-12-30', to: '2025-12-30', dataset: 'rows', run: rsOf() })
            assert.deepStrictEqual(dl, { ok: false, rows: null, kind: 'rowsError' })
        })

        it('keysOf收codes為null之parsed: 來源於空Set只驗不轉換列者, 依鍵提交之守門仍有效', async function() {
            let root = rootOf('c-codes')
            let d = daily()
            let checkStored = (body, head, unit, codes) => {
                let ck = d.checkStored(body, head, unit, codes)
                if (ck.ok && ck.parsed && codes instanceof Set) {
                    return { ok: true, parsed: { ...ck.parsed, rows: ck.parsed.rows.filter((r) => codes.has(r.id)) } } //空Set: 不轉換列
                }
                return ck
            }
            let a = mkCustom({ checkStored })
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            st1.over['2026-01-02'] = { body: { day: '2026-01-02', rows: [{ id: '2026-01-02#0', v: valOf('2026-01-02', 0) }] } }
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }, { s: { refetchDays: ['2026-01-02'] } }))
            assert.deepStrictEqual(r.shrunk.map((x) => [x.unit, x.nOld, x.nNew]), [['2026-01-02', 3, 1]])
        })

        it('第一段(讀既有之檔)中途停止即不再讀檔亦不請求', async function() {
            let root = rootOf('c-prestop')
            let a = daily()
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            let ev = []
            let stopped = false
            let signal = { stopped: () => stopped, onStop: () => () => {}, onTrace: (e) => ev.push(e) }
            s1.reqs.length = 0
            let nCk = 0
            let b = defineAdapter({
                ...Object.fromEntries(HOOKS.filter((k) => a[k] !== null && a[k] !== undefined).map((k) => [k, a[k]])),
                listUnits: async (...x) => {
                    let lu = await a.listUnits(...x)
                    stopped = true //列出單位後即停(以事件觸發, 不依查詢停止之次數)
                    return lu
                },
                checkStored: (...x) => {
                    nCk++
                    return a.checkStored(...x)
                }
            })
            let r = await runSave([{ adapter: b, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }), signal)
            assert.strictEqual(r.stopped, true)
            assert.strictEqual(r.nSkipped, 0)
            assert.strictEqual(ev.length, 0)
            assert.strictEqual(s1.reqs.length, 0)
            assert.strictEqual(nCk, 0, '不再讀檔(各已存之檔皆未經checkStored)')
        })

        it('runRead只讀分桶與bucketOf相符之檔; 單位之結果與listUnits之列序無關(原則2)', async function() {
            let root = rootOf('c-bucket')
            let rev = makeDailyAdapter({ days: [...DAYS].reverse() })
            let r = await runSave([{ adapter: rev, datasets: ['rows'] }], settingsOf(root, { toyd: s1.base }))
            assert.deepStrictEqual(r.added.map((x) => x.unit), DAYS)
            assert.deepStrictEqual([r.first, r.last, r.stopped], ['2025-12-30', '2026-01-05', false])
            let f = filesOf(root, 'toyd', ['daily'], '2025', '2025-12-31')
            let wrong = filesOf(root, 'toyd', ['daily'], '2026', '2025-12-31')
            fs.copyFileSync(f.head, wrong.head)
            fs.copyFileSync(f.body, wrong.body)
            let rd = await runRead(daily(), { root, from: null, to: null, dataset: 'sum', codes: null })
            assert.deepStrictEqual(rd.rows.map((x) => x.day), DAYS)
        })
    })

    describe('月單位一請求取全史再分月(merge; 形同全史型來源)', function() {
        let NOW = Date.parse('2026-01-21T12:00:00Z')
        let msOf = (st) => {
            st.route = monthlyRoute(st)
            return st
        }

        beforeEach(function() {
            st1 = msOf({ data: genDaily('2025-11-03', '2026-01-20') })
        })

        let mkM = () => makeMonthlyAdapter({ firstDay: '2025-11-03' })
        let stM = (root, timers, over = {}) => settingsOf(root, { toym: s1.base }, { s: { timers, ...over } })

        it('一請求存多個月; 開放中之月每輪重取(仍只一請求), 已過之月略過; 新日計入added', async function() {
            let root = rootOf('m-basic')
            let a = mkM()
            let clock = createFakeTimers({ now: NOW })
            let r = await runSave([{ adapter: a, datasets: ['value'] }], stM(root, clock))
            assert.strictEqual(r.status, 'saved')
            assert.deepStrictEqual(r.added.map((x) => [x.unit, x.n]), [['2025-11', 28], ['2025-12', 31], ['2026-01', 20]])
            assert.strictEqual(s1.reqs.length, 1, '全史一請求(R7)')
            let rd = await runRead(a, { root, from: null, to: null, dataset: 'value', codes: null })
            assert.deepStrictEqual(rd.rows, st1.data)
            st1.data.push({ day: '2026-01-21', v: valOf('2026-01-21', 0) })
            let r2 = await runSave([{ adapter: a, datasets: ['value'] }], stM(root, clock))
            assert.strictEqual(s1.reqs.length, 2)
            assert.strictEqual(r2.nSkipped, 2)
            assert.deepStrictEqual(r2.added.map((x) => [x.unit, x.n]), [['2026-01', 1]])
        })

        it('merge不刪舊鍵(X11): 回應缺某日者保留並記入notInResponse, 值改變者以新值為準並記入changed, status為anomaly', async function() {
            let root = rootOf('m-merge')
            let a = mkM()
            let clock = createFakeTimers({ now: NOW })
            await runSave([{ adapter: a, datasets: ['value'] }], stM(root, clock))
            st1.data = st1.data.filter((x) => x.day !== '2026-01-05').map((x) => (x.day === '2026-01-06' ? { day: x.day, v: 1 } : x))
            let r = await runSave([{ adapter: a, datasets: ['value'] }], stM(root, clock))
            assert.deepStrictEqual(r.notInResponse, [{ source: 'toym', report: 'monthly', unit: '2026-01', n: 1 }])
            assert.deepStrictEqual(r.changed, [{ source: 'toym', report: 'monthly', unit: '2026-01', n: 1 }])
            assert.strictEqual(r.status, 'anomaly')
            let rd = await runRead(a, { root, from: '2026-01-05', to: '2026-01-06', dataset: 'value', codes: null })
            assert.deepStrictEqual(rd.rows, [{ day: '2026-01-05', v: valOf('2026-01-05', 0) }, { day: '2026-01-06', v: 1 }])
        })

        it('底層守住不刪舊鍵: 來源之mergeBodies丟失舊鍵者該單位mergeError、不寫', async function() {
            let root = rootOf('m-mergeerr')
            let clock = createFakeTimers({ now: NOW })
            await runSave([{ adapter: mkM(), datasets: ['value'] }], stM(root, clock))
            let good = mkM()
            let bad = defineAdapter({ ...Object.fromEntries(HOOKS.filter((k) => good[k] !== null && good[k] !== undefined).map((k) => [k, good[k]])), mergeBodies: (o, n) => good.mergeBodies([], n) })
            let f = filesOf(root, 'toym', ['monthly'], null, '2026-01')
            let before = fs.readFileSync(f.body)
            st1.data = st1.data.filter((x) => x.day !== '2026-01-05')
            let r = await runSave([{ adapter: bad, datasets: ['value'] }], stM(root, clock))
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2026-01', 'mergeError']])
            assert.ok(fs.readFileSync(f.body).equals(before))
        })

        it('merge之既有資料而回空者保留舊檔、記入notInResponse; mergeBodies之changed含非兩者皆有之鍵者mergeError', async function() {
            let root = rootOf('m-empty')
            let a = mkM()
            let clock = createFakeTimers({ now: NOW })
            await runSave([{ adapter: a, datasets: ['value'] }], stM(root, clock))
            let f = filesOf(root, 'toym', ['monthly'], null, '2025-12')
            let before = fs.readFileSync(f.body)
            let full = st1.data
            st1.data = full.filter((x) => !x.day.startsWith('2025-12')) //全史仍涵蓋最早日, 只缺12月
            let r = await runSave([{ adapter: a, datasets: ['value'] }], stM(root, clock, { refetchDays: ['2025-12-10'] }))
            assert.deepStrictEqual(r.notInResponse.filter((x) => x.unit === '2025-12').map((x) => x.n), [31])
            assert.strictEqual(r.status, 'anomaly')
            assert.ok(fs.readFileSync(f.body).equals(before))
            st1.data = full
            let good = mkM()
            let bad = defineAdapter({ ...Object.fromEntries(HOOKS.filter((k) => good[k] !== null && good[k] !== undefined).map((k) => [k, good[k]])), mergeBodies: (o, n) => ({ ...good.mergeBodies(o, n), changed: ['1999-01-01'] }) })
            let r2 = await runSave([{ adapter: bad, datasets: ['value'] }], stM(root, clock))
            assert.deepStrictEqual(r2.failed.map((x) => [x.unit, x.kind]), [['2026-01', 'mergeError']])
        })

        it('單月不合格只該月失敗(G3), 其他月照存; 刪除中間之月下輪補回(G1)且仍只一請求', async function() {
            let root = rootOf('m-g3')
            let a = mkM()
            let clock = createFakeTimers({ now: NOW })
            st1.data = st1.data.map((x) => (x.day === '2025-12-15' ? { day: x.day, v: 1.5 } : x))
            let r = await runSave([{ adapter: a, datasets: ['value'] }], stM(root, clock))
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2025-12', 'invalidBody']])
            assert.strictEqual(r.nSaved, 2)
            assert.strictEqual(s1.reqs.length, 1)
            st1.data = genDaily('2025-11-03', '2026-01-20')
            let r2 = await runSave([{ adapter: a, datasets: ['value'] }], stM(root, clock))
            assert.deepStrictEqual(r2.added.map((x) => x.unit), ['2025-12'])
            let f = filesOf(root, 'toym', ['monthly'], null, '2025-11')
            fs.rmSync(f.head)
            fs.rmSync(f.body)
            let r3 = await runSave([{ adapter: a, datasets: ['value'] }], stM(root, clock))
            assert.deepStrictEqual(r3.added.map((x) => [x.unit, x.n]), [['2025-11', 28]])
            assert.strictEqual(s1.reqs.length, 3)
            fs.rmSync(f.head) //只刪表頭(只有本體): 本體為基準, 重寫表頭而鍵未增(非added)
            let r4 = await runSave([{ adapter: a, datasets: ['value'] }], stM(root, clock))
            assert.strictEqual(r4.nSaved, 1)
            assert.deepStrictEqual(r4.added, [])
            assert.ok(fs.existsSync(f.head))
        })

        it('H1: 不完整之回應(只含最新數日)不當成功——各月皆invalid、不寫; 完整後補齊', async function() {
            let root = rootOf('m-h1')
            let a = mkM()
            let clock = createFakeTimers({ now: NOW })
            let full = st1.data
            st1.data = full.slice(-3)
            let r = await runSave([{ adapter: a, datasets: ['value'] }], stM(root, clock))
            assert.strictEqual(r.status, 'failed')
            assert.deepStrictEqual(r.failed.map((x) => [x.unit, x.kind]), [['2025-11', 'invalid'], ['2025-12', 'invalid'], ['2026-01', 'invalid']])
            assert.strictEqual(r.nSaved, 0)
            assert.strictEqual(s1.reqs.length, 1, '失敗亦只一請求(快取於env.cache)')
            assert.ok(!fs.existsSync(path.join(root, 'toym')))
            st1.data = full
            let r2 = await runSave([{ adapter: a, datasets: ['value'] }], stM(root, clock))
            assert.strictEqual(r2.nSaved, 3)
        })

        it('runDownload: 多月只一請求, 依範圍裁切', async function() {
            let a = mkM()
            let clock = createFakeTimers({ now: NOW })
            let dl = await runDownload(a, { endpoint: s1.base, from: '2025-12-30', to: '2026-01-02', dataset: 'value', run: rsOf(), timers: clock })
            assert.strictEqual(dl.ok, true)
            assert.deepStrictEqual(dl.rows.map((x) => x.day), ['2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02'])
            assert.strictEqual(s1.reqs.length, 1)
        })

    })

    describe('年單位相鄰缺年一請求、分頁(merge; 形同分頁型來源)', function() {
        //2021~2024每年7列(id逐筆相異), 每頁5列且重複前一頁之末列(跨頁重複)
        let ROWS = []
        for (let y of [2021, 2022, 2023, 2024]) {
            for (let i = 0; i < 7; i++) {
                let day = `${y}-${String(1 + i).padStart(2, '0')}-${String(10 + i).padStart(2, '0')}`
                ROWS.push({ id: `${y}#${i}`, day, v: valOf(day, i) })
            }
        }
        let YEARS = ['2019', '2020', '2021', '2022', '2023', '2024']
        let mkY = () => makeYearlyAdapter({ startYear: 2021, years: YEARS })

        beforeEach(function() {
            st1 = { rows: ROWS, pageSize: 5 }
            st1.route = yearlyRoute(st1)
        })

        it('相鄰缺年一請求(分頁)、跨頁去重; 市場起始前之年為notListed(終態)', async function() {
            let root = rootOf('y-basic')
            let a = mkY()
            let r = await runSave([{ adapter: a, datasets: ['pos'] }], settingsOf(root, { toyy: s1.base }))
            assert.strictEqual(r.status, 'saved')
            assert.strictEqual(r.nMarked, 2)
            assert.deepStrictEqual(r.added.map((x) => [x.unit, x.n]), [['2021', 7], ['2022', 7], ['2023', 7], ['2024', 7]])
            assert.ok(s1.reqs.length > 1, '分頁')
            assert.ok(s1.reqs.every((q) => q.query.startsWith('?from=2019-01-01&to=2024-12-31&page=')), '缺年相鄰者一個查詢範圍')
            assert.strictEqual(JSON.parse(fs.readFileSync(filesOf(root, 'toyy', ['yearly', 'mkt'], null, '2019').head, 'utf8')).state, 'notListed')
            for (let y of ['2022', '2024']) {
                fs.rmSync(filesOf(root, 'toyy', ['yearly', 'mkt'], null, y).head)
                fs.rmSync(filesOf(root, 'toyy', ['yearly', 'mkt'], null, y).body)
            }
            s1.reqs.length = 0
            let r2 = await runSave([{ adapter: a, datasets: ['pos'] }], settingsOf(root, { toyy: s1.base }))
            assert.deepStrictEqual(r2.added.map((x) => x.unit), ['2022', '2024'])
            assert.deepStrictEqual([...new Set(s1.reqs.map((q) => q.query.replace(/&page=\d+$/, '')))], ['?from=2022-01-01&to=2022-12-31', '?from=2024-01-01&to=2024-12-31'])
            assert.strictEqual(r2.nSkipped, 4)
        })

        it('存完整之單位, 讀取時依範圍裁切(年中範圍)', async function() {
            let root = rootOf('y-range')
            let a = mkY()
            let r = await runSave([{ adapter: a, datasets: ['pos'] }], settingsOf(root, { toyy: s1.base }, { s: { from: '2022-06-15', to: '2023-03-01' } }))
            assert.deepStrictEqual(r.added.map((x) => [x.unit, x.n]), [['2022', 7], ['2023', 7]])
            let rd = await runRead(a, { root, from: '2022-06-15', to: '2023-03-01', dataset: 'pos', codes: null })
            let want = ROWS.filter((x) => x.day >= '2022-06-15' && x.day <= '2023-03-01')
            assert.ok(want.length > 0 && want.length < 14)
            assert.deepStrictEqual(rd.rows, want)
        })

    })

})

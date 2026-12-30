import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { runSave, runRead, readRun, readerOf, defineAdapter, RUN_KEYS } from '../src/WDwdataSource.mjs'
import { HOOKS } from '../src/adapter.mjs'
import { resetGates } from './tools/resetGates.mjs'
import { createFakeServer } from './tools/fakeServer.mjs'
import { createFakeTimers } from './tools/fakeTimers.mjs'
import { makeDailyAdapter, dailyRoute, makeMonthlyAdapter, monthlyRoute, makeYearlyAdapter, yearlyRoute, genDaily } from './tools/toyAdapters.mjs'
import * as netGuard from './tools/netGuard.mjs'


//規格: sgud/rule/rulebook_unit.md 之 SRC-UNIT-2、SRC-UNIT-3(已存之檔不合格而本輪來源回無資料者記unrepaired, 不論其本體可否解析)、SRC-UNIT-14(補回表頭之當輪有舊鍵不在新回應者, 取得時刻記為不明而仍重取)、SRC-UNIT-9(first、last只計寫入資料之單位)、SRC-UNIT-10(冷卻中未送出者同鍵只印一次)、SRC-UNIT-11(只檢核範圍內之單位)
//合成資料之玩具來源(test/tools/toyAdapters.mjs); 本機假伺服器(listen(0)); netGuard擋非本機之連線


let fdRoot = path.resolve('./test/_tmp/api-unitsRepair')
let DEF = { timeRequestGap: 0, timeRequest: 30000, timeGrace: 0, userAgent: null }
let rsOf = (opt = {}) => readRun(readerOf('w-dwdata-source', 'test', opt, RUN_KEYS), DEF)
let UNKNOWN = '1970-01-01T00:00:00.000Z' //取得時刻不明(帳本SRC-UNIT-14)
let DAY = '2026-01-02'
let pick = (a) => Object.fromEntries(HOOKS.filter((k) => a[k] !== null && a[k] !== undefined).map((k) => [k, a[k]]))


//damage, 使已存單位不合格而本體仍可解析: 表頭遺失、雜湊不符、大小不符、端點不同
let damage = {
    headMissing: (fh) => fs.rmSync(fh),
    hash: (fh) => fs.writeFileSync(fh, JSON.stringify({ ...JSON.parse(fs.readFileSync(fh, 'utf8')), sha256: '0'.repeat(64) })),
    size: (fh) => {
        let h = JSON.parse(fs.readFileSync(fh, 'utf8'))
        fs.writeFileSync(fh, JSON.stringify({ ...h, size: h.size + 1 }))
    },
    endpoint: (fh) => fs.writeFileSync(fh, JSON.stringify({ ...JSON.parse(fs.readFileSync(fh, 'utf8')), endpoint: 'http://127.0.0.1:1/' })),
}


describe('api-unitsRepair', function() {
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
        assert.deepEqual(netGuard.uninstall(), [])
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
    let settingsOf = (root, source, over = {}) => ({ root, endpoints: { [source]: s1.base }, from: null, to: null, refetchDays: [], refetchRecent: 0, recheckMissing: false, run: rsOf(over.opt), ...over.s })
    let bytesOf = (f) => (fs.existsSync(f) ? fs.readFileSync(f).toString('hex') : null)

    //已結束之月與年: 列於本輪、已於單位結束後取得(合格時即略過)
    let monthly = () => {
        st1 = { data: genDaily('2026-01-01', '2026-01-31') }
        st1.route = monthlyRoute(st1)
        return {
            adapter: makeMonthlyAdapter({ firstDay: '2026-01-01', lastMonth: '2026-01' }),
            source: 'toym',
            key: '2026-01',
            dir: ['toym', 'monthly'],
            drop: () => st1.data.splice(14, 1),
            all: st1.data.slice(),
            restore: (v) => {
                st1.data = v
            }
        }
    }
    let yearly = () => {
        st1 = { rows: ['a', 'b', 'c'].map((id, i) => ({ id, day: `2024-0${i + 1}-01`, v: i })), pageSize: 10 }
        st1.route = yearlyRoute(st1)
        return {
            adapter: makeYearlyAdapter({ startYear: 2024, years: ['2024'] }),
            source: 'toyy',
            key: '2024',
            dir: ['toyy', 'yearly', 'mkt'],
            drop: () => st1.rows.splice(1, 1),
            all: st1.rows.slice(),
            restore: (v) => {
                st1.rows = v
            }
        }
    }

    it('已存之檔不合格而本體可解析, 本輪來源回無資料者記unrepaired(四種不合格、四類空回應): 不寫記號、兩檔不動, 不記shrunk, 每輪皆報; 來源有資料即修復', async function() {
        //規格: SRC-UNIT-2、SRC-UNIT-3(shrunk只用於合格之已存單位)
        for (let how of Object.keys(damage)) {
            for (let cls of ['unconfirmed', 'notListed', 'closed', 'transient']) {
                let tag = `${how}/${cls}`
                resetGates()
                st1.over = {}
                let root = rootOf(`s5-${how}-${cls}`)
                let a = makeDailyAdapter({ days: [DAY] })
                let ev = []
                let go = () => runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, 'toyd', { opt: { onTrace: (e) => ev.push(e) } }))
                await go()
                let fh = path.join(root, 'toyd', 'daily', '2026', `${DAY}.head.json`)
                let fb = path.join(root, 'toyd', 'daily', '2026', `${DAY}.body.gz`)
                damage[how](fh)
                let before = [bytesOf(fh), bytesOf(fb)]
                st1.over[DAY] = { body: { empty: cls } }
                for (let i = 0; i < 2; i++) {
                    ev.length = 0
                    let r = await go()
                    assert.deepEqual(r.failed, [{ source: 'toyd', report: 'daily', unit: DAY, kind: 'unrepaired', httpStatus: null, attempts: 0, request: null }], tag)
                    assert.deepEqual([r.status, r.shrunk, r.missing, r.nMarked, r.nPending, r.nSaved, r.nUnchanged], ['failed', [], [], 0, 0, 0, 0], tag)
                    assert.deepEqual(ev.filter((e) => e.type === 'unit').map((e) => [e.state, e.kind]), [['failed', 'unrepaired']], tag)
                    assert.deepEqual([bytesOf(fh), bytesOf(fb)], before, tag)
                }
                st1.over = {}
                let r3 = await go()
                assert.deepEqual([r3.status, r3.nSaved, r3.failed], ['saved', 1, []], tag)
            }
        }
    })

    it('依鍵合併之報表亦然: 不合格而本體可解析之月回無資料者記unrepaired, 不記notInResponse', async function() {
        let m = monthly()
        let root = rootOf('s5-merge')
        let clock = createFakeTimers({ now: Date.parse('2026-03-10T00:00:00Z') })
        let go = () => runSave([{ adapter: m.adapter, datasets: ['value'] }], settingsOf(root, m.source, { s: { timers: clock } }))
        st1.data = genDaily('2025-12-01', '2026-01-31') //全史含前一月, 使本月缺席時回應仍完整
        m.adapter = makeMonthlyAdapter({ firstDay: '2025-12-01', lastMonth: '2026-01' })
        await go()
        fs.rmSync(path.join(root, ...m.dir, '2026-01.head.json'))
        st1.data = genDaily('2025-12-01', '2025-12-31')
        let r = await go()
        assert.deepEqual([r.status, r.failed.map((x) => [x.unit, x.kind]), r.notInResponse, r.nMarked], ['failed', [['2026-01', 'unrepaired']], [], 0])
    })

    it('窗外(outOfWindow)而本體可解析者照舊記unavailable(刪檔後無從重取, 不提示修復); 合格之已存單位回無資料者照舊記shrunk', async function() {
        //規格: SRC-UNIT-3之窗外段(既有裁定; 守既有行為)
        let root = rootOf('s5-window')
        let a = makeDailyAdapter({ days: [DAY, '2026-01-05'] })
        await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, 'toyd'))
        fs.rmSync(path.join(root, 'toyd', 'daily', '2026', `${DAY}.head.json`))
        st1.over = { [DAY]: { body: { empty: 'outOfWindow' } }, '2026-01-05': { body: { empty: 'unconfirmed' } } }
        let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, 'toyd', { s: { refetchDays: ['2026-01-05'] } }))
        assert.deepEqual([r.status, r.failed, r.unavailable.map((x) => x.unit), r.shrunk.map((x) => x.unit)], ['anomaly', [], [DAY], ['2026-01-05']])
    })

    it('補回表頭之當輪有舊鍵不在新回應者, 不視為已定稿: 其後各輪仍重取並回報; 來源補齊後取得時刻照常前進、不再重取', async function() {
        //規格: SRC-UNIT-14(不論來源之isOpen看不看取得時刻: 月型看, 年型不看)
        for (let [name, mk] of [['monthly', monthly], ['yearly', yearly]]) {
            for (let how of ['headMissing', 'hash']) {
                let tag = `${name}/${how}`
                resetGates()
                let m = mk()
                let root = rootOf(`s6-${name}-${how}`)
                let clock = createFakeTimers({ now: Date.parse('2026-03-10T00:00:00Z') })
                let go = () => runSave([{ adapter: m.adapter, datasets: m.adapter.datasets }], settingsOf(root, m.source, { s: { timers: clock } }))
                let fh = path.join(root, ...m.dir, `${m.key}.head.json`)
                await go()
                assert.equal((await go()).nSkipped, 1, `${tag}: 前提, 合格而已結束者略過`)
                damage[how](fh)
                m.drop()
                for (let i = 0; i < 3; i++) {
                    clock.advance(86400000)
                    let r = await go()
                    assert.deepEqual([r.status, r.notInResponse.map((x) => [x.unit, x.n]), r.nSkipped], ['anomaly', [[m.key, 1]], 0], `${tag} 第${i + 1}輪`)
                    assert.equal(JSON.parse(fs.readFileSync(fh, 'utf8')).fetchedAt, UNKNOWN, tag)
                }
                m.restore(m.all)
                clock.advance(86400000)
                let r2 = await go()
                assert.deepEqual([r2.status, r2.notInResponse, r2.nUnchanged], ['upToDate', [], 1], tag)
                assert.equal(JSON.parse(fs.readFileSync(fh, 'utf8')).fetchedAt, '2026-03-14T00:00:00.000Z', `${tag}: 補齊之輪之取得時刻`)
                assert.equal((await go()).nSkipped, 1, `${tag}: 其後不再重取`)
            }
        }
    })

    it('補回表頭之當輪無舊鍵缺席者, 取得時刻為本輪(照舊), 其後略過', async function() {
        //守既有行為
        let m = monthly()
        let root = rootOf('s6-full')
        let clock = createFakeTimers({ now: Date.parse('2026-03-10T00:00:00Z') })
        let go = () => runSave([{ adapter: m.adapter, datasets: ['value'] }], settingsOf(root, m.source, { s: { timers: clock } }))
        let fh = path.join(root, ...m.dir, `${m.key}.head.json`)
        await go()
        fs.rmSync(fh)
        clock.advance(86400000)
        assert.equal((await go()).nSaved, 1)
        assert.equal(JSON.parse(fs.readFileSync(fh, 'utf8')).fetchedAt, '2026-03-11T00:00:00.000Z')
        assert.equal((await go()).nSkipped, 1)
    })

    it('合格而已結束之單位以refetchDays重取且有舊鍵缺席者, 移除選項後照舊略過(不因此轉為開放)', async function() {
        //守既有行為: 取得時刻不明之處置只用於補回表頭者
        let m = yearly()
        let root = rootOf('s6-forced')
        let clock = createFakeTimers({ now: Date.parse('2026-03-10T00:00:00Z') })
        let go = (s = {}) => runSave([{ adapter: m.adapter, datasets: ['pos'] }], settingsOf(root, m.source, { s: { timers: clock, ...s } }))
        await go()
        m.drop()
        assert.equal((await go({ refetchDays: ['2024-01-01'] })).notInResponse.length, 1)
        let r = await go()
        assert.deepEqual([r.nSkipped, r.notInResponse], [1, []])
    })

    it('first、last為本輪寫入資料之單位: 只寫空回應記號之輪為null(記號之數見nMarked), 記號不計入範圍', async function() {
        //規格: SRC-UNIT-9(守既有行為)
        let root = rootOf('s7')
        let days = ['2026-01-02', '2026-01-05', '2026-01-06']
        let a = makeDailyAdapter({ days })
        st1.over = Object.fromEntries(days.map((d) => [d, { body: { empty: 'unconfirmed' } }]))
        let go = (s) => runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, 'toyd', { s }))
        let r1 = await go({})
        assert.deepEqual([r1.status, r1.nMarked, r1.nSaved, r1.first, r1.last], ['saved', 3, 0, null, null])
        delete st1.over['2026-01-05']
        let r2 = await go({ recheckMissing: true })
        assert.deepEqual([r2.nSaved, r2.first, r2.last], [1, '2026-01-05', '2026-01-05'])
    })

    it('跨呼叫冷卻中而未送出者: 同一次執行、同一節制鍵至多印一列(並行之請求亦然); 不同鍵各印, 下一次執行另印; 已送出之失敗照印', async function() {
        //規格: SRC-UNIT-10
        let s2 = await createFakeServer((rq) => st1.route(rq))
        try {
            let root = rootOf('s12')
            let a = makeDailyAdapter({ days: ['2026-01-02', '2026-01-05'] })
            let c = (body) => ({ kind: 'ok', result: body })
            let b = defineAdapter({
                ...pick(a),
                obtain: async (unit, env) => {
                    let urls = [`${env.endpoint}d/${unit.key}?p=1`, `${env.endpoint}d/${unit.key}?p=2`, `${s2.base}d/${unit.key}`]
                    let rs = await Promise.all(urls.map((url, i) => env.fetch({ url }, c, { label: `p${i + 1}` })))
                    return rs.find((r) => r.kind !== 'ok')
                },
            })
            let go = (ad) => runSave([{ adapter: ad, datasets: ['rows'] }], settingsOf(root, 'toyd', { opt: { retryTimes: 0, netFailTimes: 0 } }))
            let rowsOf = (k) => logs.filter((s) => s.includes(`kind[${k}]`)).map((s) => /unit\[(.+?)\] req\[(.+?)\]/.exec(s)).map((x) => `${x[1]} ${x[2]}`)
            st1.over = { '2026-01-02': { status: 403 }, '2026-01-05': { status: 403 } }
            await go(b) //兩鍵皆停抓而設冷卻(並行之第2個同鍵請求於第1個停抓後未送出)
            assert.deepEqual(rowsOf('blocked').sort(), ['2026-01-02 p1', '2026-01-02 p3'], '已送出之失敗照印')
            assert.deepEqual(logs.filter((s) => s.includes('req[p1]')), ['can not get toyd report[daily] unit[2026-01-02] req[p1] kind[blocked] status[403] code[null] attempts[1] request[1]'])
            assert.deepEqual(rowsOf('notRequested'), ['2026-01-02 p2'])
            for (let i = 0; i < 2; i++) {
                logs.length = 0
                s1.reqs.length = 0
                let r = await go(b)
                assert.equal(s1.reqs.length, 0, '冷卻中不送出')
                assert.deepEqual(rowsOf('notRequested').sort(), ['2026-01-02 p1', '2026-01-02 p3'], `第${i + 2}次執行: 每鍵一列`)
                assert.deepEqual([r.kind, r.failed.map((x) => x.kind)], ['notRequested', ['notRequested', 'notRequested']], '結果不變')
            }
        }
        finally {
            await s2.close()
        }
    })

    it('請求本身不合(invalidRequest)而未送出者逐個印出, 不受「同鍵一列」之限', async function() {
        //規格: SRC-UNIT-10(去重只及於冷卻中而未送出者)
        let root = rootOf('s12b')
        let a = makeDailyAdapter({ days: [DAY] })
        let b = defineAdapter({
            ...pick(a),
            obtain: async (unit, env) => {
                let c = (body) => ({ kind: 'ok', result: body })
                await env.fetch({ url: 'ftp://127.0.0.1/a' }, c, { label: 'p1' })
                return await env.fetch({ url: 'ftp://127.0.0.1/b' }, c, { label: 'p2' })
            },
        })
        let r = await runSave([{ adapter: b, datasets: ['rows'] }], settingsOf(root, 'toyd'))
        assert.equal(s1.reqs.length, 0)
        assert.deepEqual(r.failed.map((x) => x.kind), ['invalidRequest'])
        assert.deepEqual(logs.filter((s) => s.includes('kind[invalidRequest]')), ['p1', 'p2'].map((p, i) => `can not get toyd report[daily] unit[2026-01-02] req[${p}] kind[invalidRequest] status[null] code[request] attempts[0] request[${i + 1}]`))
    })

    it('isOpen所得之env帶該單位之鍵: 於其內取得而失敗者, 紀錄列之unit為該單位(不為list)', async function() {
        //規格: SRC-UNIT-10(紀錄列指明單位)
        let root = rootOf('s12c')
        let ps = []
        let b = defineAdapter({
            ...pick(makeDailyAdapter({ days: [DAY] })),
            isOpen: (unit, env) => {
                ps.push(env.fetch({ url: 'ftp://127.0.0.1/a' }, (body) => ({ kind: 'ok', result: body }), { label: 'chk' }))
                return false
            },
        })
        let r = await runSave([{ adapter: b, datasets: ['rows'] }], settingsOf(root, 'toyd'))
        await Promise.all(ps)
        assert.equal(r.nSaved, 1)
        assert.deepEqual([...new Set(logs.filter((s) => s.includes('req[chk]')).map((s) => /unit\[(.+?)\]/.exec(s)[1]))], [DAY])
    })

    it('已存資料而資料集無列之單位, 本輪回空之每一條路徑皆記入missing(replace與merge、有鍵與0鍵、五類空回應); 未存者只有unconfirmed記入', async function() {
        //規格: SRC-UNIT-3(已存資料而缺列者, 本輪不論結果皆記入missing; 不合格之已存檔記unrepaired者除外)
        let bodyOf = (ids) => Buffer.from(JSON.stringify({ day: DAY, rows: ids.map((id) => ({ id })) }))
        let ms = [{ dataset: 'a', unit: DAY }]
        //各格之應然: [shrunk之nOld, notInResponse之n, nPending, unavailable之數]
        let wantOf = (commit, nKeys, cls) => {
            if (cls === 'outOfWindow') {
                return [[], [], 0, 1]
            }
            if (cls === 'transient' && nKeys === 0) {
                return [[], [], 1, 0]
            }
            return commit === 'replace' ? [[nKeys], [], 0, 0] : [[], nKeys > 0 ? [nKeys] : [], 0, 0]
        }
        let CLS = ['closed', 'notListed', 'unconfirmed', 'transient', 'outOfWindow']
        let n = 0
        let nOpen = 0
        //lackOf, 非同步之isMissing: 依所交入之已存解析結果判定, 且經數輪事件迴圈才完成(未等待完成者於返回時仍有未完成者)
        let lackOf = async (p, ds, lack) => {
            nOpen++
            for (let i = 0; i < 5; i++) {
                await new Promise((resolve) => setImmediate(resolve))
            }
            nOpen--
            return Array.isArray(p.rows) && lack && ds === 'a'
        }
        for (let commit of ['replace', 'merge']) {
            for (let stored of ['keys', 'none', 'absent', 'headMissing']) {
                for (let cls of CLS) {
                    for (let lack of [true, false]) {
                        let tag = `${commit}/${stored}/${cls}/${lack}`
                        let mode = 'data'
                        let a = defineAdapter({
                            ...pick(makeDailyAdapter({ days: [DAY] })),
                            datasets: ['a', 'b'],
                            commit,
                            ...(commit === 'merge' ? { mergeBodies: (o, v) => ({ body: bodyOf([...new Set([...o.rows, ...v.rows].map((r) => r.id))]), changed: [] }) } : {}),
                            obtain: async () => (mode === 'data' ? { kind: 'ok', body: bodyOf(stored === 'none' ? [] : ['x', 'y']) } : { kind: 'empty', result: null }),
                            classifyEmpty: () => cls,
                            checkStored: (b, head) => (head.state === 'data' ? { ok: true, parsed: JSON.parse(b.toString('utf8')) } : { ok: true, parsed: null }),
                            keysOf: (p) => p.rows.map((r) => r.id),
                            isMissing: (p, ds) => lackOf(p, ds, lack),
                        })
                        let root = rootOf(`miss-${++n}`)
                        let go = () => runSave([{ adapter: a, datasets: ['a', 'b'] }], settingsOf(root, 'toyd', { s: { refetchDays: [DAY] } }))
                        if (stored !== 'absent') {
                            assert.deepEqual((await go()).missing, lack ? ms : [], tag)
                        }
                        if (stored === 'headMissing') {
                            damage.headMissing(path.join(root, 'toyd', 'daily', '2026', `${DAY}.head.json`))
                        }
                        mode = 'empty'
                        let r = await go()
                        assert.equal(nOpen, 0, tag)
                        let got = [r.shrunk.map((x) => x.nOld), r.notInResponse.map((x) => x.n), r.nPending, r.unavailable.length]
                        if (stored === 'absent') {
                            assert.deepEqual([got, r.nMarked], [[[], [], cls === 'transient' ? 1 : 0, cls === 'outOfWindow' ? 1 : 0], ['closed', 'notListed', 'unconfirmed'].includes(cls) ? 1 : 0], tag)
                            assert.deepEqual(r.missing, cls === 'unconfirmed' ? [{ dataset: 'a', unit: DAY }, { dataset: 'b', unit: DAY }] : [], tag)
                            continue
                        }
                        if (stored === 'headMissing' && cls !== 'outOfWindow') {
                            assert.deepEqual([r.failed.map((x) => x.kind), got, r.missing], [['unrepaired'], [[], [], 0, 0], []], tag)
                            continue
                        }
                        assert.deepEqual([got, r.failed], [wantOf(commit, stored === 'none' ? 0 : 2, cls), []], tag)
                        assert.deepEqual(r.missing, lack ? ms : [], tag)
                    }
                }
            }
        }
        assert.equal(n, 80)
    })

    it('runRead只檢核範圍內之單位: 範圍外之壞檔不影響, 範圍含之即拒', async function() {
        //規格: SRC-UNIT-11(守既有行為)
        let root = rootOf('s13')
        let a = makeDailyAdapter({ days: ['2026-01-02', '2026-01-05'] })
        await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, 'toyd'))
        fs.writeFileSync(path.join(root, 'toyd', 'daily', '2026', '2026-01-02.body.gz'), 'x')
        let read = (from) => runRead(a, { root, from, to: null, dataset: 'rows', codes: null })
        assert.equal((await read('2026-01-05')).rows.length, 3)
        await assert.rejects(read(null), /^Error: invalid data file: .* unit\[2026-01-02\]$/)
    })

})

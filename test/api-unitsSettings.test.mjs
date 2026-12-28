import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { runSave, runDownload, runRead, readRun, readerOf, defineAdapter, fixedOffsetClock, RUN_KEYS } from '../src/WDwdataSource.mjs'
import { resetGates } from './tools/resetGates.mjs'
import { waitUntil } from './tools/fakeTimers.mjs'
import * as netGuard from './tools/netGuard.mjs'


//規格: sgud/rule/rulebook_contract.md 之 SRC-UNIT-12(runSave、runDownload、runRead之設定: 入口取快照, 檢測之值即使用之值; 陣列元素逐一檢測; 訊息指明不合之鍵)、SRC-UNIT-1(存檔與下載之失敗分類一致; 停止於下一個單位前生效)、SRC-UNIT-11(無分桶之報表略過根層之子資料夾)
//來源為合成資料且不送請求(obtain直接回本體); netGuard擋非本機之連線


let fdRoot = path.resolve('./test/_tmp/api-unitsSettings')
let URL1 = 'http://demo.example/'
let URL2 = 'http://changed.example/'
let D1 = '2026-01-02'
let D2 = '2026-01-03'
let MSG_CTX_SAVE = 'invalid groups[0]: must be { adapter, datasets } with an adapter from defineAdapter and a non-empty subset of its datasets'
let MSG_CTX_DOWNLOAD = 'invalid ctx: must be { endpoint, from, to, dataset, run }'
let MSG_CTX_READ = 'invalid ctx: must be { root, from, to, dataset, codes }'
let MSG_ENDPOINTS = 'invalid settings.endpoints: must be an object of URLs keyed by source'


let rsOf = (opt = {}) => readRun(readerOf('w-dwdata-source', 'test', opt, RUN_KEYS), { timeRequestGap: 0, timeRequest: 30000, timeGrace: 0, userAgent: null })


//adapterOf, 日單位之示範來源: 資料集rows各列為'<日>#<代號>', sum為一列; env記錄listUnits所見之環境
let adapterOf = (over = {}, envs = []) => defineAdapter({
    source: 'demo',
    dir: ['daily'],
    datasets: ['rows', 'sum'],
    clock: fixedOffsetClock(0),
    fmt: 'json',
    commit: 'replace',
    keysOf: (p) => p.ids,
    listUnits: async (env) => {
        envs.push(env)
        return { units: [{ key: D1 }, { key: D2 }], failed: [], pending: 0 }
    },
    unitKeyOfDay: (d) => d,
    isUnitKey: (k) => /^\d{4}-\d{2}-\d{2}$/.test(k),
    obtain: async (u) => ({ kind: 'ok', body: Buffer.from(JSON.stringify({ day: u.key, ids: ['a', 'b'] })) }),
    classifyEmpty: () => 'unconfirmed',
    checkStored: (body, head, unit) => {
        let p = JSON.parse(body.toString('utf8'))
        return { ok: p.day === unit.key, parsed: p }
    },
    isMissing: () => false,
    rowsOf: (p, ds, range) => {
        if ((range.from !== null && p.day < range.from) || (range.to !== null && p.day > range.to)) {
            return []
        }
        return ds === 'rows' ? p.ids.map((id) => `${p.day}#${id}`) : [`${p.day}=${p.ids.length}`]
    },
    ...over,
})


let withThrow = (o, k) => Object.defineProperty({ ...o }, k, {
    enumerable: true,
    get: () => {
        throw new Error('getter')
    }
})


describe('api-unitsSettings', function() {
    let logs = []
    let origLog = console.log

    before(function() {
        netGuard.install()
        fs.rmSync(fdRoot, { recursive: true, force: true })
    })

    after(function() {
        fs.rmSync(fdRoot, { recursive: true, force: true })
        assert.deepEqual(netGuard.uninstall(), [])
    })

    beforeEach(function() {
        resetGates()
        logs = []
        console.log = (...a) => logs.push(a.join(' '))
    })

    afterEach(function() {
        console.log = origLog
    })

    let settingsOf = (name, over = {}) => ({ root: path.join(fdRoot, name), endpoints: { demo: URL1 }, from: null, to: null, refetchDays: [], refetchRecent: 0, recheckMissing: false, run: rsOf(), ...over })
    let save = (a, s, signal) => runSave([{ adapter: a, datasets: ['rows'] }], s, signal)
    let messageOf = async (p) => {
        try {
            await p
        }
        catch (err) {
            return err.message
        }
        return null
    }

    it('runSave: 呼叫後改動groups與settings(含其內之物件與陣列)不影響本次', async function() {
        let envs = []
        let a = adapterOf({}, envs)
        let groups = [{ adapter: a, datasets: ['rows'] }]
        let s = settingsOf('snap', { from: D1, to: D2, refetchDays: [D1], run: { ...rsOf(), useShowLog: true, timeGrace: 7 } })
        let root = s.root
        let run = s.run
        let p = runSave(groups, s)
        groups[0].datasets.push('sum')
        groups.push(null)
        s.root = path.join(fdRoot, 'snap-other')
        s.endpoints.demo = URL2
        s.endpoints = null
        s.from = 'x'
        s.to = 'x'
        s.refetchDays.push(D2)
        s.refetchRecent = 9
        s.recheckMissing = true
        run.timeGrace = 8
        run.useShowLog = false
        s.run = null
        s.timers = {}
        let r = await p
        assert.equal(r.status, 'saved')
        assert.equal(r.fd, root)
        assert.deepEqual(r.datasets, ['rows'])
        assert.equal(envs.length, 1)
        assert.equal(envs[0].endpoint, URL1)
        assert.equal(envs[0].from, D1)
        assert.equal(envs[0].to, D2)
        assert.deepEqual(envs[0].forceDays, [D1])
        assert.equal(envs[0].timeGrace, 7)
        assert.ok(logs.some((m) => m.startsWith('get [demo/daily] finish, saved[2]')), '結束之紀錄亦依呼叫時之useShowLog')
        assert.ok(!fs.existsSync(path.join(fdRoot, 'snap-other')))
    })

    it('runDownload: 呼叫後改動ctx不影響本次', async function() {
        let envs = []
        let a = adapterOf({}, envs)
        let ctx = { endpoint: URL1, from: D1, to: D1, dataset: 'rows', run: { ...rsOf(), useShowLog: true } }
        let run = ctx.run
        let p = runDownload(a, ctx)
        ctx.dataset = 'sum'
        ctx.from = D2
        ctx.to = D2
        ctx.endpoint = URL2
        run.useShowLog = false
        ctx.run = null
        assert.deepEqual(await p, { ok: true, rows: [`${D1}#a`, `${D1}#b`], kind: '' })
        assert.equal(envs[0].endpoint, URL1)
        assert.deepEqual(logs, [`get demo rows unit[${D1}] rows[2]`, `get demo rows unit[${D2}] rows[0]`])
    })

    it('runRead: 呼叫後改動ctx與其codes(Set)不影響本次; codes非一般之Set者原樣交checkStored, 未給為null', async function() {
        let s = settingsOf('read')
        await save(adapterOf(), s)
        let seen = []
        let a = adapterOf({
            checkStored: (body, head, unit, codes) => {
                seen.push(codes instanceof Set ? [...codes] : codes)
                return { ok: true, parsed: JSON.parse(body.toString('utf8')) }
            }
        })
        let codes = new Set(['x'])
        let ctx = { root: s.root, from: D2, to: D2, dataset: 'rows', codes }
        let p = runRead(a, ctx)
        ctx.dataset = 'sum'
        ctx.from = D1
        ctx.to = null
        ctx.root = path.join(fdRoot, 'read-other')
        ctx.codes = null
        codes.add('later')
        assert.deepEqual(await p, { rows: [`${D2}#a`, `${D2}#b`], missing: [] })
        assert.deepEqual(seen, [['x']])
        let own = { has: () => true }
        for (let [v, want] of [[own, own], [undefined, null], [null, null]]) {
            seen.length = 0
            await runRead(a, { root: s.root, from: D1, to: D1, dataset: 'rows', codes: v })
            assert.equal(seen.length, 1)
            assert.equal(seen[0], want)
        }
        class MySet extends Set {}
        let mine = new MySet(['y'])
        let got = null
        let b = adapterOf({
            checkStored: (body, head, unit, c) => {
                got = c
                return { ok: true, parsed: JSON.parse(body.toString('utf8')) }
            }
        })
        await runRead(b, { root: s.root, from: D1, to: D1, dataset: 'rows', codes: mine })
        assert.equal(got, mine)
    })

    it('設定之各鍵只讀一次, 讀取拋錯者以固定訊息拒絕(不外露原錯誤)', async function() {
        let a = adapterOf()
        let reads = {}
        let watch = (o, tag) => {
            let w = {}
            for (let k of Object.keys(o)) {
                Object.defineProperty(w, k, {
                    enumerable: true,
                    get: () => {
                        reads[`${tag}.${k}`] = (reads[`${tag}.${k}`] || 0) + 1
                        return o[k]
                    }
                })
            }
            return w
        }
        let s = settingsOf('once')
        s.endpoints = watch(s.endpoints, 'endpoints')
        s.run = watch(s.run, 'run')
        let r = await runSave([watch({ adapter: a, datasets: ['rows'] }, 'group')], watch(s, 'settings'))
        assert.equal(r.nSaved, 2)
        let names = [...Object.keys(s).map((k) => `settings.${k}`), 'endpoints.demo', ...RUN_KEYS.map((k) => `run.${k}`), 'group.adapter', 'group.datasets']
        assert.deepEqual(reads, Object.fromEntries(names.map((k) => [k, 1])))

        let base = settingsOf('throw')
        for (let k of Object.keys(base)) {
            assert.equal(await messageOf(save(a, withThrow(base, k))), 'invalid settings: must be a readable object', k)
        }
        assert.equal(await messageOf(save(a, { ...base, endpoints: withThrow({}, 'demo') })), MSG_ENDPOINTS)
        assert.equal(await messageOf(save(a, { ...base, run: withThrow(rsOf(), 'timeRequest') })), 'invalid settings.run: must be the result of readRun')
        assert.equal(await messageOf(runSave([withThrow({ adapter: a, datasets: ['rows'] }, 'datasets')], base)), MSG_CTX_SAVE)
        let cd = { endpoint: URL1, from: D1, to: D1, dataset: 'rows', run: rsOf() }
        for (let k of Object.keys(cd)) {
            assert.equal(await messageOf(runDownload(a, withThrow(cd, k))), MSG_CTX_DOWNLOAD, k)
        }
        let cr = { root: base.root, from: D1, to: D1, dataset: 'rows', codes: null }
        for (let k of Object.keys(cr)) {
            assert.equal(await messageOf(runRead(a, withThrow(cr, k))), MSG_CTX_READ, k)
        }
        assert.equal(await messageOf(runSave([{ adapter: a, datasets: ['rows'] }], null)), 'invalid settings: must be a readable object')
        assert.equal(await messageOf(runDownload(a, null)), MSG_CTX_DOWNLOAD)
        assert.equal(await messageOf(runRead(a, null)), MSG_CTX_READ)
        assert.equal(await messageOf(runSave([null], base)), MSG_CTX_SAVE)
    })

    it('runSave、runDownload之網址: 合格而未正規化者照收, 鉤子收到正規化之值(與readEndpoint一致); 不合格者仍拒', async function() {
        let i = 0
        for (let [v, want] of [['https://demo.example', 'https://demo.example/'], ['HTTPS://demo.example:443/x', 'https://demo.example/x/'], [URL1, URL1]]) {
            let envs = []
            let a = adapterOf({}, envs)
            i++
            let s = settingsOf(`url${i}`, { endpoints: { demo: v } })
            assert.equal((await save(a, s)).nSaved, 2)
            assert.equal((await save(a, { ...s, endpoints: { demo: want } })).nSkipped, 2, '兩種寫法為同一端點, 已存者略過')
            assert.equal((await runDownload(a, { endpoint: v, from: D1, to: D1, dataset: 'rows', run: rsOf() })).ok, true)
            assert.deepEqual(envs.map((e) => e.endpoint), [want, want, want])
        }
        for (let v of ['https://demo.example/?q', 'ftp://demo.example/', 'https://u:p@demo.example/', '', null, undefined, 5]) {
            assert.equal(await messageOf(save(adapterOf(), settingsOf('urlx', { endpoints: { demo: v } }))), MSG_ENDPOINTS)
            assert.equal(await messageOf(runDownload(adapterOf(), { endpoint: v, from: D1, to: D1, dataset: 'rows', run: rsOf() })), MSG_CTX_DOWNLOAD)
        }
        assert.equal(await messageOf(save(adapterOf(), settingsOf('urlx', { endpoints: null }))), MSG_ENDPOINTS)
    })

    it('陣列元素逐一檢測: 空洞視為無效元素(datasets、refetchDays)', async function() {
        let a = adapterOf()
        let sparse = (...vs) => {
            let r = new Array(vs.length + 1)
            vs.forEach((v, i) => {
                r[i] = v
            })
            return r
        }
        for (let ds of [sparse('rows'), sparse(), ['rows', 'none'], [], 'rows', null]) {
            assert.equal(await messageOf(runSave([{ adapter: a, datasets: ds }], settingsOf('sparse'))), MSG_CTX_SAVE)
        }
        for (let ds of [sparse(D1), sparse(), [D1, '2026-02-30'], D1, null]) {
            assert.equal(await messageOf(save(a, settingsOf('sparse', { refetchDays: ds }))), 'invalid settings.refetchDays: must be the result of readRefetch')
        }
        let bad = Object.defineProperty([D1], 0, {
            get: () => {
                throw new Error('getter')
            }
        }) //元素之讀取拋錯
        assert.equal(await messageOf(runSave([{ adapter: a, datasets: bad }], settingsOf('sparse'))), MSG_CTX_SAVE)
        assert.equal(await messageOf(save(a, settingsOf('sparse', { refetchDays: bad }))), 'invalid settings.refetchDays: must be the result of readRefetch')
        assert.ok(!fs.existsSync(path.join(fdRoot, 'sparse')))
    })

    it('設定不合之訊息指明該鍵', async function() {
        let day = 'must be a date string YYYY-MM-DD or null'
        let cases = [
            [{ root: 'rel' }, 'invalid settings.root: must be an absolute path'],
            [{ from: '2026-02-30' }, `invalid settings.from: ${day}`],
            [{ to: '2026-02-30' }, `invalid settings.to: ${day}`],
            [{ from: undefined }, `invalid settings.from: ${day}`],
            [{ to: undefined }, `invalid settings.to: ${day}`],
            [{ refetchRecent: -1 }, 'invalid settings.refetchRecent: must be a non-negative integer'],
            [{ refetchRecent: '1' }, 'invalid settings.refetchRecent: must be a non-negative integer'],
            [{ recheckMissing: 'yes' }, 'invalid settings.recheckMissing: must be a boolean'],
            [{ recheckMissing: undefined }, 'invalid settings.recheckMissing: must be a boolean'],
            [{ run: {} }, 'invalid settings.run: must be the result of readRun'],
            [{ run: null }, 'invalid settings.run: must be the result of readRun'],
            [{ timers: {} }, 'invalid settings.timers: must be an object with functions now, mono, sleep, timeout and cancel'],
        ]
        for (let [over, msg] of cases) {
            assert.equal(await messageOf(save(adapterOf(), settingsOf('msg', over))), msg)
        }
        assert.equal((await save(adapterOf(), settingsOf('msg-ok', { timers: null, refetchRecent: 1 }))).nSaved, 2, '選填之timers為null者視為未給')
        for (let over of [{ from: null }, { to: 'x' }, { dataset: 'none' }, { run: {} }]) {
            assert.equal(await messageOf(runDownload(adapterOf(), { endpoint: URL1, from: D1, to: D1, dataset: 'rows', run: rsOf(), ...over })), MSG_CTX_DOWNLOAD)
        }
        for (let over of [{ root: 'rel' }, { root: 5 }, { from: 'x' }, { to: 'x' }, { dataset: 'none' }]) {
            assert.equal(await messageOf(runRead(adapterOf(), { root: path.join(fdRoot, 'none'), from: null, to: null, dataset: 'rows', codes: null, ...over })), MSG_CTX_READ)
        }
    })

    it('執行參數(run)之各鍵逐一檢測: 界線值照收, 界線外與型別不合者拒收', async function() {
        let a = adapterOf()
        let max = 2147483647
        let table = {
            retryTimes: [[0, max], [-1, 0.5, max + 1, '1', undefined]],
            timeRetry: [[0, max], [-1, 0.5, max + 1, '1', undefined]],
            timeRetryMax: [[0, max], [-1, 0.5, max + 1, '1', undefined]],
            timeRequestGap: [[0, max], [-1, 0.5, max + 1, '1', undefined]],
            timeRequest: [[1, 300000], [0, 1.5, 300001, '1', undefined]],
            netFailTimes: [[1], [1.5, '1', undefined]],
            timeGrace: [[0, Number.MAX_SAFE_INTEGER], [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1', undefined]],
            useShowLog: [[true, false], [1, 'true', undefined]],
        }
        let s = settingsOf('run')
        for (let k of Object.keys(table)) {
            let [good, bad] = table[k]
            for (let v of [...good, ...bad]) {
                let run = { ...rsOf(), [k]: v }
                let ok = good.includes(v)
                assert.equal(await messageOf(save(a, { ...s, run })), ok ? null : 'invalid settings.run: must be the result of readRun', `${k} ${String(v)}`)
                assert.equal(await messageOf(runDownload(a, { endpoint: URL1, from: D1, to: D1, dataset: 'rows', run })), ok ? null : MSG_CTX_DOWNLOAD, `${k} ${String(v)}`)
            }
        }
    })

    it('useShowLog: true者存檔印起迄各一行、下載每單位一行, false者不印', async function() {
        let a = adapterOf()
        for (let useShowLog of [true, false]) {
            let run = { ...rsOf(), useShowLog }
            logs.length = 0
            await save(a, settingsOf(`log-${useShowLog}`, { run }))
            if (useShowLog) {
                assert.equal(logs[0], 'get [demo/daily] start')
                assert.match(logs[logs.length - 1], /^get \[demo\/daily\] finish, saved\[2\] /)
            }
            else {
                assert.deepEqual(logs, [])
            }
            logs.length = 0
            await runDownload(a, { endpoint: URL1, from: D1, to: D2, dataset: 'rows', run })
            assert.deepEqual(logs, useShowLog ? [`get demo rows unit[${D1}] rows[2]`, `get demo rows unit[${D2}] rows[2]`] : [])
        }
    })

    it('runDownload之env: 列單位時needed為空陣列, 取得時為全部單位; 不讀已存之檔(stored、readStored皆為null)', async function() {
        let envs = []
        let got = []
        let a = adapterOf({
            obtain: async (u, env) => {
                got.push([[...env.needed], env.stored(u.key), await env.readStored(u.key), env.fdSource])
                return { kind: 'ok', body: Buffer.from(JSON.stringify({ day: u.key, ids: ['a'] })) }
            }
        }, envs)
        assert.equal((await runDownload(a, { endpoint: URL1, from: D1, to: D2, dataset: 'rows', run: rsOf() })).ok, true)
        assert.deepEqual(envs.map((e) => [e.needed, e.forceDays, e.from, e.to]), [[[], [], D1, D2]])
        assert.deepEqual(got, [[[D1, D2], null, null, null], [[D1, D2], null, null, null]])
    })

    it('runDownload交checkStored之表頭與存檔者同形: 來源、報表、單位、狀態、編碼、端點、取得時刻', async function() {
        let heads = []
        let a = adapterOf({
            checkStored: (body, head) => {
                heads.push(head)
                return { ok: true, parsed: JSON.parse(body.toString('utf8')) }
            }
        })
        let t0 = Date.now()
        await runDownload(a, { endpoint: URL1, from: D1, to: D2, dataset: 'rows', run: rsOf() })
        let t1 = Date.now()
        assert.deepEqual(heads.map(({ source, report, unit, state, fmt, endpoint }) => ({ source, report, unit, state, fmt, endpoint })), [D1, D2].map((unit) => ({ source: 'demo', report: 'daily', unit, state: 'data', fmt: 'json', endpoint: URL1 })))
        for (let h of heads) {
            let t = Date.parse(h.fetchedAt)
            assert.ok(t >= t0 && t <= t1, h.fetchedAt)
            assert.equal(new Date(t).toISOString(), h.fetchedAt)
        }
    })

    it('obtain回傳不合契約之失敗(請求之分類而缺attempts)者, 下載與存檔同為obtainError; 原樣傳回之失敗結果照其分類', async function() {
        let i = 0
        let cases = [
            [{ kind: 'httpError' }, 'obtainError'],
            [{ kind: 'httpError', attempts: '1' }, 'obtainError'],
            [{ kind: 'httpError', attempts: 1 }, 'httpError'],
            [{ kind: 'notRequested', attempts: 0 }, 'notRequested'],
            [{ kind: 'invalid', code: 'x' }, 'invalid'],
            [{ kind: 'none', attempts: 1 }, 'obtainError'],
            [{ kind: 'ok', attempts: 1 }, 'invalidBody'],
            [null, 'obtainError'],
        ]
        for (let [o, want] of cases) {
            i++
            let a = adapterOf({ obtain: async () => o })
            let r = await save(a, settingsOf(`kind${i}`))
            assert.deepEqual(r.failed.map((f) => f.kind), [want, want])
            assert.deepEqual(await runDownload(a, { endpoint: URL1, from: D1, to: D2, dataset: 'rows', run: rsOf() }), { ok: false, rows: null, kind: want })
        }
    })

    it('無分桶之報表讀取時不讀根層之子資料夾(無法讀取者亦不影響); 可能有分桶者照讀, 無法讀取即拒', async function() {
        let readdir = fs.promises.readdir
        for (let bucketed of [false, true]) {
            let a = adapterOf(bucketed ? { bucketOf: () => null } : {})
            let s = settingsOf(`dir-${bucketed}`)
            await save(a, s)
            let extra = path.join(s.root, 'demo', 'daily', 'other')
            fs.mkdirSync(extra)
            let asked = 0
            fs.promises.readdir = async (p, o) => {
                if (path.resolve(String(p)) === extra) {
                    asked++
                    throw Object.assign(new Error('denied'), { code: 'EACCES' })
                }
                return readdir.call(fs.promises, p, o)
            }
            try {
                let p = runRead(a, { root: s.root, from: null, to: null, dataset: 'sum', codes: null })
                if (bucketed) {
                    assert.equal(await messageOf(p), 'can not read data folder: report[daily] code[EACCES]')
                    assert.equal(asked, 1)
                }
                else {
                    assert.deepEqual(await p, { rows: [`${D1}=2`, `${D2}=2`], missing: [] })
                    assert.equal(asked, 0)
                }
            }
            finally {
                fs.promises.readdir = readdir
            }
        }
    })

    it('等候同一報表資料夾之他次存檔期間停止者, 輪到時不列單位(不呼叫listUnits)', async function() {
        let go = null
        let hold = new Promise((resolve) => {
            go = resolve
        })
        let entered = 0
        let first = adapterOf({
            obtain: async (u) => {
                entered++
                await hold
                return { kind: 'ok', body: Buffer.from(JSON.stringify({ day: u.key, ids: ['a'] })) }
            }
        })
        let envs = []
        let s = settingsOf('mutex')
        let p1 = save(first, s)
        await waitUntil(() => entered === 1)
        let stopped = false
        let p2 = save(adapterOf({}, envs), s, { stopped: () => stopped })
        stopped = true
        go()
        assert.equal((await p1).nSaved, 2)
        let r = await p2
        assert.equal(r.stopped, true)
        assert.deepEqual(r.failed, [])
        assert.equal(r.nSkipped, 0)
        assert.equal(envs.length, 0)
    })

})

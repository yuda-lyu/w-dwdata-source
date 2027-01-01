import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import fsCreateFolderCore from 'wsemi/src/fsCreateFolderCore.mjs'
import { runSave, runDownload, runRead, readRun, readerOf, readFdWrite, readFdRead, checkName, rejectOpt, rejectProxy, readEndpoint, readEndpoints, readRefetch, createRequester, createSync, defineAdapter, fixedOffsetClock, SAVE_KEYS, RUN_KEYS } from '../src/WDwdataSource.mjs'
import { HOOKS } from '../src/adapter.mjs'
import { unitFiles, readUnit, makeHead, writeUnit } from '../src/unitStore.mjs'
import { takeTimers } from '../src/timers.mjs'
import { resetGates } from './tools/resetGates.mjs'
import { createFakeServer } from './tools/fakeServer.mjs'
import { createFakeTimers, traceAdvance } from './tools/fakeTimers.mjs'
import { makeDailyAdapter, dailyRoute } from './tools/toyAdapters.mjs'
import * as netGuard from './tools/netGuard.mjs'


//規格: sgud/rule/rulebook_contract.md、rulebook_request.md 之 SRC-PATH-1(寫入目標之路徑: Windows保留名與以點、空白結尾之段於連網與建夾之前拒絕; 只供讀取者不檢)、SRC-OPT-2(opt本身與opt.proxy)、SRC-OPT-9(設定之讀取以wsemi之getOptReader, 讀取拋錯為固定訊息; 陣列元素為存取器者拒)、SRC-REQ-9(帶帳密之網址不送出)、SRC-STORE-2(表頭之讀取: 毀損與暫時讀不到分開, 檔首之BOM可讀)、SRC-ADP-2(固定時差之時鐘)


let fdRoot = path.resolve('./test/_tmp/api-inputs')
let WIN = process.platform === 'win32'
let SECRET = 'S3cr3tV4lue'
let MSG_WIN = (nm) => `invalid ${nm}: must not contain a name that is reserved on Windows or ends with a dot or space`
let DEF = { timeRequestGap: 0, timeRequest: 30000, timeGrace: 0, userAgent: null }
let rsOf = (opt = {}) => readRun(readerOf('w-dwdata-source', 'test', opt, RUN_KEYS), DEF)
let rdOf = (opt) => readerOf('w-dwdata-source', 'test', opt, [...SAVE_KEYS, ...RUN_KEYS])
let DAYS = ['2025-12-30', '2025-12-31', '2026-01-02']
let okClassify = (body) => ({ kind: 'ok', result: body.toString('utf8') })
let pick = (a) => Object.fromEntries(HOOKS.filter((k) => a[k] !== null && a[k] !== undefined).map((k) => [k, a[k]]))
let withThrow = (o, k) => Object.defineProperty({ ...o }, k, {
    enumerable: true,
    get: () => {
        throw new Error(SECRET)
    },
})


//msgOf, fn同步拋錯之訊息(未拋為null)
let msgOf = (fn) => {
    try {
        fn()
    }
    catch (err) {
        return err.message
    }
    return null
}


describe('api-inputs', function() {
    let s1 = null
    let st = null
    let logs = []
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
        st = { over: {}, rowsPer: () => 3 }
        st.route = dailyRoute(st)
        s1.reqs.length = 0
        logs = []
        console.log = (...a) => logs.push(a.join(' '))
    })

    afterEach(function() {
        console.log = origLog
        s1.releaseAll()
    })

    let settingsOf = (root, over = {}) => ({ root, endpoints: { toyd: s1.base }, from: null, to: null, refetchDays: [], refetchRecent: 0, recheckMissing: false, run: rsOf(), ...over })

    describe('寫入目標之路徑', function() {

        it('readFdWrite: 任一段為Windows保留名或以點、空白結尾者拒絕(限Windows; 他平台照收); 相對之.與..、帶副檔名者照收; 讀取用之readFdRead不檢', function() {
            for (let v of ['./f/con', './f/NUL', './f/COM1', './f/x.', './f/x ', './nul/b', './a./b']) {
                assert.equal(msgOf(() => readFdWrite(rdOf({ fdData: v }))), WIN ? MSG_WIN('opt.fdData') : null, v)
                assert.equal(readFdRead(rdOf({ fdData: v })), v)
            }
            for (let v of ['./f/ok', '.', '..', './f/../g', './f/con.txt', './ f/b']) {
                assert.equal(readFdWrite(rdOf({ fdData: v })), v)
            }
            assert.equal(readFdWrite(rdOf({})), './data')
            assert.equal(readFdWrite(rdOf({ fdData: null })), './data')
            assert.equal(msgOf(() => readFdWrite(rdOf(withThrow({}, 'fdData')))), 'invalid opt.fdData: must be a non-empty string')
            assert.equal(msgOf(() => readFdWrite(rdOf({ fdData: '\u3000' }))), 'invalid opt.fdData: must be a non-blank string')
        })

        it('readFdWrite: 收拒與wsemi建立資料夾之函數逐一相同(名稱表; 該函數之fs為只記錄之替身而不寫入), 不多拒亦不少拒', function() {
            //規格: SRC-PATH-1(fdData之值為資料夾, 其下必再建資料夾: 最末段亦依上層之規則, 建不出者於入口拒絕)
            let made = new Set()
            let absent = () => {
                throw Object.assign(new Error('absent'), { code: 'ENOENT' })
            }
            let stat = (p) => (made.has(p) ? { isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false } : absent())
            let fsRec = {
                existsSync: (p) => made.has(p),
                mkdirSync: (p) => {
                    made.add(p)
                },
                statSync: stat,
                lstatSync: stat
            }
            let canCreate = (v) => {
                made.clear()
                let r = fsCreateFolderCore(v, { fs: fsRec, path })
                return !(r && r.error) && made.size > 0
            }
            let same = { //各名稱與兩者應有之收拒(WIN者只於Windows拒收)
                ok: ['./a', './con.txt', './nul.tar.gz', './com10', './ a', './.a', './a b', './a\u3000', './a\u007fb', './資料', './\ud83d\ude00', '../a', './a/../b', './con/../a', './a<b/../c', './a/', './a//b', '/a'],
                win: ['./a<b', './a>b', './a:b', './a"b', './a|b', './a?b', './a*b', './a\u0001b', './a\tb', './x/a<b', './a<b/c', './a</', './資料<', './x:y', './con', './CON', './com1', './nul', './a.', './a ', './a..', './...', './a./b', './con:x', './a/../con'],
                all: ['./a\ud800b', './\udc00', './a\ud800b/c', './a\u0000b', ''],
            }
            let n = 0
            for (let [kind, list] of Object.entries(same)) {
                for (let v of list) {
                    let want = kind === 'ok' || (kind === 'win' && !WIN)
                    let msg = msgOf(() => readFdWrite(rdOf({ fdData: v })))
                    assert.equal(msg === null, want, `入口 ${JSON.stringify(v)}`)
                    assert.equal(canCreate(v), want, `建立類函數 ${JSON.stringify(v)}`)
                    assert.ok(want || msg.startsWith('invalid opt.fdData: must '), JSON.stringify(v))
                    n++
                }
            }
            assert.equal(n, 48)
            assert.equal(msgOf(() => readFdWrite(rdOf({ fdData: './a<b' }))), WIN ? 'invalid opt.fdData: must not contain a name with control characters or <>:"|?*' : null)
            assert.equal(msgOf(() => readFdWrite(rdOf({ fdData: './a\ud800b' }))), 'invalid opt.fdData: must not contain a lone surrogate')
        })

        it('checkName: 純空白(含全形空白)者拒絕; 前後帶全形空白而非純空白者照收', function() {
            for (let v of ['\u3000', ' ', '\u00a0\u3000']) {
                assert.equal(msgOf(() => checkName(v)), 'invalid name: must be a non-blank string')
            }
            assert.equal(msgOf(() => checkName('\u3000a')), null)
            assert.ok(msgOf(() => checkName('con')) !== null)
        })

        it('runSave: 資料根目錄含保留名或以點、空白結尾之段者(限Windows), 於列單位、連網與建夾之前拒絕; 讀取不檢', async function() {
            if (!WIN) {
                this.skip()
            }
            let listed = 0
            let d = pick(makeDailyAdapter({ days: DAYS }))
            let list0 = d.listUnits
            d.listUnits = async (env) => {
                listed++
                return list0(env)
            }
            let a = defineAdapter(d)
            for (let v of ['con', 'x.', 'x ', 'nul/b', 'y./b']) {
                let root = `${path.join(fdRoot, 'root')}/${v}`
                await assert.rejects(runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root)), (err) => err.message === MSG_WIN('settings.root'), v)
                let msg = await runRead(a, { root, from: null, to: null, dataset: 'rows', codes: null }).then(() => '', (err) => err.message)
                assert.ok(!msg.includes('reserved on Windows'), v)
            }
            assert.equal(listed, 0)
            assert.equal(s1.reqs.length, 0)
            assert.equal(fs.existsSync(path.join(fdRoot, 'root')), false)
        })

        it('分桶為保留名或以點結尾者(限Windows): 該單位記為invalidUnit而不取得, 他單位照存; 單位鍵本身為保留名者照存(檔名另帶副檔名)', async function() {
            if (!WIN) {
                this.skip()
            }
            let root = path.join(fdRoot, 'bucket')
            let a0 = makeDailyAdapter({ days: DAYS })
            for (let b of ['con', 'x.', 'NUL']) {
                s1.reqs.length = 0
                let a = defineAdapter({ ...pick(a0), bucketOf: (k) => (k === DAYS[1] ? b : k.slice(0, 4)) })
                let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(path.join(root, `r${b.length}${b[0]}`)))
                assert.deepEqual(r.failed.map((x) => [x.unit, x.kind, x.attempts]), [[DAYS[1], 'invalidUnit', 0]], b)
                assert.equal(r.nSaved, 2)
                assert.deepEqual(s1.reqs.map((q) => q.path), [`/d/${DAYS[0]}`, `/d/${DAYS[2]}`])
            }
            let d = pick(a0)
            Object.assign(d, {
                bucketOf: () => null,
                isUnitKey: (k) => k === 'CON',
                listUnits: async () => ({ units: [{ key: 'CON' }], failed: [], pending: 0 }),
                obtain: async () => ({ kind: 'ok', body: Buffer.from('{"day":"CON","rows":[]}') }),
            })
            let r = await runSave([{ adapter: defineAdapter(d), datasets: ['rows'] }], settingsOf(path.join(root, 'key')))
            assert.deepEqual([r.nSaved, r.failed], [1, []])
        })

    })

    describe('設定之讀取', function() {

        it('rejectOpt、rejectProxy: opt非一般物件者皆拋同一固定訊息; proxy給了(含假值與讀取拋錯)即拒, undefined與null視為未給', function() {
            let P = 'invalid opt.proxy: must be absent (proxies are not supported; use NODE_USE_ENV_PROXY=1 with HTTPS_PROXY)'
            for (let v of [5, 'x', [], () => {}, new Map()]) {
                assert.equal(msgOf(() => rejectOpt(rdOf(v))), 'invalid opt: must be a readable object')
                assert.equal(msgOf(() => rejectProxy(rdOf(v))), 'invalid opt: must be a readable object')
            }
            for (let v of [undefined, null, {}, { proxy: undefined }, { proxy: null }]) {
                assert.equal(msgOf(() => rejectOpt(rdOf(v))), null)
                assert.equal(msgOf(() => rejectProxy(rdOf(v))), null)
            }
            for (let v of [{ proxy: '' }, { proxy: false }, { proxy: 0 }, { proxy: SECRET }, withThrow({}, 'proxy')]) {
                assert.equal(msgOf(() => rejectProxy(rdOf(v))), P)
            }
            assert.equal(rejectOpt(rdOf({})), undefined)
        })

        it('readEndpoint、readEndpoints之settings.exact讀取拋錯者為固定訊息(不外露原錯誤)', function() {
            let u = 'http://demo.example/a'
            assert.equal(msgOf(() => readEndpoint(rdOf({}), u, withThrow({}, 'exact'))), 'invalid settings.exact: must be a boolean')
            assert.equal(msgOf(() => readEndpoints(rdOf({}), { demo: u }, withThrow({}, 'exact'))), 'invalid settings.exact: must be a boolean')
            assert.equal(readEndpoint(rdOf({}), u, { exact: null }), `${u}/`)
            assert.equal(readEndpoint(rdOf({}), u, { exact: true }), u)
        })

        it('陣列元素為存取器者不讀而拒: opt.refetchDays、groups之datasets、settings.refetchDays', async function() {
            let n = 0
            let acc = (v) => Object.defineProperty([], 0, {
                enumerable: true,
                get: () => {
                    n++
                    return v
                },
            })
            assert.equal(msgOf(() => readRefetch(rdOf({ refetchDays: acc('2026-01-02') }))), 'invalid opt.refetchDays[0]: must be a readable value')
            let a = makeDailyAdapter({ days: DAYS })
            let root = path.join(fdRoot, 'accessor')
            await assert.rejects(runSave([{ adapter: a, datasets: acc('rows') }], settingsOf(root)), /^Error: invalid groups\[0\]: must be \{ adapter, datasets \}/)
            await assert.rejects(runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root, { refetchDays: acc('2026-01-02') })), /^Error: invalid settings\.refetchDays: must be the result of readRefetch$/)
            assert.equal(n, 0)
            assert.equal(s1.reqs.length, 0)
        })

        it('createRequester: 各鍵讀取拋錯者拋該鍵之固定訊息(不外露原錯誤); 各鍵只讀一次; maxBodyBytes為null者不限', async function() {
            let I31 = 'a non-negative integer of at most 2147483647'
            let want = {
                timers: 'a readable value',
                source: 'a readable value',
                userAgent: 'null or a string of 1 to 256 visible ASCII characters',
                timeRequest: 'a positive integer of at most 300000',
                maxBodyBytes: 'null or a positive integer',
                redirect: 'one of \'none\', \'sameOrigin\'',
                gateKeyOf: 'a function',
                classifyStatus: 'a function',
                retry: 'an object',
                timeRequestGap: I31,
                inflight: 'an integer from 1 to 1000',
                timeHaltCooldown: I31,
                onTrace: 'a function',
                log: 'a function',
            }
            for (let k of Object.keys(want)) {
                assert.equal(msgOf(() => createRequester(withThrow({ source: 'demo' }, k))), `invalid settings.${k}: must be ${want[k]}`)
                if (k !== 'timers' && k !== 'source') {
                    assert.equal(msgOf(() => createRequester({ source: 'demo', [k]: Symbol('x') })), `invalid settings.${k}: must be ${want[k]}`)
                }
            }
            for (let k of ['retryTimes', 'timeRetry', 'timeRetryMax']) {
                for (let r of [withThrow({}, k), { [k]: -1 }, { [k]: '5' }, { [k]: 2147483648 }]) {
                    assert.equal(msgOf(() => createRequester({ source: 'demo', retry: r })), `invalid settings.retry.${k}: must be ${I31}`)
                }
            }
            let cnt = {}
            let base = { source: 'demo', timers: createFakeTimers(), userAgent: 'demo/1.0', timeRequest: 5, maxBodyBytes: null, redirect: 'none', gateKeyOf: () => 'k', classifyStatus: () => null, retry: {}, timeRequestGap: 0, inflight: 1, timeHaltCooldown: 0, onTrace: () => {}, log: () => {} }
            let o = {}
            for (let k of Object.keys(base)) {
                Object.defineProperty(o, k, {
                    enumerable: true,
                    get: () => {
                        cnt[k] = (cnt[k] || 0) + 1
                        return base[k]
                    },
                })
            }
            let rq = createRequester(o)
            assert.deepEqual(cnt, Object.fromEntries(Object.keys(base).map((k) => [k, 1])))
            assert.equal((await rq.fetch({ url: `${s1.base}d/${DAYS[0]}` }, okClassify)).key, 'k')
            //maxBodyBytes: 未給為64 MiB(標頭所載逾者即拒), null為不限; 以content-length判定, 不實際送出該量
            st.route = () => ({ body: 'x', headers: { 'Content-Length': String(64 * 1024 * 1024 + 1) } })
            let r1 = await createRequester({ source: 'demo' }).fetch({ url: `${s1.base}big` }, okClassify)
            assert.deepEqual([r1.kind, r1.code], ['tooLarge', 'maxBodyBytes'])
            st.route = () => ({ body: 'xy' })
            let r2 = await createRequester({ source: 'demo', maxBodyBytes: 1 }).fetch({ url: `${s1.base}big` }, okClassify)
            assert.equal(r2.kind, 'tooLarge')
            let r3 = await createRequester({ source: 'demo', maxBodyBytes: null }).fetch({ url: `${s1.base}big` }, okClassify)
            assert.equal(r3.kind, 'ok')
        })

        it('createRequester: 各數值鍵之上下界(含)照收, 界外一步即拒; maxBodyBytes未給者恰為64 MiB', async function() {
            let I31 = 'a non-negative integer of at most 2147483647'
            let rows = [
                ['timeRequest', 1, 300000, 'a positive integer of at most 300000'],
                ['maxBodyBytes', 1, Number.MAX_SAFE_INTEGER, 'null or a positive integer'],
                ['timeRequestGap', 0, 2147483647, I31],
                ['inflight', 1, 1000, 'an integer from 1 to 1000'],
                ['timeHaltCooldown', 0, 2147483647, I31],
                ['retry.retryTimes', 0, 2147483647, I31],
                ['retry.timeRetry', 0, 2147483647, I31],
                ['retry.timeRetryMax', 0, 2147483647, I31],
            ]
            for (let [k, lo, hi, kind] of rows) {
                let k2 = k.split('.').pop()
                let make = (v) => msgOf(() => createRequester({ source: 'demo', ...(k === k2 ? { [k]: v } : { retry: { [k2]: v } }) }))
                assert.deepEqual([make(lo), make(hi)], [null, null], k)
                for (let v of [lo - 1, hi + 1, lo + 0.5]) {
                    assert.equal(make(v), `invalid settings.${k}: must be ${kind}`, `${k} ${v}`)
                }
            }
            //標頭所載恰為64 MiB者不因大小而拒(只送1位元組即斷線, 故為network), 多1位元組者拒
            let kindOf = async (n) => {
                st.route = () => ({ body: 'x', headers: { 'Content-Length': String(n), 'Connection': 'close' } })
                return (await createRequester({ source: 'demo', retry: { retryTimes: 0 } }).fetch({ url: `${s1.base}big` }, okClassify)).kind
            }
            assert.deepEqual([await kindOf(64 * 1024 * 1024), await kindOf(64 * 1024 * 1024 + 1)], ['network', 'tooLarge'])
        })

        it('設定物件內之debug、funLog不讀(二鍵只屬opt): readEndpoint之settings、createRequester之settings與retry、createSync之s', function() {
            let n = []
            let probe = (o, name) => {
                for (let k of ['debug', 'funLog']) {
                    Object.defineProperty(o, k, {
                        enumerable: true,
                        get: () => {
                            n.push(`${name}.${k}`)
                            return k === 'debug' ? true : () => {}
                        },
                    })
                }
                return o
            }
            assert.equal(readEndpoint(rdOf({}), 'http://demo.example/a', probe({ exact: true }, 'exact')), 'http://demo.example/a')
            assert.equal(typeof createRequester(probe({ source: 'demo', retry: probe({}, 'retry') }, 'settings')).fetch, 'function')
            assert.equal(typeof createSync(async () => {}, probe({ timeSyncInterval: 1000, label: 'demo' }, 's')).run, 'function')
            assert.deepEqual(n, [])
            assert.equal(readRun(readerOf('w-dwdata-source', 'test', probe({}, 'opt'), RUN_KEYS), DEF).debug, true)
            assert.deepEqual([...new Set(n)].sort(), ['opt.debug', 'opt.funLog'], '對照: opt本身之二鍵照讀')
        })

        it('timers之各函數以原物件為接收者呼叫(函數內可用this)', async function() {
            let t = {
                id: 7,
                last: null,
                now() {
                    return this.id
                },
                mono() {
                    return this.id
                },
                async sleep() {
                    return this.id
                },
                timeout() {
                    return this.id
                },
                cancel(h) {
                    this.last = [this.id, h]
                },
            }
            let s = takeTimers(t, 'timers')
            assert.deepEqual([s.now(), s.mono(), await s.sleep(1), s.timeout(() => {}, 1)], [7, 7, 7, 7])
            s.cancel(5)
            assert.deepEqual(t.last, [7, 5])
        })

        it('runSave、runDownload、runRead: 設定之各鍵讀取拋錯者以該鍵之固定訊息拒絕(不外露原錯誤), 先於連網與建夾; 每鍵只讀一次', async function() {
            //規格: SRC-OPT-9(讀取拋錯者拋該鍵之固定訊息)、SRC-UNIT-12(訊息指明不合之鍵; ctx之單一訊息列出全部欄位)
            let a = makeDailyAdapter({ days: DAYS })
            let gs = [{ adapter: a, datasets: ['rows'] }]
            let root = path.join(fdRoot, 'unreadable')
            let errOf = (p) => p.then(() => null, (err) => err)
            let check = async (p, msg, tag) => {
                let err = await errOf(p)
                assert.equal(err && err.message, msg, tag)
                assert.equal(Object.prototype.hasOwnProperty.call(err, 'cause'), false, tag)
            }
            let TIMERS = 'must be an object with functions now, mono, sleep, timeout and cancel'
            let wantS = {
                root: 'must be an absolute path',
                endpoints: 'must be an object of URLs keyed by source',
                endpointExact: 'must be a boolean',
                from: 'must be a date string YYYY-MM-DD or null',
                to: 'must be a date string YYYY-MM-DD or null',
                refetchDays: 'must be the result of readRefetch',
                refetchRecent: 'must be a non-negative integer',
                recheckMissing: 'must be a boolean',
                run: 'must be the result of readRun',
                timers: TIMERS,
            }
            for (let k of Object.keys(wantS)) {
                await check(runSave(gs, withThrow(settingsOf(root), k)), `invalid settings.${k}: ${wantS[k]}`, k)
            }
            await check(runSave(gs, settingsOf(root, { endpoints: withThrow({}, 'toyd') })), `invalid settings.endpoints: ${wantS.endpoints}`, 'endpoints.toyd')
            for (let k of RUN_KEYS) { //含不逐鍵檢測者(如userAgent、onTrace): 讀取拋錯皆不得當成其值
                await check(runSave(gs, settingsOf(root, { run: withThrow(rsOf(), k) })), `invalid settings.run: ${wantS.run}`, `run.${k}`)
            }
            for (let k of ['adapter', 'datasets']) {
                await check(runSave([withThrow(gs[0], k)], settingsOf(root)), 'invalid groups[0]: must be { adapter, datasets } with an adapter from defineAdapter and a non-empty subset of its datasets', `groups.${k}`)
            }
            let ctxD = { endpoint: s1.base, from: DAYS[0], to: DAYS[0], dataset: 'rows', run: rsOf() }
            let MSG_D = 'invalid ctx: must be { endpoint, from, to, dataset, run }'
            for (let [k, msg] of [['endpoint', MSG_D], ['from', MSG_D], ['to', MSG_D], ['dataset', MSG_D], ['run', MSG_D], ['endpointExact', 'invalid ctx.endpointExact: must be a boolean'], ['timers', `invalid ctx.timers: ${TIMERS}`]]) {
                await check(runDownload(a, withThrow(ctxD, k)), msg, `ctx.${k}`)
            }
            for (let k of ['root', 'from', 'to', 'dataset', 'codes']) {
                await check(runRead(a, withThrow({ root, from: null, to: null, dataset: 'rows', codes: null }, k)), 'invalid ctx: must be { root, from, to, dataset, codes }', `read ctx.${k}`)
            }

            //整個設定不可讀(已撤銷之Proxy、非一般物件)者為整體之訊息
            let rv = Proxy.revocable({}, {})
            rv.revoke()
            for (let v of [rv.proxy, null, [], 5, new Map()]) {
                await check(runSave(gs, v), 'invalid settings: must be a readable object')
                await check(runDownload(a, v), MSG_D)
            }
            assert.equal(s1.reqs.length, 0)
            assert.equal(fs.existsSync(root), false)

            //可讀者每鍵只讀一次, 結果同一般物件
            let cnt = {}
            let o = {}
            for (let [k, v] of Object.entries({ ...settingsOf(root), endpointExact: false, timers: null })) {
                Object.defineProperty(o, k, {
                    enumerable: true,
                    get: () => {
                        cnt[k] = (cnt[k] || 0) + 1
                        return v
                    },
                })
            }
            let r = await runSave(gs, o)
            assert.deepEqual([r.status, r.nSaved], ['saved', DAYS.length])
            assert.deepEqual(cnt, Object.fromEntries(Object.keys(o).map((k) => [k, 1])))
        })

        it('createSync: 各鍵讀取拋錯者拋該鍵之固定訊息; onTrace為null者視為未給', function() {
            let s = { timeSyncInterval: 1000, label: 'demo' }
            let f = async () => {}
            assert.equal(msgOf(() => createSync(f, withThrow(s, 'timeSyncInterval'))), 'invalid s.timeSyncInterval: must be a readable value')
            assert.equal(msgOf(() => createSync(f, withThrow(s, 'label'))), 'invalid s.label: must be a readable value')
            assert.equal(msgOf(() => createSync(f, withThrow(s, 'timers'))), 'invalid s.timers: must be a readable value')
            assert.equal(msgOf(() => createSync(f, withThrow(s, 'onTrace'))), 'invalid s.onTrace: must be a function')
            assert.equal(msgOf(() => createSync(f, { ...s, onTrace: 5 })), 'invalid s.onTrace: must be a function')
            assert.equal(msgOf(() => createSync(f, { ...s, onTrace: null })), null)
            for (let v of [undefined, null, [], 5]) {
                assert.equal(msgOf(() => createSync(f, v)), 'invalid s: must be a readable object')
            }
        })

    })

    describe('表頭之讀取', function() {
        let want = { source: 'demo', report: 'daily', unit: '2026-01-02', fmt: 'json', endpoint: 'http://127.0.0.1:1/' }
        let body = Buffer.from('{"day":"2026-01-02","rows":[]}')
        let head = makeHead(body, { ...want, state: 'data', fetchedAt: '2026-01-02T00:00:00.000Z' })

        it('檔首帶一個BOM者可讀(ok); 空檔、截斷、null、兩個BOM為壞檔(headJson)而附本體', async function() {
            let files = unitFiles(path.join(fdRoot, 'bom'), ['daily'], null, 'u')
            assert.deepEqual(writeUnit(files, body, head), { ok: true })
            let txt = fs.readFileSync(files.fpHead, 'utf8')
            for (let [v, state, why] of [[txt, 'ok', ''], [`\uFEFF${txt}`, 'ok', ''], ['', 'bad', 'headJson'], ['null', 'bad', 'headJson'], [txt.slice(0, -5), 'bad', 'headJson'], [`\uFEFF\uFEFF${txt}`, 'bad', 'headJson'], ['[]', 'bad', 'head']]) {
                fs.writeFileSync(files.fpHead, v)
                let r = await readUnit(files, want)
                assert.deepEqual([r.state, r.why], [state, why], JSON.stringify(v.slice(0, 8)))
                assert.ok(r.body.equals(body))
            }
        })

        it('表頭被占用、無權限等讀不到者為error(帶錯誤碼), 不當成不存在或毀損; 不存在而有本體者為headMissing', async function() {
            let files = unitFiles(path.join(fdRoot, 'busy'), ['daily'], null, 'u')
            writeUnit(files, body, head)
            let orig = fs.promises.readFile
            try {
                for (let [code, state, why] of [['EBUSY', 'error', 'headRead'], ['EPERM', 'error', 'headRead'], ['EACCES', 'error', 'headRead'], ['EMFILE', 'error', 'headRead'], ['ENOENT', 'bad', 'headMissing'], ['ENOTDIR', 'bad', 'headMissing']]) {
                    fs.promises.readFile = async (fp, ...a) => {
                        if (fp === files.fpHead) {
                            throw Object.assign(new Error('x'), { code })
                        }
                        return orig.call(fs.promises, fp, ...a)
                    }
                    let r = await readUnit(files, want)
                    assert.deepEqual([r.state, r.why, r.code], [state, why, state === 'error' ? code : undefined], code)
                }
            }
            finally {
                fs.promises.readFile = orig
            }
        })

        it('存檔時: 表頭帶BOM之單位略過(不重取); 表頭被占用之單位記為readError而不重取、不覆寫', async function() {
            let root = path.join(fdRoot, 'save')
            let a = makeDailyAdapter({ days: DAYS })
            await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root))
            let files = unitFiles(path.join(root, 'toyd'), ['daily'], '2025', DAYS[0])
            fs.writeFileSync(files.fpHead, `\uFEFF${fs.readFileSync(files.fpHead, 'utf8')}`)
            s1.reqs.length = 0
            let r = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root))
            assert.deepEqual([r.nSkipped, s1.reqs.length], [3, 0])
            let before = fs.readFileSync(files.fpBody)
            let orig = fs.promises.readFile
            fs.promises.readFile = async (fp, ...v) => {
                if (fp === files.fpHead) {
                    throw Object.assign(new Error('x'), { code: 'EBUSY' })
                }
                return orig.call(fs.promises, fp, ...v)
            }
            try {
                let r2 = await runSave([{ adapter: a, datasets: ['rows'] }], settingsOf(root))
                assert.deepEqual(r2.failed.map((x) => [x.unit, x.kind]), [[DAYS[0], 'readError']])
            }
            finally {
                fs.promises.readFile = orig
            }
            assert.equal(s1.reqs.length, 0)
            assert.ok(fs.readFileSync(files.fpBody).equals(before))
            assert.equal(zlib.gunzipSync(before).toString('utf8').includes(DAYS[0]), true)
        })

    })

    describe('帶帳密之網址', function() {

        let mk = (over = {}) => {
            let clock = createFakeTimers()
            let ev = []
            return { ev, rq: createRequester({ source: 'demo', timers: clock, onTrace: traceAdvance(clock, ev), retry: { retryTimes: 3, timeRetry: 1000, timeRetryMax: 60000 }, ...over }) }
        }

        it('請求之網址帶帳號或密碼者不送出、不重試: invalidRequest、code為request, 結果與事件不含該網址; 只有@而無帳密者照送', async function() {
            for (let cred of ['user:pass@', 'user@', ':pass@']) {
                let { rq, ev } = mk()
                let r = await rq.fetch({ url: s1.base.replace('http://', `http://${cred}`) }, okClassify)
                assert.deepEqual(r, { kind: 'invalidRequest', httpStatus: null, code: 'request', attempts: 0, halted: false, haltScope: null, key: null, result: null, body: null })
                assert.deepEqual(ev, [])
            }
            assert.equal(s1.reqs.length, 0)
            let r = await mk().rq.fetch({ url: `${s1.base.replace('http://', 'http://@')}d/${DAYS[0]}` }, okClassify)
            assert.equal(r.kind, 'ok')
        })

        it('來源之env.fetch給帶帳密之網址者: 存檔與下載皆為invalidRequest, 紀錄指明單位而不含網址與帳密', async function() {
            let d = pick(makeDailyAdapter({ days: [DAYS[0]] }))
            d.obtain = async (u, env) => env.fetch({ url: `http://user:${SECRET}@127.0.0.1:1/` }, okClassify)
            let r = await runSave([{ adapter: defineAdapter(d), datasets: ['rows'] }], settingsOf(path.join(fdRoot, 'cred')))
            assert.deepEqual(r.failed.map((x) => [x.kind, x.attempts]), [['invalidRequest', 0]])
            let dl = await runDownload(defineAdapter(d), { endpoint: s1.base, from: DAYS[0], to: DAYS[0], dataset: 'rows', run: rsOf() })
            assert.deepEqual([dl.ok, dl.kind], [false, 'invalidRequest'])
            let want = `can not get toyd report[daily] unit[${DAYS[0]}] kind[invalidRequest] status[null] code[request] attempts[0] request[1]`
            assert.deepEqual(logs, [want, want])
        })

        it('同源轉址之目標帶帳密者不跟隨: 原樣回傳該3xx(invalidResponse、code為redirect)', async function() {
            st.route = (rq) => (rq.path === '/r' ? { status: 302, headers: { Location: s1.base.replace('http://', 'http://user:pass@') } } : { body: 'x' })
            let { rq } = mk({ redirect: 'sameOrigin', retry: { retryTimes: 0 } })
            let r = await rq.fetch({ url: `${s1.base}r` }, okClassify)
            assert.deepEqual([r.kind, r.code, r.httpStatus, r.attempts], ['invalidResponse', 'redirect', 302, 1])
            assert.deepEqual(s1.reqs.map((q) => q.path), ['/r'])
        })

    })

    it('固定時差之時鐘: 時刻不是有限數或日期之年份超出0000~9999者以固定訊息拋錯, 界線內照算', function() {
        let c = fixedOffsetClock(480)
        for (let v of [NaN, undefined, Infinity, 'x', 253402300800000, 253402300800000 - 480 * 60000, -62167219200001 - 480 * 60000]) {
            assert.equal(msgOf(() => c.dayOf(v)), 'invalid ms: must be a number of milliseconds within the years 0000 to 9999', String(v))
        }
        assert.equal(c.dayOf(253402300800000 - 480 * 60000 - 1), '9999-12-31')
        assert.equal(c.dayOf(-62167219200000 - 480 * 60000), '0000-01-01')
        assert.equal(c.dayOf(1.5), '1970-01-01')
    })

    it('固定時差之時鐘: 不是數值者(null、布林、BigInt、Date物件、數字字串、陣列、Symbol)不換算, 一律以同一固定訊息拋錯; 數值照算', function() {
        //規格: SRC-ADP-2(時刻不是有限數者拋固定訊息)
        for (let off of [0, 480, -300]) {
            let c = fixedOffsetClock(off)
            for (let v of [null, true, false, 1n, new Date(0), '0', '', [], [5], {}, Symbol('x'), () => 5]) {
                assert.equal(msgOf(() => c.dayOf(v)), 'invalid ms: must be a number of milliseconds within the years 0000 to 9999', `${off} ${String(v)}`)
            }
            assert.equal(c.dayOf(-off * 60000), '1970-01-01')
            assert.equal(c.dayOf(-off * 60000 - 1), '1969-12-31')
        }
    })

})

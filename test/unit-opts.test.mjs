import assert from 'assert'
import {
    RUN_KEYS, SAVE_KEYS, readerOf, rejectOpt, rejectProxy, readRun, toEndpoint, readEndpoint, readEndpoints,
    readFdWrite, readFdRead, readDay, readDayRange, readRefetch, checkName, checkTimes, showCode, showId
} from '../src/WDwdataSource.mjs'


//規格: sgud/rule/rulebook_contract.md 之 SRC-OPT-1~SRC-OPT-8(dspec〈輸入參數之檢測機制〉: K2一般參數無效即拒、K3執行參數無效改用預設、K4整數收數字字串、V4有嚴格鍵者拒非一般物件之opt、V11快照、V19訊息格式、V20不帶值、§11第655行opt.proxy給了即拒〔是否連網〕、第656行資料口徑、第660行寫入目標)


let KEYS = [...SAVE_KEYS, ...RUN_KEYS, 'timeSyncInterval']
let rdOf = (opt) => readerOf('w-dwdata-source', 'test', opt, KEYS)
let DEF = { timeRequestGap: 2500, timeRequest: 20000, timeGrace: 3600000, userAgent: null }
let SECRET = 'S3cr3tV4lue'


//throwsNoValue, 拋錯且訊息合於V19、不含輸入值
let throwsNoValue = (fn, msg) => {
    let got = null
    try {
        fn()
    }
    catch (err) {
        got = err.message
    }
    assert.ok(got !== null, 'must throw')
    assert.strictEqual(got, msg)
    assert.ok(!got.includes(SECRET), 'message must not contain the input value (V20)')
}


describe('unit-opts', function() {

    it('readRun: 未給用來源之預設(X9), 底層之預設; timeSyncInterval只在預設有給時才讀', function() {
        let r = readRun(rdOf(undefined), DEF)
        assert.strictEqual(r.timeRequestGap, 2500)
        assert.strictEqual(r.timeRequest, 20000)
        assert.strictEqual(r.timeGrace, 3600000)
        assert.strictEqual(r.userAgent, null)
        assert.strictEqual(r.retryTimes, 3)
        assert.strictEqual(r.timeRetry, 1000)
        assert.strictEqual(r.timeRetryMax, 60000)
        assert.strictEqual(r.netFailTimes, 3)
        assert.strictEqual(r.useShowLog, false)
        assert.strictEqual(r.timeSyncInterval, null)
        let r2 = readRun(rdOf({ timeSyncInterval: 5000 }), { ...DEF, timeSyncInterval: 60000 })
        assert.strictEqual(r2.timeSyncInterval, 5000)
        assert.ok(Object.isFrozen(r))
    })

    it('readRun: 給了而無效改用預設(K3), 整數收數字字串(K4), opt.debug時經funLog警告且不帶值', function() {
        let warns = []
        let r = readRun(rdOf({ timeRequestGap: SECRET, retryTimes: '5', timeRequest: 0, userAgent: '\u0001bad', useShowLog: 'yes', onTrace: 'x', debug: true, funLog: (m) => warns.push(m) }), DEF)
        assert.strictEqual(r.timeRequestGap, 2500)
        assert.strictEqual(r.retryTimes, 5)
        assert.strictEqual(r.timeRequest, 20000)
        assert.strictEqual(r.userAgent, null)
        assert.strictEqual(r.useShowLog, false)
        assert.strictEqual(r.onTrace, null)
        assert.ok(warns.length >= 4)
        assert.ok(warns.every((m) => !m.includes(SECRET)))
    })

    it('readRun: 超出請求端範圍(2147483647)之整數改用預設(不致於請求端才拋錯)', function() {
        let r = readRun(rdOf({ retryTimes: 3000000000, timeRetry: 3000000000, timeRetryMax: 3000000000, timeRequestGap: 3000000000 }), DEF)
        assert.deepStrictEqual([r.retryTimes, r.timeRetry, r.timeRetryMax, r.timeRequestGap], [3, 1000, 60000, 2500])
        let r2 = readRun(rdOf({ retryTimes: 2147483647 }), DEF)
        assert.strictEqual(r2.retryTimes, 2147483647)
    })

    it('R5: timeGrace以非負安全整數讀取(不受計時器上限約24.8日所限): 來源預設60日、使用者給20年皆收; 負數、小數、超出安全整數改用預設', function() {
        let D60 = 60 * 86400000
        let Y20 = 20 * 365 * 86400000
        assert.ok(Y20 > 2147483647 && D60 > 2147483647)
        assert.strictEqual(readRun(rdOf(undefined), { ...DEF, timeGrace: D60 }).timeGrace, D60)
        assert.strictEqual(readRun(rdOf({ timeGrace: Y20 }), DEF).timeGrace, Y20)
        assert.strictEqual(readRun(rdOf({ timeGrace: String(Y20) }), DEF).timeGrace, Y20) //K4
        assert.strictEqual(readRun(rdOf({ timeGrace: Number.MAX_SAFE_INTEGER }), DEF).timeGrace, Number.MAX_SAFE_INTEGER, '最大之安全整數亦收(無另設上限)')
        assert.strictEqual(readRun(rdOf({ timeGrace: 0 }), DEF).timeGrace, 0, '下界0')
        for (let v of [-1, 1.5, 2 ** 53, 'x']) {
            assert.strictEqual(readRun(rdOf({ timeGrace: v }), DEF).timeGrace, DEF.timeGrace)
        }
    })

    it('readRun: 來源之預設不合即同步拋(工廠類之設定)', function() {
        throwsNoValue(() => readRun(rdOf(undefined), { ...DEF, timeRequest: 0 }), 'invalid defaults.timeRequest: must be a positive integer of at most 300000')
        throwsNoValue(() => readRun(rdOf(undefined), { ...DEF, userAgent: undefined }), 'invalid defaults.userAgent: must be null or a string of 1 to 256 visible ASCII characters')
        throwsNoValue(() => readRun(rdOf(undefined), null), 'invalid defaults: must be a readable object')
    })

    it('rejectOpt: 非一般物件之opt即拒(V4); undefined與null視為未給', function() {
        throwsNoValue(() => rejectOpt(rdOf([1])), 'invalid opt: must be a readable object')
        throwsNoValue(() => rejectOpt(rdOf('x')), 'invalid opt: must be a readable object')
        rejectOpt(rdOf(undefined))
        rejectOpt(rdOf(null))
        rejectOpt(rdOf({}))
    })

    it('rejectProxy: 給了即拒(含假值與讀取拋錯; §11第655行); undefined、null視為未給', function() {
        let msg = 'invalid opt.proxy: must be absent (proxies are not supported; use NODE_USE_ENV_PROXY=1 with HTTPS_PROXY)'
        for (let v of [SECRET, '', 0, false, {}, [], 'http://127.0.0.1:1']) {
            throwsNoValue(() => rejectProxy(rdOf({ proxy: v })), msg)
        }
        let o = {}
        let get = () => {
            throw new Error(SECRET)
        }
        Object.defineProperty(o, 'proxy', { enumerable: true, get })
        throwsNoValue(() => rejectProxy(rdOf(o)), msg)
        rejectProxy(rdOf({ proxy: undefined }))
        rejectProxy(rdOf({ proxy: null }))
        rejectProxy(rdOf({}))
    })

    it('toEndpoint: 檢查之值即使用之值(補結尾/、去預設埠); 不收帳密、查詢、片段、空白、非http', function() {
        assert.strictEqual(toEndpoint('https://a.example/api'), 'https://a.example/api/')
        assert.strictEqual(toEndpoint('HTTP://A.example:80/x/'), 'http://a.example/x/')
        for (let v of ['https://u:p@a.example/', 'https://a.example/?q=1', 'https://a.example/#f', 'https://a.example/ x', 'ftp://a.example/', 'a.example', '', null, 5, 'https://a.example\\x']) {
            assert.strictEqual(toEndpoint(v), null)
        }
    })

    it('readEndpoint(單一來源, 嚴格鍵): 未給用預設; 給了而無效即拒且不帶值', function() {
        assert.strictEqual(readEndpoint(rdOf(undefined), 'https://d.example/api'), 'https://d.example/api/')
        assert.strictEqual(readEndpoint(rdOf({ endpoint: 'http://127.0.0.1:9/m' }), 'https://d.example/'), 'http://127.0.0.1:9/m/')
        throwsNoValue(() => readEndpoint(rdOf({ endpoint: `https://h.example/?k=${SECRET}` }), 'https://d.example/'), 'invalid opt.endpoint: must be an http or https URL without credentials, query, fragment or spaces')
        throwsNoValue(() => readEndpoint(rdOf({ endpoint: 5 }), 'https://d.example/'), 'invalid opt.endpoint: must be an http or https URL without credentials, query, fragment or spaces')
        throwsNoValue(() => readEndpoint(rdOf([1]), 'https://d.example/'), 'invalid opt: must be a readable object')
    })

    it('readEndpoints(多來源): 未知之來源代號、存取器即拒; 部分給定者其餘用預設', function() {
        let defs = { a: 'https://a.example/', b: 'https://b.example/x' }
        assert.deepStrictEqual(readEndpoints(rdOf({ endpoint: { b: 'http://127.0.0.1:7/' } }), defs), { a: 'https://a.example/', b: 'http://127.0.0.1:7/' })
        let msg = 'invalid opt.endpoint: must be an object whose keys are among \'a\', \'b\' and whose values are http or https URLs without credentials, query, fragment or spaces'
        throwsNoValue(() => readEndpoints(rdOf({ endpoint: { [SECRET]: 'https://c.example/' } }), defs), msg)
        let o = {}
        Object.defineProperty(o, 'a', { enumerable: true, get: () => 'https://a.example/' })
        throwsNoValue(() => readEndpoints(rdOf({ endpoint: o }), defs), msg)
        throwsNoValue(() => readEndpoints(rdOf({ endpoint: 'https://a.example/' }), defs), msg)
    })

    it('readFdWrite(寫入目標, 嚴格鍵; §11第660行): 給了而無效即拒; readFdRead(只讀)無效改用預設', function() {
        assert.strictEqual(readFdWrite(rdOf(undefined)), './data')
        assert.strictEqual(readFdWrite(rdOf({ fdData: './x' })), './x')
        throwsNoValue(() => readFdWrite(rdOf({ fdData: 5 })), 'invalid opt.fdData: must be a non-empty string')
        assert.throws(() => readFdWrite(rdOf({ fdData: '' })), /^Error: invalid opt\.fdData: must be a non-empty string$/)
        assert.throws(() => readFdWrite(rdOf({ fdData: `a\u0000${SECRET}` })), (err) => err.message.startsWith('invalid opt.fdData: must') && !err.message.includes(SECRET))
        assert.strictEqual(readFdRead(rdOf({ fdData: 5 })), './data')
        assert.strictEqual(readFdRead(rdOf({ fdData: './y' })), './y')
    })

    it('readDay、readDayRange(嚴格鍵; 起迄之先後亦檢)', function() {
        assert.strictEqual(readDay(rdOf(undefined), 'dayStart'), null)
        throwsNoValue(() => readDay(rdOf({ dayStart: '2026-02-30' }), 'dayStart'), 'invalid opt.dayStart: must be a date string YYYY-MM-DD')
        assert.deepStrictEqual(readDayRange(rdOf({ dayStart: '2026-01-02', dayEnd: '2026-01-02' })), { dayStart: '2026-01-02', dayEnd: '2026-01-02' })
        throwsNoValue(() => readDayRange(rdOf({ dayStart: '2026-01-03', dayEnd: '2026-01-02' })), 'invalid opt.dayEnd: must be a date string YYYY-MM-DD not earlier than opt.dayStart')
    })

    it('readRefetch(嚴格鍵): 元素之訊息帶索引(V19), 去重複; refetchRecent收數字字串; recheckMissing只收布林', function() {
        let r = readRefetch(rdOf({ refetchDays: ['2026-01-02', '2026-01-02', '2026-01-05'], refetchRecent: '2', recheckMissing: true }))
        assert.deepStrictEqual(r, { refetchDays: ['2026-01-02', '2026-01-05'], refetchRecent: 2, recheckMissing: true })
        assert.deepStrictEqual(readRefetch(rdOf(undefined)), { refetchDays: [], refetchRecent: 0, recheckMissing: false })
        throwsNoValue(() => readRefetch(rdOf({ refetchDays: ['2026-01-02', SECRET] })), 'invalid opt.refetchDays[1]: must be a date string YYYY-MM-DD')
        throwsNoValue(() => readRefetch(rdOf({ refetchDays: SECRET })), 'invalid opt.refetchDays: must be an array of at most 10000 date strings YYYY-MM-DD')
        throwsNoValue(() => readRefetch(rdOf({ refetchDays: new Array(10001).fill('2026-01-01') })), 'invalid opt.refetchDays: must be an array of at most 10000 date strings YYYY-MM-DD')
        throwsNoValue(() => readRefetch(rdOf({ refetchRecent: -1 })), 'invalid opt.refetchRecent: must be a non-negative integer')
        throwsNoValue(() => readRefetch(rdOf({ recheckMissing: 'true' })), 'invalid opt.recheckMissing: must be a boolean')
    })

    it('checkName、checkTimes(一般參數, 無效即拒且不帶值)', function() {
        checkName('abc')
        for (let v of ['', '..', 'a/b', 'a\\b', null, 5]) {
            assert.throws(() => checkName(v), (err) => err.message.startsWith('invalid name: must'))
        }
        checkTimes('2026-01-01', '2026-01-01')
        throwsNoValue(() => checkTimes(SECRET, '2026-01-01'), 'invalid timeStart: must be a date string YYYY-MM-DD')
        throwsNoValue(() => checkTimes('2026-01-01', SECRET), 'invalid timeEnd: must be a date string YYYY-MM-DD')
        throwsNoValue(() => checkTimes('2026-01-02', '2026-01-01'), 'invalid timeEnd: must be a date string YYYY-MM-DD not earlier than timeStart')
    })

    it('readerOf之pkg、fn為程式常數, 不合即拒', function() {
        assert.throws(() => readerOf('', 'f', {}, []), /^Error: invalid pkg: must be a package name$/)
        assert.throws(() => readerOf('w-x', 'a b', {}, []), /^Error: invalid fn: must be a function name$/)
        assert.throws(() => readerOf('w-x', 'f', {}, 'k'), /^Error: invalid keys: must be an array of strings$/)
    })

    it('showCode遮罩控制字元截40字; showId只留英數與.-_截32字(V20⑦)', function() {
        assert.strictEqual(showCode('E\u0001X'), 'E?X')
        assert.strictEqual(showCode('x'.repeat(100)).length, 40)
        assert.strictEqual(showCode('x'.repeat(40)), 'x'.repeat(40))
        assert.strictEqual(showCode('\u{1F600}'.repeat(60)), '\u{1F600}'.repeat(40), '以字元計, 不切開代理對')
        assert.strictEqual(showCode(`${'\u{1F600}'.repeat(30)}${'x'.repeat(30)}`), `${'\u{1F600}'.repeat(30)}${'x'.repeat(10)}`)
        assert.strictEqual(showCode(''), '')
        assert.strictEqual(showCode(5), 'null')
        assert.strictEqual(showId('2026-01-02'), '2026-01-02')
        assert.strictEqual(showId('a/b c'), 'a?b?c')
        assert.strictEqual(showId('y'.repeat(50)).length, 32)
        assert.strictEqual(showId(null), 'null')
    })

    it('readRefetch: 元素數先於複製檢查(超過上限者不讀取任何元素); 上限10000者照收', function() {
        let msg = 'invalid opt.refetchDays: must be an array of at most 10000 date strings YYYY-MM-DD'
        let nGet = 0
        let nDesc = 0
        let isIdx = (k) => typeof k === 'string' && /^\d+$/.test(k)
        let watch = (arr) => new Proxy(arr, {
            get: (t, k) => {
                nGet += isIdx(k) ? 1 : 0
                return Reflect.get(t, k)
            },
            getOwnPropertyDescriptor: (t, k) => {
                nDesc += isIdx(k) ? 1 : 0
                return Reflect.getOwnPropertyDescriptor(t, k)
            }
        })
        throwsNoValue(() => readRefetch(rdOf({ refetchDays: watch(new Array(10001)) })), msg)
        assert.deepStrictEqual([nGet, nDesc], [0, 0])
        assert.strictEqual(readRefetch(rdOf({ refetchDays: watch(new Array(10000).fill('2026-01-01')) })).refetchDays.length, 1)
        assert.strictEqual(nGet, 0, '元素之值取自屬性描述, 不觸發存取器')
        assert.ok(nDesc >= 10000, '各元素皆經檢測')
        throwsNoValue(() => readRefetch(rdOf({ refetchDays: new Array(2) })), 'invalid opt.refetchDays[0]: must be a date string YYYY-MM-DD') //空洞視為無效元素
    })

    it('onTrace給了而不是函數者視為未給, opt.debug為true時照其他鍵警告(不帶值); 未給、null與函數不警告', function() {
        //規格: SRC-OPT-4(警告每行程同一套件、函數與鍵只印一次, 故各情形以不同之函數名)
        let warnsOf = (fn, o) => {
            let warns = []
            let r = readRun(readerOf('w-dwdata-source', fn, { ...o, debug: true, funLog: (m) => warns.push(m) }, KEYS), DEF)
            return [r.onTrace, warns]
        }
        let f = () => {}
        assert.deepStrictEqual(warnsOf('traceBad', { onTrace: SECRET }), [null, ['[w-dwdata-source traceBad] invalid opt.onTrace: must be a function, using default null']])
        assert.deepStrictEqual(warnsOf('traceNone', {}), [null, []])
        assert.deepStrictEqual(warnsOf('traceNull', { onTrace: null }), [null, []])
        let [got, warns] = warnsOf('traceOk', { onTrace: f })
        assert.ok(got === f && warns.length === 0)
        let quiet = []
        let r = readRun(readerOf('w-dwdata-source', 'traceQuiet', { onTrace: 5, funLog: (m) => quiet.push(m) }, KEYS), DEF)
        assert.deepStrictEqual([r.onTrace, quiet], [null, []], 'debug非true者不警告')
    })

    it('readerOf: debug晚於keys之全部鍵讀取, funLog只在debug為true時讀取(不論兩鍵於keys之位置); 各鍵只讀一次', function() {
        //規格: SRC-OPT-1(dspec〈輸入參數之檢測機制〉V11)
        let orderOf = (debug) => {
            let order = []
            let o = {}
            for (let k of ['debug', 'funLog', 'userAgent', 'dayStart']) {
                Object.defineProperty(o, k, {
                    enumerable: true,
                    get: () => {
                        order.push(k)
                        return k === 'debug' ? debug : undefined
                    }
                })
            }
            let rd = readerOf('w-dwdata-source', 'order', o, [...RUN_KEYS, 'dayStart'])
            readRun(rd, DEF)
            readDay(rd, 'dayStart')
            return order
        }
        assert.deepStrictEqual(orderOf(true), ['userAgent', 'dayStart', 'debug', 'funLog'])
        assert.deepStrictEqual(orderOf(false), ['userAgent', 'dayStart', 'debug'])
        assert.ok(RUN_KEYS.includes('debug') && RUN_KEYS.includes('funLog'), '匯出之鍵清單不變')
    })

    it('exact為true者網址照所給使用(不補結尾之/), 預設不變; 無效值之拒絕不變; 設定不合即同步拋', function() {
        //規格: SRC-OPT-5
        let D = 'https://d.example/api'
        assert.strictEqual(toEndpoint(D, { exact: true }), D)
        assert.strictEqual(toEndpoint(`${D}/`, { exact: true }), `${D}/`)
        assert.strictEqual(toEndpoint('HTTP://A.example:80/x', { exact: true }), 'http://a.example/x', '仍取自解析結果')
        assert.strictEqual(toEndpoint('https://a.example', { exact: true }), 'https://a.example/', '只有主機者之路徑為/')
        assert.deepStrictEqual([D].map(toEndpoint), [`${D}/`], '第2引數為索引者(如map)照預設')
        for (let v of ['https://u:p@a.example/', 'https://a.example/?q=1', 'https://a.example/#f', 'ftp://a.example/', '', null, 5]) {
            assert.strictEqual(toEndpoint(v, { exact: true }), null)
        }
        let one = (o, ...s) => readEndpoint(rdOf(o), D, ...s)
        assert.deepStrictEqual([one(undefined, { exact: true }), one({ endpoint: 'http://127.0.0.1:9/m' }, { exact: true }), one({ endpoint: 'http://127.0.0.1:9/m/' }, { exact: true })], [D, 'http://127.0.0.1:9/m', 'http://127.0.0.1:9/m/'])
        for (let s of [undefined, null, {}, { exact: undefined }, { exact: null }, { exact: false }]) {
            assert.strictEqual(one({ endpoint: 'http://127.0.0.1:9/m' }, s), 'http://127.0.0.1:9/m/')
        }
        throwsNoValue(() => one({ endpoint: `https://h.example/?k=${SECRET}` }, { exact: true }), 'invalid opt.endpoint: must be an http or https URL without credentials, query, fragment or spaces')
        let defs = { a: 'https://a.example/x', b: 'https://b.example/y' }
        assert.deepStrictEqual(readEndpoints(rdOf({ endpoint: { b: 'http://127.0.0.1:7/z' } }), defs, { exact: true }), { a: 'https://a.example/x', b: 'http://127.0.0.1:7/z' })
        assert.deepStrictEqual(readEndpoints(rdOf({ endpoint: { b: 'http://127.0.0.1:7/z' } }), defs), { a: 'https://a.example/x/', b: 'http://127.0.0.1:7/z/' })
        for (let fn of [(s) => one(undefined, s), (s) => readEndpoints(rdOf(undefined), defs, s)]) {
            throwsNoValue(() => fn({ exact: 'yes' }), 'invalid settings.exact: must be a boolean')
            throwsNoValue(() => fn(5), 'invalid settings: must be a readable object')
        }
    })

    it('fdData為純空白、含純空白段者: 寫入函數即拒; 讀取函數視為無效而改用預設(debug時警告)', function() {
        //規格: SRC-OPT-6
        for (let v of ['   ', '\u3000']) {
            throwsNoValue(() => readFdWrite(rdOf({ fdData: v })), 'invalid opt.fdData: must be a non-blank string')
        }
        for (let v of ['./a/  /b', 'a\\ \\b', './  ']) {
            throwsNoValue(() => readFdWrite(rdOf({ fdData: v })), 'invalid opt.fdData: must not contain a blank path segment')
        }
        assert.strictEqual(readFdWrite(rdOf({ fdData: './my data/x' })), './my data/x')
        let warns = []
        let read = (fn, v) => readFdRead(readerOf('w-dwdata-source', fn, { fdData: v, debug: true, funLog: (m) => warns.push(m) }, KEYS))
        assert.deepStrictEqual([read('blank', '   '), read('blankSeg', './a/  /b'), read('inner', './my data/x')], ['./data', './data', './my data/x'])
        let desc = 'invalid opt.fdData: must be a non-blank string without blank path segments or NUL characters, using default \'./data\''
        assert.deepStrictEqual(warns, [`[w-dwdata-source blank] ${desc}`, `[w-dwdata-source blankSeg] ${desc}`])
    })

})

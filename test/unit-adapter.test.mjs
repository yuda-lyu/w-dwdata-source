import assert from 'assert'
import { defineAdapter, fixedOffsetClock } from '../src/WDwdataSource.mjs'
import { HOOKS } from '../src/adapter.mjs'
import { makeDailyAdapter, makeMonthlyAdapter, makeYearlyAdapter } from './tools/toyAdapters.mjs'
import { checkAdapterContract } from './tools/adapterContract.mjs'


//規格: sgud/rule/rulebook.md 之 SRC-ADP-1(defineAdapter只收21個鉤子, 形狀不合即同步拋固定訊息; 原則1預設拒絕)、SRC-ADP-2(fixedOffsetClock; X1)、SRC-ADP-3(鉤子之契約檢查工具; §7.6)


let base = () => ({
    source: 'demo',
    dir: ['daily'],
    datasets: ['price'],
    clock: fixedOffsetClock(0),
    commit: 'replace',
    keysOf: () => [],
    listUnits: async () => ({ units: [], failed: [], pending: 0 }),
    unitKeyOfDay: (d) => d,
    isUnitKey: () => true,
    obtain: async () => ({ kind: 'invalid', code: 'x' }),
    classifyEmpty: () => 'unconfirmed',
    checkStored: () => ({ ok: true, parsed: {} }),
    isMissing: () => false,
    rowsOf: () => [],
})


let rejects = (over, msg) => {
    let d = { ...base(), ...over }
    for (let k of Object.keys(over)) {
        if (over[k] === undefined) {
            delete d[k]
        }
    }
    assert.throws(() => defineAdapter(d), (err) => err.message === msg)
}


describe('unit-adapter', function() {

    it('鉤子全集為21個; 預設值: bucketOf(null)、fmt(raw)、isOpen(false)、redirect(none)、gateKeyOf(null即主機)、classifyStatus(null)', function() {
        assert.strictEqual(HOOKS.length, 21)
        let a = defineAdapter(base())
        assert.strictEqual(a.report, 'daily')
        assert.strictEqual(a.fmt, 'raw')
        assert.strictEqual(a.bucketOf('x'), null)
        assert.strictEqual(a.isOpen({ key: 'x' }, {}), false)
        assert.strictEqual(a.redirect, 'none')
        assert.strictEqual(a.gateKeyOf, null)
        assert.strictEqual(a.classifyStatus, null)
        assert.strictEqual(a.mergeBodies, null)
        assert.ok(Object.isFrozen(a))
    })

    it('未列之鍵即拒(原則1); 非物件即拒', function() {
        assert.throws(() => defineAdapter({ ...base(), parse: () => {} }), (err) => err.message.startsWith('invalid def: must only contain the hooks source, dir,'))
        assert.throws(() => defineAdapter(null), /^Error: invalid def: must be a readable object$/)
        assert.throws(() => defineAdapter([]), /^Error: invalid def: must be a readable object$/)
    })

    it('必給之鉤子與形狀不合即拒', function() {
        let ID = 'a string of 1 to 32 characters among letters, digits, \'.\', \'-\' and \'_\''
        rejects({ source: undefined }, `invalid def.source: must be ${ID}`)
        rejects({ source: '..' }, `invalid def.source: must be ${ID}`)
        rejects({ source: 'a/b' }, `invalid def.source: must be ${ID}`)
        rejects({ dir: [] }, `invalid def.dir: must be an array of 1 to 8 strings each ${ID}`)
        rejects({ dir: ['ok', '..'] }, `invalid def.dir[1]: must be ${ID}`)
        rejects({ datasets: ['a', 'a'] }, `invalid def.datasets[1]: must be ${ID} and not repeated`)
        rejects({ clock: { dayOf: () => '' } }, 'invalid def.clock: must be an object with functions dayOf and midnightOf')
        rejects({ fmt: 'JSON' }, 'invalid def.fmt: must be a string of 1 to 32 characters among lowercase letters, digits, \'.\', \'+\' and \'-\'')
        rejects({ commit: 'append' }, 'invalid def.commit: must be one of \'replace\', \'merge\'')
        for (let k of ['keysOf', 'listUnits', 'unitKeyOfDay', 'isUnitKey', 'obtain', 'classifyEmpty', 'checkStored', 'isMissing', 'rowsOf']) {
            rejects({ [k]: undefined }, `invalid def.${k}: must be a function`)
        }
        rejects({ commit: 'merge' }, 'invalid def.mergeBodies: must be a function when def.commit is \'merge\'')
        rejects({ mergeBodies: () => {} }, 'invalid def.mergeBodies: must be absent when def.commit is \'replace\'')
        rejects({ redirect: 'follow' }, 'invalid def.redirect: must be one of \'none\', \'sameOrigin\'')
        rejects({ gateKeyOf: 'host' }, 'invalid def.gateKeyOf: must be a function')
    })

    it('存取器之鉤子即拒(每鍵只取一次)', function() {
        let d = base()
        Object.defineProperty(d, 'obtain', { enumerable: true, get: () => async () => ({}) })
        assert.throws(() => defineAdapter(d), /^Error: invalid def\.obtain: must be a data property$/)
    })

    it('fixedOffsetClock(X1): 台北480、UTC 0、美東固定-300; 不合之時差即拒', function() {
        let tp = fixedOffsetClock(480)
        assert.strictEqual(tp.dayOf(Date.parse('2026-12-01T16:00:00Z')), '2026-12-02')
        assert.strictEqual(tp.dayOf(Date.parse('2026-12-01T15:59:59Z')), '2026-12-01')
        assert.strictEqual(tp.midnightOf('2026-12-02'), Date.parse('2026-12-01T16:00:00Z'))
        let utc = fixedOffsetClock(0)
        assert.strictEqual(utc.dayOf(Date.parse('2026-12-01T23:59:59Z')), '2026-12-01')
        assert.strictEqual(fixedOffsetClock(-300).midnightOf('2026-01-01'), Date.parse('2026-01-01T05:00:00Z'))
        assert.ok(Number.isNaN(tp.midnightOf('2026-02-30')))
        for (let v of [841, -841, 1.5, '480', null]) {
            assert.throws(() => fixedOffsetClock(v), /^Error: invalid offsetMin: must be an integer from -840 to 840$/)
        }
    })

    it('鉤子之契約檢查: 玩具來源皆合; 植入「鍵不依時間序」「keysOf重複」「合併刪鍵」皆被抓到', function() {
        let d = makeDailyAdapter({ days: [] })
        let body = Buffer.from(JSON.stringify({ day: '2026-01-02', rows: [{ id: 'a', v: 1 }, { id: 'b', v: 2 }] }))
        assert.deepStrictEqual(checkAdapterContract(d, { days: ['2025-12-31', '2026-01-01', '2026-01-02'], bodies: [{ key: '2026-01-02', body }] }), [])
        let m = makeMonthlyAdapter({ firstDay: '2025-11-01' })
        let mb = (xs) => Buffer.from(JSON.stringify(xs))
        assert.deepStrictEqual(checkAdapterContract(m, {
            days: ['2025-11-30', '2025-12-01'],
            bodies: [{ key: '2025-11', body: mb([{ day: '2025-11-01', v: 1 }]) }],
            merges: [{ key: '2025-11', oldBody: mb([{ day: '2025-11-01', v: 1 }]), newBody: mb([{ day: '2025-11-01', v: 2 }, { day: '2025-11-02', v: 3 }]) }],
        }), [])
        let y = makeYearlyAdapter({ startYear: 2021, years: [] })
        assert.deepStrictEqual(checkAdapterContract(y, { days: ['2021-12-31', '2022-01-01'] }), [])
        //負對照
        let bad1 = defineAdapter({ ...base(), unitKeyOfDay: (day) => day.split('-').reverse().join('-'), isUnitKey: () => true })
        assert.ok(checkAdapterContract(bad1, { days: ['2025-12-31', '2026-01-01'] }).some((s) => s.includes('not in time order')))
        let bad2 = defineAdapter({ ...base(), keysOf: () => ['a', 'a'] })
        assert.ok(checkAdapterContract(bad2, { bodies: [{ key: 'k', body }] }).some((s) => s.includes('unique strings')))
        let bad3 = defineAdapter({ ...base(), commit: 'merge', keysOf: (p) => p.map((x) => x.day), checkStored: (b) => ({ ok: true, parsed: JSON.parse(b.toString()) }), mergeBodies: (o, n) => ({ body: mb(n), changed: [] }) })
        assert.ok(checkAdapterContract(bad3, { merges: [{ key: 'k', oldBody: mb([{ day: 'x', v: 1 }]), newBody: mb([{ day: 'y', v: 1 }]) }] }).some((s) => s.includes('not the union')))
    })

})

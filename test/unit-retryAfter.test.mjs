import assert from 'assert'
import { parseRetryAfter } from '../src/WDwdataSource.mjs'


//規格: sgud/rule/rulebook.md 之 SRC-REQ-3(Retry-After: 非負整數秒或HTTP日期三格式〔IMF-fixdate、rfc850-date、asctime-date; RFC 9110 §5.6.7〕; 多值取最長; 過去為0; 不合之項略過; 全無有效為null; 設計報告X14與§2.3之13個輸入)


let NOW = Date.parse('2026-06-01T00:00:00Z')


describe('unit-retryAfter', function() {

    it('整數秒與尾端空白(§2.3列1)', function() {
        assert.strictEqual(parseRetryAfter('120', NOW), 120000)
        assert.strictEqual(parseRetryAfter('120 ', NOW), 120000)
        assert.strictEqual(parseRetryAfter('0', NOW), 0)
    })

    it('多值取最長(§2.3列2、列5、列6; 日期內之逗號不切開)', function() {
        assert.strictEqual(parseRetryAfter('30, 120', NOW), 120000)
        assert.strictEqual(parseRetryAfter('Mon, 01 Jun 2026 00:01:00 GMT, 30', NOW), 60000)
        assert.strictEqual(parseRetryAfter('30, Mon, 01 Jun 2026 00:01:00 GMT', NOW), 60000)
        assert.strictEqual(parseRetryAfter('Mon, 01 Jun 2026 00:01:00 GMT, Monday, 01-Jun-26 00:05:00 GMT', NOW), 300000)
        assert.strictEqual(parseRetryAfter('abc, 7', NOW), 7000) //不合之項略過
    })

    it('IMF-fixdate: 未來為差值、過去為0(§2.3列3、列4)', function() {
        assert.strictEqual(parseRetryAfter('Mon, 01 Jun 2026 00:01:00 GMT', NOW), 60000)
        assert.strictEqual(parseRetryAfter('Thu, 01 Jan 2015 00:00:00 GMT', NOW), 0)
    })

    it('rfc850-date(X14): 兩位數年取同世紀, 超過50年以後改上一世紀', function() {
        assert.strictEqual(parseRetryAfter('Monday, 01-Jun-26 00:02:00 GMT', NOW), 120000)
        assert.strictEqual(parseRetryAfter('Saturday, 01-Jun-80 00:00:00 GMT', NOW), 0) //2080 > 2076 → 1980, 過去
        assert.ok(parseRetryAfter('Monday, 01-Jun-76 00:00:00 GMT', NOW) > 49 * 365 * 86400000) //2076 = 2026+50, 不改世紀
    })

    it('asctime-date(X14): 日為一位數前置空白或兩位數', function() {
        assert.strictEqual(parseRetryAfter('Mon Jun  1 00:03:00 2026', NOW), 180000)
        assert.strictEqual(parseRetryAfter('Mon Jun 01 00:03:00 2026', NOW), 180000)
    })

    it('不合者為null(§2.3列7~列10): 負數、小數、殘缺日期、ISO、空字串、非字串', function() {
        for (let v of ['-5', '5.5', 'Thu 5 5 5 GMT', '2099-10-21T07:28:00Z', '', 'abc', ' ', ',']) {
            assert.strictEqual(parseRetryAfter(v, NOW), null, `input #${v.length}`)
        }
        for (let v of [120, null, undefined, {}, ['120'], new String('120')]) { // eslint-disable-line no-new-wrappers
            assert.strictEqual(parseRetryAfter(v, NOW), null)
        }
    })

    it('不存在之日期與超出範圍之時刻為null; 名稱區分大小寫(RFC 9110)', function() {
        assert.strictEqual(parseRetryAfter('Mon, 31 Feb 2026 00:00:00 GMT', NOW), null)
        assert.strictEqual(parseRetryAfter('Mon, 01 Jun 2026 24:00:00 GMT', NOW), null)
        assert.strictEqual(parseRetryAfter('mon, 01 jun 2026 00:01:00 GMT', NOW), null)
        assert.strictEqual(parseRetryAfter('Mon, 01 Jun 2026 00:01:00 UTC', NOW), null)
        assert.strictEqual(parseRetryAfter('Mon, 31 Feb 2026 00:00:00 GMT, 9', NOW), 9000) //壞日期之項略過
    })

    it('now未給或非有限數時以Date.now()換算(整數秒不受影響)', function() {
        assert.strictEqual(parseRetryAfter('5'), 5000)
        assert.strictEqual(parseRetryAfter('5', NaN), 5000)
        let far = new Date(Date.now() + 3600000).toUTCString() //IMF-fixdate
        let ms = parseRetryAfter(far, 'x')
        assert.ok(ms > 3500000 && ms <= 3600000)
    })

})

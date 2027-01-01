import assert from 'assert'
import { parseRetryAfter } from '../src/WDwdataSource.mjs'


//規格: sgud/rule/rulebook_request.md 之 SRC-REQ-3(Retry-After: 非負整數秒或HTTP日期三格式〔IMF-fixdate、rfc850-date、asctime-date; RFC 9110 §5.6.7〕; 多值取最長; 過去為0; 不合之項略過; 全無有效為null; 設計報告X14與§2.3之13個輸入)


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

    it('閏年、跨年、月末與時分秒之邊界; 閏秒(秒60)照算、61為無效(第846項: 驗證改用wsemi之istime)', function() {
        let t0 = Date.parse('2024-01-01T00:00:00Z')
        //有效: 閏年之2月29日(含400年規則)、各月末日、時分之上限
        assert.strictEqual(parseRetryAfter('Thu, 29 Feb 2024 00:00:00 GMT', t0), Date.parse('2024-02-29T00:00:00Z') - t0)
        assert.strictEqual(parseRetryAfter('Tue, 29 Feb 2000 00:00:00 GMT', t0), 0)
        assert.strictEqual(parseRetryAfter('Tue, 30 Apr 2024 23:59:59 GMT', t0), Date.parse('2024-04-30T23:59:59Z') - t0)
        assert.strictEqual(parseRetryAfter('Wed, 31 Jul 2024 23:59:59 GMT', t0), Date.parse('2024-07-31T23:59:59Z') - t0)
        assert.strictEqual(parseRetryAfter('Tue Dec 31 23:59:59 2024', t0), Date.parse('2024-12-31T23:59:59Z') - t0)
        //閏秒: 秒60為下一秒(跨年); 起訖相同(日期恰為now)為0
        let t1 = Date.parse('2026-12-31T23:59:00Z')
        assert.strictEqual(parseRetryAfter('Thu, 31 Dec 2026 23:59:60 GMT', t1), 60000)
        assert.strictEqual(parseRetryAfter('Thu, 31 Dec 2026 23:59:59 GMT', t1), 59000)
        assert.strictEqual(parseRetryAfter('Thu, 31 Dec 2026 23:59:00 GMT', t1), 0)
        //無效: 非閏年之2月29日、100年規則、小月之31日、日00與32、月內時分秒超出範圍
        for (let v of [
            'Sun, 29 Feb 2026 00:00:00 GMT', 'Mon, 29 Feb 2100 00:00:00 GMT', 'Fri, 31 Apr 2026 00:00:00 GMT',
            'Mon, 00 Jun 2026 00:00:00 GMT', 'Mon, 32 Jan 2026 00:00:00 GMT',
            'Mon, 01 Jun 2026 24:00:00 GMT', 'Mon, 01 Jun 2026 00:60:00 GMT', 'Mon, 01 Jun 2026 00:00:61 GMT',
            'Monday, 29-Feb-26 00:00:00 GMT', 'Mon Apr 31 00:00:00 2026', 'Mon Jun  0 00:00:00 2026',
        ]) {
            assert.strictEqual(parseRetryAfter(v, t0), null, v)
        }
    })

    it('年份0000~0099為有效之過去日期(舊寫法以Date.UTC往返驗, 把0~99對映為19xx而誤判無效); 超出0000~9999為無效(第846項)', function() {
        //過去之日期為0(SRC-REQ-3)
        assert.strictEqual(parseRetryAfter('Sun, 06 Nov 0094 08:49:37 GMT', NOW), 0)
        assert.strictEqual(parseRetryAfter('Sun Nov  6 08:49:37 0094', NOW), 0)
        assert.strictEqual(parseRetryAfter('Sat, 29 Feb 0000 00:00:00 GMT', NOW), 0) //0000為閏年
        assert.strictEqual(parseRetryAfter('Sun, 06 Nov 0094 08:49:37 GMT, 7', NOW), 7000)
        assert.strictEqual(parseRetryAfter('Fri, 29 Feb 0099 00:00:00 GMT', NOW), null) //0099非閏年
        //rfc850之兩位數年取now之世紀, now在不合理之年份(如公元100年以前)時: 世紀換算後之0000~0099照算、負年為無效
        let early = Date.parse('0010-01-01T00:00:00Z')
        assert.strictEqual(parseRetryAfter('Sunday, 01-Jun-20 00:00:00 GMT', early), Date.parse('0020-06-01T00:00:00Z') - early)
        assert.strictEqual(parseRetryAfter('Monday, 01-Jun-70 00:00:00 GMT', early), null) //70 > 10+50 → 公元前30年
        //上界: 9999年之末秒與閏秒照算; 世紀換算超出9999年者為無效(多值中之有效項照用); now超出Date可表示之範圍者rfc850無效、其他格式之日期視為過去
        let late = Date.parse('9999-01-01T00:00:00Z')
        assert.strictEqual(parseRetryAfter('Fri, 31 Dec 9999 23:59:59 GMT', late), Date.parse('9999-12-31T23:59:59Z') - late)
        assert.strictEqual(parseRetryAfter('Fri, 31 Dec 9999 23:59:60 GMT', late), Date.parse('9999-12-31T23:59:59Z') - late + 1000)
        let beyond = Date.parse('+010000-01-01T00:00:00Z')
        assert.strictEqual(parseRetryAfter('Saturday, 01-Jun-00 00:00:00 GMT', beyond), null)
        assert.strictEqual(parseRetryAfter('Saturday, 01-Jun-00 00:00:00 GMT, 7', beyond), 7000)
        assert.strictEqual(parseRetryAfter('Monday, 01-Jun-26 00:00:00 GMT, 7', 1e300), 7000)
        assert.strictEqual(parseRetryAfter('Fri, 31 Dec 9999 23:59:59 GMT', 1e300), 0)
    })

    it('now未給或非有限數時以Date.now()換算(整數秒不受影響)', function() {
        assert.strictEqual(parseRetryAfter('5'), 5000)
        assert.strictEqual(parseRetryAfter('5', NaN), 5000)
        let far = new Date(Date.now() + 3600000).toUTCString() //IMF-fixdate
        let ms = parseRetryAfter(far, 'x')
        assert.ok(ms > 3500000 && ms <= 3600000)
    })

})

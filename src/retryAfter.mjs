//retryAfter, Retry-After標頭之解析(只依wsemi之istime; 日後家族外之自有套件需要時可依〈wsemi收錄原則〉整檔移入wsemi)
import istime from 'wsemi/src/istime.mjs'


let DAY3 = '(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)'
let DAY_LONG = '(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)'
let MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
let MON = `(${MONTHS.join('|')})`
let TOD = '(\\d{2}):(\\d{2}):(\\d{2})'


//RE_IMF, IMF-fixdate: 'Sun, 06 Nov 1994 08:49:37 GMT'; RE_850, rfc850-date: 'Sunday, 06-Nov-94 08:49:37 GMT'; RE_ASC, asctime-date: 'Sun Nov  6 08:49:37 1994'(RFC 9110 §5.6.7; 名稱區分大小寫); RE_INT, 非負整數秒(皆為sticky, 自指定位置比對)
let RE_IMF = new RegExp(`${DAY3}, (\\d{2}) ${MON} (\\d{4}) ${TOD} GMT`, 'y')
let RE_850 = new RegExp(`${DAY_LONG}, (\\d{2})-${MON}-(\\d{2}) ${TOD} GMT`, 'y')
let RE_ASC = new RegExp(`${DAY3} ${MON} ( \\d|\\d{2}) ${TOD} (\\d{4})`, 'y')
let RE_INT = /\d+/y


//isOws, HTTP之選擇性空白(空格與tab)
let isOws = (c) => {
    return c === ' ' || c === '\t'
}


//pad, 數字左補0至指定位數
let pad = (n, w) => String(n).padStart(w, '0')


//toMs, 年月日時分秒(UTC)轉為毫秒; 日期不存在(如2月30日)、時分超出範圍或年份超出0000~9999為null(秒可為60, 閏秒). 日期與時分以wsemi之istime驗(istime不收秒60, 故以秒00驗, 秒另驗上限); 'Z'結尾之ISO寫法交Date.parse, 年份0~99不對映為19xx
let toMs = (y, mon, d, hh, mm, ss) => {
    if (ss > 60) {
        return null
    }
    let t = `${pad(y, 4)}-${pad(MONTHS.indexOf(mon) + 1, 2)}-${pad(d, 2)}T${pad(hh, 2)}:${pad(mm, 2)}:00`
    if (!istime(t)) {
        return null
    }
    return Date.parse(`${t}Z`) + ss * 1000
}


//year850, rfc850-date之兩位數年: 取與現在同世紀之年, 看似超過現在50年以後者改為上一世紀(RFC 9110 §5.6.7)
let year850 = (yy, now) => {
    let ny = new Date(now).getUTCFullYear()
    let y = Math.floor(ny / 100) * 100 + yy
    if (y > ny + 50) {
        y -= 100
    }
    return y
}


//matchAt, 自位置p比對一項: 回傳 { ms, end } 或null(ms為null表示格式相符而日期不存在)
let matchAt = (v, p, now) => {
    let m = null
    RE_IMF.lastIndex = p
    m = RE_IMF.exec(v)
    if (m !== null) {
        let t = toMs(Number(m[3]), m[2], Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]))
        return { ms: t === null ? null : Math.max(0, t - now), end: p + m[0].length }
    }
    RE_850.lastIndex = p
    m = RE_850.exec(v)
    if (m !== null) {
        let t = toMs(year850(Number(m[3]), now), m[2], Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]))
        return { ms: t === null ? null : Math.max(0, t - now), end: p + m[0].length }
    }
    RE_ASC.lastIndex = p
    m = RE_ASC.exec(v)
    if (m !== null) {
        let t = toMs(Number(m[6]), m[1], Number(m[2].trim()), Number(m[3]), Number(m[4]), Number(m[5]))
        return { ms: t === null ? null : Math.max(0, t - now), end: p + m[0].length }
    }
    RE_INT.lastIndex = p
    m = RE_INT.exec(v)
    if (m !== null) {
        return { ms: Number(m[0]) * 1000, end: p + m[0].length }
    }
    return null
}


/**
 * Retry-After標頭之值轉為毫秒：各項為非負整數秒，或HTTP日期之三種格式(IMF-fixdate、rfc850-date、asctime-date；RFC 9110 §5.6.7，名稱區分大小寫；不存在之日期、年份超出0000~9999者為無效)。多個Retry-After被接合為以逗號分隔之一串者依文法逐項解析(日期內之逗號不切開)，略去不合之項、取有效者之最長；全無有效之項(含非字串之輸入)時回傳null。過去之日期為0。
 *
 * @function parseRetryAfter
 * @param {*} v - 標頭之值(字串；其他回傳null)
 * @param {Number} [now=Date.now()] - 現在之毫秒(日期之換算基準；非有限數改用Date.now())
 * @returns {Number|null} 回傳毫秒數或null
 * @example
 *
 * import { parseRetryAfter } from 'w-dwdata-source/src/WDwdataSource.mjs'
 *
 * console.log(parseRetryAfter('120'))
 * // => 120000
 *
 * console.log(parseRetryAfter('30, 120'))
 * // => 120000
 *
 * console.log(parseRetryAfter('Thu, 01 Jan 2015 00:00:10 GMT', Date.parse('2015-01-01T00:00:00Z')))
 * // => 10000
 *
 * console.log(parseRetryAfter('-5'))
 * // => null
 *
 */
let parseRetryAfter = (v, now) => {
    if (typeof v !== 'string') {
        return null
    }
    if (typeof now !== 'number' || !Number.isFinite(now)) {
        now = Date.now()
    }
    let n = v.length
    let best = null
    let p = 0
    while (true) {
        while (p < n && isOws(v[p])) {
            p++
        }
        let r = matchAt(v, p, now)
        let q = r === null ? -1 : r.end
        if (q >= 0) {
            while (q < n && isOws(v[q])) {
                q++
            }
        }
        let valid = q >= 0 && (q === n || v[q] === ',')
        if (valid && r.ms !== null && Number.isFinite(r.ms) && (best === null || r.ms > best)) {
            best = r.ms
        }
        let c = valid ? q : v.indexOf(',', p)
        if (c < 0 || c >= n) {
            break
        }
        p = c + 1
    }
    return best
}


export { parseRetryAfter }
export default parseRetryAfter

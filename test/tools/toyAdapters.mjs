import { defineAdapter, fixedOffsetClock } from '../../src/WDwdataSource.mjs'


//toyAdapters, 契約測試之玩具來源(合成資料; 非任何真實來源): 三種形狀——日單位原樣本體replace(形同日報)、月單位一請求取全史再分月merge(形同全史型來源)、年單位相鄰缺年一請求且分頁merge(形同分頁型來源); 值看即知其日與列(§6.2逐筆相異)


//valOf, 合成之值: 由日期與列序決定且逐筆相異(看值即知日與列)
let valOf = (day, i) => Number(day.replace(/-/g, '')) * 10 + i


//daysOf, [from, to]之各日
let daysOf = (from, to) => {
    let r = []
    let t = Date.parse(`${from}T00:00:00Z`)
    let e = Date.parse(`${to}T00:00:00Z`)
    while (t <= e) {
        r.push(new Date(t).toISOString().slice(0, 10))
        t += 86400000
    }
    return r
}


//parseJson, Buffer轉JSON(失敗回傳undefined)
let parseJson = (buf) => {
    try {
        return JSON.parse(buf.toString('utf8'))
    }
    catch (err) {
        return undefined
    }
}


//inRange, 日期是否在range內(null為不限)
let inRange = (d, range) => (range.from === null || d >= range.from) && (range.to === null || d <= range.to)


/**
 * 日單位(原樣快照replace)：單位鍵'YYYY-MM-DD'(分桶為年)；請求GET <endpoint>d/<日>，回應 { day, rows: [{ id, v }] } 或 { empty: 類別 }(類別即classifyEmpty之回傳)；本體為回應原樣。
 *
 * @param {Object} o - { days(列出之單位日，依序), source='toyd' }
 * @returns {Object} 回傳鉤子
 */
let makeDailyAdapter = (o) => {
    let classify = (body) => {
        let j = parseJson(body)
        if (j === undefined || j === null || typeof j !== 'object') {
            return { kind: 'invalidResponse', retry: true, code: 'json' }
        }
        if (typeof j.empty === 'string') {
            return { kind: 'empty', result: { empty: j.empty } }
        }
        return { kind: 'ok', result: j }
    }
    return defineAdapter({
        source: o.source || 'toyd',
        dir: ['daily'],
        bucketOf: (key) => key.slice(0, 4),
        datasets: ['rows', 'sum'],
        clock: fixedOffsetClock(480),
        fmt: 'json',
        commit: 'replace',
        keysOf: (p) => (p.rows ? p.rows.map((r) => r.id) : []),
        listUnits: async (env) => ({ units: o.days.filter((d) => inRange(d, env)).map((d) => ({ key: d })), failed: [], pending: 0 }),
        unitKeyOfDay: (day) => day,
        isUnitKey: (k) => /^\d{4}-\d{2}-\d{2}$/.test(k),
        obtain: async (unit, env) => {
            let r = await env.fetch({ method: 'GET', url: `${env.endpoint}d/${unit.key}` }, classify)
            if (r.kind === 'ok') {
                return { kind: 'ok', body: r.body }
            }
            if (r.kind === 'empty') {
                return { kind: 'empty', result: r.result, body: r.body }
            }
            return r
        },
        classifyEmpty: (unit, er) => er.empty,
        checkStored: (body, head, unit) => {
            let j = parseJson(body)
            if (head.state !== 'data') {
                return { ok: j !== undefined && j !== null && j.empty === head.state, parsed: null }
            }
            let ok = j !== undefined && j !== null && j.day === unit.key && Array.isArray(j.rows) && j.rows.every((r) => typeof r.id === 'string' && Number.isSafeInteger(r.v))
            return { ok, parsed: ok ? { day: j.day, rows: j.rows } : null }
        },
        isMissing: (p, ds) => (ds === 'sum' ? false : p.rows.length === 0),
        rowsOf: (p, ds, range) => {
            if (!inRange(p.day, range)) {
                return []
            }
            if (ds === 'sum') {
                return [{ day: p.day, sum: p.rows.reduce((a, r) => a + r.v, 0) }]
            }
            return p.rows.map((r) => ({ day: p.day, ...r }))
        },
    })
}


/**
 * 日單位之假來源之回應：days之各日有rowsPer(day)列(id為'<日>#<i>'，值逐筆相異)；over為各日之覆寫({ 日: 回應物件或'destroy'或{ status } })。
 *
 * @param {Object} st - { over: {}, rowsPer: (day) => 列數 }
 * @returns {Function} 回傳route
 */
let dailyRoute = (st) => (rq) => {
    let m = /^\/d\/(\d{4}-\d{2}-\d{2})$/.exec(rq.path)
    if (!m) {
        return { status: 404, body: 'no' }
    }
    let day = m[1]
    let ov = st.over[day]
    if (ov !== undefined) {
        return typeof ov === 'function' ? ov(rq) : ov
    }
    let n = st.rowsPer ? st.rowsPer(day) : 3
    return { body: { day, rows: Array.from({ length: n }, (_, i) => ({ id: `${day}#${i}`, v: valOf(day, i) })) } }
}


//monthKey, 日期之月
let monthKey = (d) => d.slice(0, 7)


//monthsOf, [from, to]之各月
let monthsOf = (from, to) => {
    let r = []
    let y = Number(from.slice(0, 4))
    let m = Number(from.slice(5, 7))
    let ey = Number(to.slice(0, 4))
    let em = Number(to.slice(5, 7))
    while (y < ey || (y === ey && m <= em)) {
        r.push(`${y}-${String(m).padStart(2, '0')}`)
        m++
        if (m > 12) {
            m = 1
            y++
        }
    }
    return r
}


//nextMonthOf, 下一個月'YYYY-MM'
let nextMonthOf = (ym) => {
    let y = Number(ym.slice(0, 4))
    let m = Number(ym.slice(5, 7)) + 1
    if (m > 12) {
        m = 1
        y++
    }
    return `${y}-${String(m).padStart(2, '0')}`
}


//serRecs, 一月之原列(依日期排序之JSON; 同內容同位元組)
let serRecs = (recs) => Buffer.from(JSON.stringify([...recs].sort((a, b) => (a.day < b.day ? -1 : 1))), 'utf8')


/**
 * 月單位(一請求取全史再分月，merge)：GET <endpoint>all 回應 { data: [{ day, v }] }(全史)；全史之最早日須不晚於firstDay(否則視為不完整之回應：本輪各月皆invalid、不寫)；本體為該月之原列；開放中之單位為今日所在之月，及已存本體取得於該月結束之前者(isOpen之第三參數stored；月後重取一次，位元組相同者底層只更新表頭)；無該月之列者為empty(已過之月為unconfirmed，當月為transient)。
 *
 * @param {Object} o - { firstDay, lastMonth(listUnits之末月；預設今日之月), source='toym' }
 * @returns {Object} 回傳鉤子
 */
let makeMonthlyAdapter = (o) => {
    let classify = (body) => {
        let j = parseJson(body)
        if (!j || !Array.isArray(j.data)) {
            return { kind: 'invalidResponse', retry: true, code: 'json' }
        }
        return { kind: 'ok', result: j.data }
    }
    let loadAll = async (env) => {
        let c = env.cache.get('all')
        if (c !== undefined) {
            return c
        }
        let r = await env.fetch({ method: 'GET', url: `${env.endpoint}all` }, classify)
        if (r.kind !== 'ok') {
            c = { fail: r }
        }
        else {
            let data = r.result
            let first = data.reduce((a, x) => (typeof x.day === 'string' && (a === null || x.day < a) ? x.day : a), null)
            if (first === null || first > o.firstDay) {
                c = { fail: { kind: 'invalid', code: 'incomplete', request: r.request } } //回應不完整(H1): 不當成功; 判定所依之請求帶其request(R12)
            }
            else {
                let months = new Map()
                for (let x of data) {
                    let mk = typeof x.day === 'string' ? monthKey(x.day) : 'bad'
                    if (!months.has(mk)) {
                        months.set(mk, [])
                    }
                    months.get(mk).push(x)
                }
                c = { months, fetchedAt: r.fetchedAt } //快取其請求之時刻: 各月之表頭以之為取得時刻(R4; 跨月結束而後處理之月不致誤記為月後取得)
            }
        }
        env.cache.set('all', c)
        return c
    }
    let parseMonth = (body, key) => {
        let j = parseJson(body)
        if (!Array.isArray(j)) {
            return null
        }
        let seen = new Set()
        for (let x of j) {
            if (typeof x.day !== 'string' || monthKey(x.day) !== key || !Number.isSafeInteger(x.v) || seen.has(x.day)) {
                return null
            }
            seen.add(x.day)
        }
        return j
    }
    return defineAdapter({
        source: o.source || 'toym',
        dir: ['monthly'],
        datasets: ['value'],
        clock: fixedOffsetClock(0),
        fmt: 'json-rows',
        commit: 'merge',
        keysOf: (p) => p.map((x) => x.day),
        mergeBodies: (oldP, newP) => {
            let m = new Map(oldP.map((x) => [x.day, x]))
            let changed = []
            for (let x of newP) {
                let ov = m.get(x.day)
                if (ov !== undefined && ov.v !== x.v) {
                    changed.push(x.day)
                }
                m.set(x.day, x)
            }
            return { body: serRecs([...m.values()]), changed }
        },
        listUnits: async (env) => {
            let from = env.from === null ? o.firstDay : env.from
            let to = env.to === null ? env.today : env.to
            let last = o.lastMonth || monthKey(env.today)
            return { units: monthsOf(from, to).filter((k) => k <= last).map((k) => ({ key: k })), failed: [], pending: 0 }
        },
        unitKeyOfDay: (day) => monthKey(day),
        isUnitKey: (k) => /^\d{4}-(0[1-9]|1[0-2])$/.test(k),
        //開放中: 當月; 或已存本體取得於該月結束之前(月中取得者, 月後再取一次並依鍵合併)
        isOpen: (unit, env, stored) => unit.key === monthKey(env.today) || (stored !== null && stored !== undefined && typeof stored.fetchedAt === 'string' && stored.fetchedAt < `${nextMonthOf(unit.key)}-01T00:00:00.000Z`),
        obtain: async (unit, env) => {
            let c = await loadAll(env)
            if (c.fail) {
                return c.fail
            }
            let recs = c.months.get(unit.key)
            if (recs === undefined) {
                return { kind: 'empty', result: { month: unit.key } }
            }
            return { kind: 'ok', body: serRecs(recs), fetchedAt: c.fetchedAt }
        },
        classifyEmpty: (unit, er, now) => (unit.key < monthKey(new Date(now).toISOString()) ? 'unconfirmed' : 'transient'),
        checkStored: (body, head, unit) => {
            if (head.state !== 'data') {
                return { ok: body.length === 0, parsed: null }
            }
            let p = parseMonth(body, unit.key)
            return { ok: p !== null && p.length > 0, parsed: p }
        },
        isMissing: (p) => p.length === 0,
        rowsOf: (p, ds, range) => p.filter((x) => inRange(x.day, range)).map((x) => ({ day: x.day, v: x.v })),
    })
}


/**
 * 月單位之假來源之回應：data為全史之列({ day, v })；st.respond(data)可改寫回應。
 *
 * @param {Object} st - { data, respond }
 * @returns {Function} 回傳route
 */
let monthlyRoute = (st) => (rq) => {
    if (rq.path !== '/all') {
        return { status: 404, body: 'no' }
    }
    if (st.respond) {
        return st.respond(st.data)
    }
    return { body: { data: st.data } }
}


//genDaily, 合成之全史(各日一列, 值逐筆相異)
let genDaily = (from, to) => daysOf(from, to).map((d) => ({ day: d, v: valOf(d, 0) }))


/**
 * 年單位(相鄰缺年一請求、分頁，merge)：GET <endpoint>q?from=<YYYY>-01-01&to=<YYYY>-12-31&page=<n> 回應 { rows: [{ id, day, v }], next(下一頁或null) }；同一請求涵蓋env.needed內與本單位相鄰之缺年；跨頁以id去重；早於startYear之年為notListed。
 * 分頁之next須為null(終頁)或本頁加1，其他(重複、倒退、缺值、型別不合)回 { kind: 'invalid', code: 'page', request }(不無限請求)。
 * verifyCounts為true時(回應完整之核對之範例)：listUnits先以 GET <endpoint>counts?from=<首年>&to=<末年> 取各年之列數(經env.fetch，標籤'counts'；存於env.shared，同一次呼叫內同來源之各報表共用)，obtain所得之列數與之不符之年(含整年漏回)回 { kind: 'invalid', code: 'incomplete' }、計數缺該年或非非負安全整數者回 { kind: 'invalid', code: 'noCount' }(缺值不當成零；皆不寫)；計數查詢失敗者listUnits回failed(unit為'counts'，帶其request)。
 *
 * @param {Object} o - { startYear, years(列出之年), source='toyy', dir=['yearly', 'mkt'], verifyCounts=false }
 * @returns {Object} 回傳鉤子
 */
let makeYearlyAdapter = (o) => {
    let classify = (body) => {
        let j = parseJson(body)
        if (!j || !Array.isArray(j.rows)) {
            return { kind: 'invalidResponse', retry: true, code: 'json' }
        }
        return { kind: 'ok', result: j }
    }
    let parseYear = (body, key) => {
        let j = parseJson(body)
        if (!Array.isArray(j)) {
            return null
        }
        let ids = new Set()
        for (let x of j) {
            if (typeof x.id !== 'string' || typeof x.day !== 'string' || x.day.slice(0, 4) !== key || !Number.isSafeInteger(x.v) || ids.has(x.id)) {
                return null
            }
            ids.add(x.id)
        }
        return j
    }
    let ser = (rows) => Buffer.from(JSON.stringify([...rows].sort((a, b) => (a.id < b.id ? -1 : 1))), 'utf8')
    let classifyCounts = (body) => {
        let j = parseJson(body)
        if (!j || typeof j.counts !== 'object' || j.counts === null || Array.isArray(j.counts)) {
            return { kind: 'invalidResponse', retry: true, code: 'json' }
        }
        return { kind: 'ok', result: j.counts }
    }
    return defineAdapter({
        source: o.source || 'toyy',
        dir: o.dir || ['yearly', 'mkt'],
        datasets: ['pos'],
        clock: fixedOffsetClock(-300),
        fmt: 'json-rows',
        commit: 'merge',
        keysOf: (p) => p.map((x) => x.id),
        mergeBodies: (oldP, newP) => {
            let m = new Map(oldP.map((x) => [x.id, x]))
            let changed = []
            for (let x of newP) {
                let ov = m.get(x.id)
                if (ov !== undefined && (ov.v !== x.v || ov.day !== x.day)) {
                    changed.push(x.id)
                }
                m.set(x.id, x)
            }
            return { body: ser([...m.values()]), changed }
        },
        listUnits: async (env) => {
            let units = o.years.filter((y) => (env.from === null || y >= env.from.slice(0, 4)) && (env.to === null || y <= env.to.slice(0, 4))).map((y) => ({ key: y }))
            if (o.verifyCounts && units.length > 0) {
                //回應完整之核對(H1, 分頁型): 列單位時以一個計數查詢取各年之列數, 供obtain核對; 同一次呼叫內同來源之各報表共用(env.shared), 不跨呼叫留存
                let ck = `counts:${units[0].key}:${units[units.length - 1].key}`
                let c = env.shared.get(ck)
                if (c === undefined) {
                    let r = await env.fetch({ method: 'GET', url: `${env.endpoint}counts?from=${units[0].key}&to=${units[units.length - 1].key}` }, classifyCounts, { label: 'counts' })
                    c = r.kind === 'ok' ? r.result : { fail: r }
                    env.shared.set(ck, c)
                }
                if (c.fail) {
                    return { units: [], failed: [{ unit: 'counts', kind: c.fail.kind, httpStatus: c.fail.httpStatus, attempts: c.fail.attempts, request: c.fail.request }], pending: 0 }
                }
                env.cache.set('counts', c)
            }
            return { units, failed: [], pending: 0 }
        },
        unitKeyOfDay: (day) => day.slice(0, 4),
        isUnitKey: (k) => /^\d{4}$/.test(k),
        obtain: async (unit, env) => {
            let c = env.cache.get(unit.key)
            if (c === undefined) {
                //本單位起之相鄰缺年(皆在env.needed內)以一請求取得
                let run = [unit.key]
                while (env.needed.includes(String(Number(run[run.length - 1]) + 1))) {
                    run.push(String(Number(run[run.length - 1]) + 1))
                }
                let got = new Map()
                let page = 1
                let fail = null
                while (page !== null) {
                    let url = `${env.endpoint}q?from=${run[0]}-01-01&to=${run[run.length - 1]}-12-31&page=${page}`
                    let r = await env.fetch({ method: 'GET', url }, classify)
                    if (r.kind !== 'ok') {
                        fail = r
                        break
                    }
                    for (let x of r.result.rows) {
                        if (x && typeof x.id === 'string' && !got.has(x.id)) {
                            got.set(x.id, x) //跨頁重複以id去重
                        }
                    }
                    let nx = r.result.next
                    if (nx === null) {
                        page = null
                    }
                    else if (nx === page + 1) {
                        page = nx
                    }
                    else {
                        fail = { kind: 'invalid', code: 'page', request: r.request } //頁序重複、倒退或不合(含缺next): 不當成功亦不無限請求
                        break
                    }
                }
                let counts = env.cache.get('counts')
                for (let y of run) {
                    if (fail !== null) {
                        env.cache.set(y, { fail })
                        continue
                    }
                    let rows = [...got.values()].filter((x) => typeof x.day === 'string' && x.day.slice(0, 4) === y)
                    if (counts !== undefined) {
                        let n = Object.prototype.hasOwnProperty.call(counts, y) ? counts[y] : undefined
                        if (!Number.isSafeInteger(n) || n < 0) {
                            env.cache.set(y, { fail: { kind: 'invalid', code: 'noCount' } }) //計數缺該年或不合: 無從核對, 不當成功(缺值不當成零)
                            continue
                        }
                        if (n !== rows.length) {
                            env.cache.set(y, { fail: { kind: 'invalid', code: 'incomplete' } }) //列數與計數查詢不符(含整年漏回): 回應不完整, 不當成功; 多頁共同判定故不帶request
                            continue
                        }
                    }
                    env.cache.set(y, { rows })
                }
                c = env.cache.get(unit.key)
            }
            if (c.fail) {
                return c.fail
            }
            if (c.rows.length === 0) {
                return { kind: 'empty', result: { year: unit.key } }
            }
            return { kind: 'ok', body: ser(c.rows) }
        },
        classifyEmpty: (unit) => (Number(unit.key) < o.startYear ? 'notListed' : 'unconfirmed'),
        checkStored: (body, head, unit) => {
            if (head.state !== 'data') {
                return { ok: body.length === 0, parsed: null }
            }
            let p = parseYear(body, unit.key)
            return { ok: p !== null && p.length > 0, parsed: p }
        },
        isMissing: (p) => p.length === 0,
        rowsOf: (p, ds, range) => p.filter((x) => inRange(x.day, range)).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : (a.id < b.id ? -1 : 1))).map((x) => ({ ...x })),
    })
}


/**
 * 年單位之假來源之回應：rows為全部之列({ id, day, v })；每頁pageSize列，且每頁重複前一頁之末列(跨頁重複)；dup為false時不重複；dropPage為某頁者該頁回空列(模擬漏頁)；dropYear為某年者查詢不回該年之列(模擬整年漏回；計數照算)；nextOver(page, next)可改寫next(模擬不合之頁序)；/counts回範圍內各年之列數(無列者為0；countsOver可改寫該回應)。
 *
 * @param {Object} st - { rows, pageSize, dup }
 * @returns {Function} 回傳route
 */
let yearlyRoute = (st) => (rq) => {
    if (rq.path === '/counts') {
        if (st.countsOver !== undefined) {
            return st.countsOver
        }
        let counts = {}
        for (let y = Number(rq.query.get('from')); y <= Number(rq.query.get('to')); y++) {
            counts[String(y)] = 0 //範圍內之年皆明示列數(無列者為0)
        }
        for (let x of st.rows) {
            let y = x.day.slice(0, 4)
            if (y >= rq.query.get('from') && y <= rq.query.get('to')) {
                counts[y] = (counts[y] || 0) + 1
            }
        }
        return { body: { counts } }
    }
    if (rq.path !== '/q') {
        return { status: 404, body: 'no' }
    }
    let from = rq.query.get('from')
    let to = rq.query.get('to')
    let page = Number(rq.query.get('page'))
    let all = st.rows.filter((x) => x.day >= from && x.day <= to && x.day.slice(0, 4) !== st.dropYear).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : (a.id < b.id ? -1 : 1)))
    let n = st.pageSize
    let start = (page - 1) * n
    let rows = all.slice(start, start + n)
    if (st.dup !== false && page > 1 && start - 1 < all.length) {
        rows = [all[start - 1], ...rows]
    }
    let next = start + n < all.length ? page + 1 : null
    if (st.dropPage === page) {
        rows = [] //模擬來源漏回一頁(回應不完整)
    }
    if (typeof st.nextOver === 'function') {
        next = st.nextOver(page, next) //模擬不合之頁序
    }
    return { body: { rows, next } }
}


export { valOf, daysOf, monthsOf, genDaily, makeDailyAdapter, dailyRoute, makeMonthlyAdapter, monthlyRoute, makeYearlyAdapter, yearlyRoute }

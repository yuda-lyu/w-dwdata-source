//adapterContract, 鉤子之契約檢查(供使用端之鉤子單元測試; 設計報告§7.6): 鍵之字典序即時間序、取得之本體可過checkStored、keysOf為穩定且不重複之字串鍵、merge之合併後之鍵為新舊之聯集


/**
 * 檢查鉤子之契約，回傳不合之處之陣列(空陣列為皆合)：
 * - days(依時間遞增之日期陣列)：unitKeyOfDay之結果皆經isUnitKey且依日期之序不遞減(鍵之字典序即時間序)。
 * - bodies([{ key, body(Buffer) }]，如obtain或實查夾具所得之本體)：checkStored(body, { state: 'data' }, { key }, new Set())須ok；keysOf須為不重複之字串陣列，且對同一本體再解析一次之結果相同(穩定鍵)。
 * - merges([{ key, oldBody, newBody }]，commit為'merge'者)：mergeBodies之body可過checkStored，其鍵恰為新舊之聯集，changed為兩者皆有之鍵。
 *
 * @param {Object} adapter - defineAdapter之回傳
 * @param {Object} o - { days, bodies, merges }
 * @returns {Array} 回傳不合之處(字串)
 */
let checkAdapterContract = (adapter, o = {}) => {
    let bad = []
    let days = Array.isArray(o.days) ? o.days : []
    let prev = null
    for (let d of days) {
        let k = adapter.unitKeyOfDay(d)
        if (typeof k !== 'string' || adapter.isUnitKey(k) !== true) {
            bad.push(`unitKeyOfDay(${d}) is not a unit key`)
            continue
        }
        if (prev !== null && k < prev) {
            bad.push(`unit keys are not in time order at ${d}`)
        }
        prev = k
    }
    let head = (key) => ({ state: 'data', source: adapter.source, report: adapter.report, unit: key, fmt: adapter.fmt })
    let parse = (key, body) => {
        let ck = adapter.checkStored(body, head(key), { key }, new Set())
        return ck && ck.ok === true ? ck.parsed : undefined
    }
    let keysOk = (ks) => Array.isArray(ks) && ks.every((k) => typeof k === 'string') && new Set(ks).size === ks.length
    for (let b of Array.isArray(o.bodies) ? o.bodies : []) {
        let p1 = parse(b.key, b.body)
        if (p1 === undefined) {
            bad.push(`body of ${b.key} does not pass checkStored`)
            continue
        }
        let k1 = adapter.keysOf(p1)
        let k2 = adapter.keysOf(parse(b.key, Buffer.from(b.body)))
        if (!keysOk(k1)) {
            bad.push(`keysOf of ${b.key} is not an array of unique strings`)
        }
        else if (JSON.stringify(k1) !== JSON.stringify(k2)) {
            bad.push(`keysOf of ${b.key} is not stable`)
        }
    }
    for (let m of Array.isArray(o.merges) ? o.merges : []) {
        if (adapter.commit !== 'merge') {
            bad.push('merges given for a replace adapter')
            break
        }
        let po = parse(m.key, m.oldBody)
        let pn = parse(m.key, m.newBody)
        if (po === undefined || pn === undefined) {
            bad.push(`merge inputs of ${m.key} do not pass checkStored`)
            continue
        }
        let r = adapter.mergeBodies(po, pn)
        let pm = r && Buffer.isBuffer(r.body) ? parse(m.key, r.body) : undefined
        if (pm === undefined) {
            bad.push(`merged body of ${m.key} does not pass checkStored`)
            continue
        }
        let ko = adapter.keysOf(po)
        let kn = adapter.keysOf(pn)
        let km = adapter.keysOf(pm)
        let union = new Set([...ko, ...kn])
        if (km.length !== union.size || !km.every((k) => union.has(k))) {
            bad.push(`merged keys of ${m.key} are not the union of old and new keys`)
        }
        if (!Array.isArray(r.changed) || !r.changed.every((k) => ko.includes(k) && kn.includes(k))) {
            bad.push(`changed of ${m.key} are not keys in both old and new`)
        }
    }
    return bad
}


export { checkAdapterContract }

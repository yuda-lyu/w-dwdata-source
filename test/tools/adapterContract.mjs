//adapterContract, 鉤子之契約檢查(供使用端之鉤子單元測試; 設計報告§7.6): 鍵之字典序即時間序、取得之本體可過checkStored(單位迴圈所用之兩種codes皆驗)、keysOf為穩定且不重複之字串鍵(以單位迴圈實際所用之parsed〔codes為null〕驗; 非空之本體得空鍵者不合)、merge之合併後之鍵為新舊之聯集


/**
 * 檢查鉤子之契約，回傳不合之處之陣列(空陣列為皆合)：
 * - days(依時間遞增之日期陣列)：unitKeyOfDay之結果皆經isUnitKey且依日期之序不遞減(鍵之字典序即時間序)。
 * - bodies([{ key, body(Buffer), allowEmptyKeys(選用) }]，如obtain或實查夾具所得之本體)：checkStored(body, { state: 'data' }, { key }, codes)於codes為null與空Set皆須ok(單位迴圈之第一段以空Set、提交以null)；keysOf以codes為null之parsed驗(單位迴圈之提交即用此parsed)：須為不重複之字串陣列、對同一本體再解析一次之結果相同(穩定鍵)，且本體非空(長度大於0)而得空鍵者不合(除非allowEmptyKeys為true，如該單位確無列)。
 * - merges([{ key, oldBody, newBody, allowEmptyKeys(選用) }]，commit為'merge'者)：以codes為null之parsed呼叫mergeBodies(拋錯者不合)；新、舊與合併後三份本體之keysOf皆須為不重複之字串陣列且非空本體不得空鍵；合併後之body可過checkStored，其鍵恰為新舊之聯集，changed為兩者皆有且不重複之鍵。keysOf拋錯者記為不合。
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
    let parse = (key, body, codes) => {
        let ck = null
        try {
            ck = adapter.checkStored(body, head(key), { key }, codes)
        }
        catch (err) {
            return undefined
        }
        return ck && ck.ok === true ? ck.parsed : undefined
    }
    let THROWS = Symbol('throws')
    let keysOf = (p) => {
        try {
            return adapter.keysOf(p)
        }
        catch (err) {
            return THROWS //拋錯記為不合(不吞成空鍵)
        }
    }
    let keysOk = (ks) => Array.isArray(ks) && ks.every((k) => typeof k === 'string') && new Set(ks).size === ks.length
    for (let b of Array.isArray(o.bodies) ? o.bodies : []) {
        let p1 = parse(b.key, b.body, null)
        if (p1 === undefined) {
            bad.push(`body of ${b.key} does not pass checkStored`)
            continue
        }
        if (parse(b.key, b.body, new Set()) === undefined) {
            bad.push(`body of ${b.key} does not pass checkStored with an empty Set of codes`)
        }
        let k1 = keysOf(p1)
        let k2 = keysOf(parse(b.key, Buffer.from(b.body), null))
        if (k1 === THROWS) {
            bad.push(`keysOf of ${b.key} throws`)
        }
        else if (!keysOk(k1)) {
            bad.push(`keysOf of ${b.key} is not an array of unique strings`)
        }
        else if (JSON.stringify(k1) !== JSON.stringify(k2)) {
            bad.push(`keysOf of ${b.key} is not stable`)
        }
        else if (k1.length === 0 && b.body.length > 0 && b.allowEmptyKeys !== true) {
            bad.push(`keysOf of ${b.key} is empty for a non-empty body`)
        }
    }
    for (let m of Array.isArray(o.merges) ? o.merges : []) {
        if (adapter.commit !== 'merge') {
            bad.push('merges given for a replace adapter')
            break
        }
        let po = parse(m.key, m.oldBody, null)
        let pn = parse(m.key, m.newBody, null)
        if (po === undefined || pn === undefined) {
            bad.push(`merge inputs of ${m.key} do not pass checkStored`)
            continue
        }
        let r = null
        try {
            r = adapter.mergeBodies(po, pn)
        }
        catch (err) {
            bad.push(`mergeBodies of ${m.key} throws`)
            continue
        }
        let pm = r && Buffer.isBuffer(r.body) ? parse(m.key, r.body, null) : undefined
        if (pm === undefined) {
            bad.push(`merged body of ${m.key} does not pass checkStored`)
            continue
        }
        //三份本體皆驗鍵之形狀(不重複之字串、非空本體不得空鍵), 再比對聯集
        let ks = {}
        let okAll = true
        for (let [nm, p, body] of [['old', po, m.oldBody], ['new', pn, m.newBody], ['merged', pm, r.body]]) {
            let k = keysOf(p)
            if (k === THROWS) {
                bad.push(`keysOf of ${nm} body of ${m.key} throws`)
                okAll = false
            }
            else if (!keysOk(k)) {
                bad.push(`keysOf of ${nm} body of ${m.key} is not an array of unique strings`)
                okAll = false
            }
            else if (k.length === 0 && body.length > 0 && m.allowEmptyKeys !== true) {
                bad.push(`keysOf of ${nm} body of ${m.key} is empty for a non-empty body`)
                okAll = false
            }
            ks[nm] = k
        }
        if (!okAll) {
            continue
        }
        let ko = ks.old
        let kn = ks.new
        let km = ks.merged
        let union = new Set([...ko, ...kn])
        if (km.length !== union.size || !km.every((k) => union.has(k))) {
            bad.push(`merged keys of ${m.key} are not the union of old and new keys`)
        }
        if (!Array.isArray(r.changed) || !r.changed.every((k) => ko.includes(k) && kn.includes(k)) || new Set(r.changed).size !== r.changed.length) {
            bad.push(`changed of ${m.key} are not unique keys in both old and new`)
        }
    }
    return bad
}


export { checkAdapterContract }

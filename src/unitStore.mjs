import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import crypto from 'crypto'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import getDiagBriefErr from 'wsemi/src/getDiagBriefErr.mjs'
import fsGetAbsPath from 'wsemi/src/fsGetAbsPath.mjs'
import fsReadJsonCore from 'wsemi/src/fsReadJsonCore.mjs'
import fsWriteBufferAtomic from 'wsemi/src/fsWriteBufferAtomic.mjs'
import fsWriteTextAtomic from 'wsemi/src/fsWriteTextAtomic.mjs'


//unitStore, 單位檔之讀寫與表頭: 每單位兩檔——本體<鍵>.body.gz(來源所定之本體位元組, 以gzip壓縮)與表頭<鍵>.head.json(UTF-8之JSON); 寫入先本體後表頭(表頭為完成之記號), 皆以暫存檔加改名之原子寫入
//表頭之欄位 { v, source, report, unit, state, fmt, endpoint, fetchedAt, size, sha256 }: v為表頭之格式版本(2)、source為來源代號、report為報表(dir以'/'接合)、unit為單位鍵、state為'data'或空回應之記號('unconfirmed'、'notListed'、'closed')、fmt為本體之編碼(來源所定之標籤; 解析器改版不改fmt, 設計報告X3)、endpoint為所用網址之來源加路徑(設計報告X13)、fetchedAt為取得時刻(ISO 8601, UTC)、size與sha256為本體解壓後之位元組數與SHA-256(十六進位小寫; 兩檔提交之配對以此核對, 設計報告X13)


let HEAD_V = 2


//STATES, 表頭之state之合法值
let STATES = ['data', 'unconfirmed', 'notListed', 'closed']


//RE_SHA, SHA-256之十六進位
let RE_SHA = /^[0-9a-f]{64}$/


/**
 * 組資料夾fd內之路徑(內部使用；接於使用端之根目錄之路徑一律經此，不以path.join或path.resolve接)：fd內之'..'於Windows以外不依字面消去，'..'之前為目錄連結者，寫讀即落在作業系統解析所得之資料夾(同使用端以原字串讀寫之處)；於Windows依字面消去(同path.resolve)。
 *
 * @function pathIn
 * @param {String} fd - 資料夾(絕對路徑；Windows之無磁碟代號者如'/a'依目前磁碟)
 * @param {...String} names - 本套件所組或列舉所得之各段名稱；首段不得為純空白
 * @returns {String} 回傳路徑
 */
let pathIn = (fd, ...names) => {
    return fsGetAbsPath(path.join(...names), { cwd: fsGetAbsPath(fd) }) //cwd須為完整路徑, 否則被視為未給而改接於工作目錄
}


/**
 * 單位檔之路徑(內部使用)：<root>/<segs...>/<bucket>/<key>(bucket為null時無此層)。
 *
 * @function unitFiles
 * @param {String} root - 來源之資料夾(絕對路徑)
 * @param {Array} segs - 報表之資料夾段(adapter.dir)
 * @param {String|null} bucket - 分桶(adapter.bucketOf(key))
 * @param {String} key - 單位鍵
 * @returns {Object} 回傳 { fpBody, fpHead }
 */
let unitFiles = (root, segs, bucket, key) => {
    let base = bucket === null ? pathIn(root, ...segs, key) : pathIn(root, ...segs, bucket, key)
    return { fpBody: `${base}.body.gz`, fpHead: `${base}.head.json` }
}


//sha256Of, 本體之SHA-256(十六進位小寫)
let sha256Of = (buf) => {
    return crypto.createHash('sha256').update(buf).digest('hex')
}


/**
 * 驗表頭之形狀(內部使用)：須為一般物件，v為2，source、report、unit、fmt與期望相同(want.endpoint給了者endpoint亦須相同)，state為合法值，endpoint與fetchedAt為非空字串，size為非負安全整數，sha256為64個十六進位小寫字元。
 *
 * @function isHead
 * @param {*} h - 表頭
 * @param {Object} want - { source, report, unit, fmt, endpoint(選用) }
 * @returns {Boolean} 回傳是否合格
 */
let isHead = (h, want) => {
    return isPlainObj(h) &&
        h.v === HEAD_V &&
        h.source === want.source &&
        h.report === want.report &&
        h.unit === want.unit &&
        h.fmt === want.fmt &&
        STATES.includes(h.state) &&
        typeof h.endpoint === 'string' && h.endpoint !== '' &&
        (want.endpoint === undefined || h.endpoint === want.endpoint) &&
        typeof h.fetchedAt === 'string' && h.fetchedAt !== '' &&
        Number.isSafeInteger(h.size) && h.size >= 0 &&
        typeof h.sha256 === 'string' && RE_SHA.test(h.sha256)
}


//gunzip, 非同步解壓(失敗回傳null)
let gunzip = (buf) => {
    return new Promise((resolve) => {
        zlib.gunzip(buf, (err, out) => {
            resolve(err ? null : out)
        })
    })
}


//errCodeOf, 讀檔失敗之代碼: 只取系統與Node之錯誤碼(經wsemi之getDiagBriefErr), 其他一律為'readError'
let errCodeOf = (err) => {
    return getDiagBriefErr(err).errCode ?? 'readError'
}


/**
 * 讀單位檔(內部使用；非同步)：
 * - 兩檔皆不存在者為 { state: 'absent' }。
 * - 檔案存在而無法讀取(ENOENT以外之錯誤，如被占用、無權限)為 { state: 'error', code }：不是壞檔，呼叫端不得據以重抓覆寫。
 * - 其他不合為 { state: 'bad', why, head, body }：只有本體(寫到一半；why為'headMissing')、表頭非JSON(檔首之一個BOM不計)或形狀不合、本體不存在、無法解壓、解壓後之大小或SHA-256與表頭不符、endpoint與期望不同(why為'endpoint'；其餘欄位皆合)。本體可解壓者body為解壓後之Buffer(供呼叫端以checkStored判斷可否作為依鍵提交之基準，不致因壞檔而丟失舊鍵)，否則為null。
 * - 合格者為 { state: 'ok', head, body }。
 * 本函數只驗檔之完整與配對，正文之涵蓋與格式由來源之checkStored驗。
 *
 * @async
 * @function readUnit
 * @param {Object} files - unitFiles之回傳
 * @param {Object} want - { source, report, unit, fmt, endpoint(選用) }
 * @returns {Promise} resolve回傳 { state, why, code, head, body }
 */
let readUnit = async (files, want) => {
    let rj = await fsReadJsonCore(files.fpHead, { fs, useSync: false }) //檔首之BOM移除後解析
    if (rj.state === 'missing') { //不存在(ENOENT; ENOTDIR為路徑中段不是資料夾, 檔不可能存在)
        return readBodyOnly(files)
    }
    if (rj.error && rj.state !== 'corrupt') { //存在而讀不到(被占用、無權限等): 不是壞檔
        return { state: 'error', why: 'headRead', code: errCodeOf(rj.error), head: null, body: null }
    }
    let head = rj.error ? null : rj.success //讀得而不是合法JSON(state為'corrupt')者為null, 以壞檔處理
    let headOk = head !== null && isHead(head, want)
    let staleEndpoint = !headOk && head !== null && want.endpoint !== undefined && isHead(head, { ...want, endpoint: undefined })
    let gz = null
    try {
        gz = await fs.promises.readFile(files.fpBody)
    }
    catch (err) {
        if (err && err.code !== 'ENOENT') {
            return { state: 'error', why: 'bodyRead', code: errCodeOf(err), head: null, body: null }
        }
        return { state: 'bad', why: 'bodyRead', head: null, body: null }
    }
    let body = await gunzip(gz)
    if (body === null) {
        return { state: 'bad', why: 'bodyGzip', head: null, body: null }
    }
    if (!headOk && !staleEndpoint) {
        return { state: 'bad', why: head === null ? 'headJson' : 'head', head: null, body }
    }
    if (body.length !== head.size) {
        return { state: 'bad', why: 'bodySize', head, body }
    }
    if (sha256Of(body) !== head.sha256) {
        return { state: 'bad', why: 'bodyHash', head, body }
    }
    if (staleEndpoint) {
        return { state: 'bad', why: 'endpoint', head, body }
    }
    return { state: 'ok', why: '', head, body }
}


//readBodyOnly, 表頭不存在時: 本體亦不存在為absent; 只有本體(寫到一半)為bad(headMissing; 可解壓者附本體, 原位元組不因被當成不存在而遭覆寫)
let readBodyOnly = async (files) => {
    let gz = null
    try {
        gz = await fs.promises.readFile(files.fpBody)
    }
    catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
            return { state: 'absent', why: '', head: null, body: null }
        }
        return { state: 'error', why: 'bodyRead', code: errCodeOf(err), head: null, body: null }
    }
    return { state: 'bad', why: 'headMissing', head: null, body: await gunzip(gz) }
}


/**
 * 只寫表頭(內部使用；本體未變而表頭之取得時刻須更新時)：head須為makeHead以同一本體所組者(大小與SHA-256不變，兩檔仍配對)。失敗回傳 { error }。
 *
 * @function writeHead
 * @param {Object} files - unitFiles之回傳
 * @param {Object} head - makeHead之回傳
 * @returns {Object} 回傳 { ok: true } 或 { error }
 */
let writeHead = (files, head) => {
    let w = fsWriteTextAtomic(files.fpHead, `${JSON.stringify(head, null, 2)}\n`)
    if (w.error) {
        return { error: codeOfError(w.error) }
    }
    return { ok: true }
}


/**
 * 組表頭(內部使用)：補v、size與sha256。
 *
 * @function makeHead
 * @param {Buffer} body - 本體
 * @param {Object} head - { source, report, unit, state, fmt, endpoint, fetchedAt }
 * @returns {Object} 回傳表頭
 */
let makeHead = (body, head) => {
    return { v: HEAD_V, ...head, size: body.length, sha256: sha256Of(body) }
}


/**
 * 寫單位檔(內部使用)：先寫本體(gzip)再寫表頭，皆為原子寫入；表頭帶本體之SHA-256，表頭寫入失敗時舊表頭與新本體不配對，下次讀取即判為壞檔。失敗回傳 { error: 錯誤碼或固定詞彙 }(不帶路徑)。
 *
 * @function writeUnit
 * @param {Object} files - unitFiles之回傳
 * @param {Buffer} body - 本體
 * @param {Object} head - makeHead之回傳
 * @param {Object} [io] - 寫檔函數 { writeBuffer, writeText }(供測試注入故障；預設wsemi之fsWriteBufferAtomic與fsWriteTextAtomic)
 * @returns {Object} 回傳 { ok: true } 或 { error }
 */
let writeUnit = (files, body, head, io = null) => {
    let wb = io && io.writeBuffer ? io.writeBuffer : fsWriteBufferAtomic
    let wt = io && io.writeText ? io.writeText : fsWriteTextAtomic
    let gz = null
    try {
        gz = zlib.gzipSync(body)
    }
    catch (err) {
        return { error: 'gzip' }
    }
    let w1 = wb(files.fpBody, gz)
    if (w1.error) {
        return { error: codeOfError(w1.error) }
    }
    let w2 = wt(files.fpHead, `${JSON.stringify(head, null, 2)}\n`)
    if (w2.error) {
        return { error: codeOfError(w2.error) }
    }
    return { ok: true }
}


//codeOfError, 寫檔失敗之代碼(錯誤碼或固定詞彙, 不含路徑; V20⑥)
let codeOfError = (e) => {
    try {
        if (e && typeof e.code === 'string') {
            return e.code
        }
    }
    catch (err) {
        //讀取拋錯
    }
    return 'writeError'
}


export { HEAD_V, STATES, pathIn, unitFiles, sha256Of, isHead, readUnit, makeHead, writeUnit, writeHead }

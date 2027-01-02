import assert from 'assert'
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import fsWriteTextAtomic from 'wsemi/src/fsWriteTextAtomic.mjs'
import { unitFiles, readUnit, makeHead, writeUnit, sha256Of } from '../src/unitStore.mjs'


//規格: sgud/rule/rulebook_contract.md 之 SRC-STORE-1(單位檔: 本體gzip＋表頭; 表頭v2帶fmt、endpoint、size、sha256; 先本體後表頭皆原子寫入)、SRC-STORE-2(讀取核對表頭之來源、報表、單位、fmt、endpoint與本體之大小、SHA-256; 不符即壞檔; 設計報告X3、X13)


let fd = path.resolve('./test/_tmp/unit-unitStore')
let want = { source: 'demo', report: 'daily', unit: '2026-01-02', fmt: 'json', endpoint: 'http://127.0.0.1:1/' }
let headOf = (body, over = {}) => makeHead(body, { source: 'demo', report: 'daily', unit: '2026-01-02', state: 'data', fmt: 'json', endpoint: 'http://127.0.0.1:1/', fetchedAt: '2026-01-02T00:00:00.000Z', ...over })


describe('unit-unitStore', function() {

    beforeEach(function() {
        fs.rmSync(fd, { recursive: true, force: true })
    })

    after(function() {
        fs.rmSync(fd, { recursive: true, force: true })
    })

    it('路徑: <root>/<dir...>/<bucket>/<key>; bucket為null時無此層', function() {
        let f1 = unitFiles(fd, ['a', 'b'], '2026', 'k')
        assert.strictEqual(f1.fpHead, path.join(fd, 'a', 'b', '2026', 'k.head.json'))
        assert.strictEqual(f1.fpBody, path.join(fd, 'a', 'b', '2026', 'k.body.gz'))
        let f2 = unitFiles(fd, ['a'], null, 'k')
        assert.strictEqual(f2.fpHead, path.join(fd, 'a', 'k.head.json'))
    })

    it('寫入再讀回: 本體逐位元組相同; 表頭含v2、size、sha256', async function() {
        let files = unitFiles(fd, ['daily'], '2026', '2026-01-02')
        let body = Buffer.from('{"day":"2026-01-02","rows":[]}')
        assert.deepStrictEqual(writeUnit(files, body, headOf(body)), { ok: true })
        let r = await readUnit(files, want)
        assert.strictEqual(r.state, 'ok')
        assert.ok(r.body.equals(body))
        assert.strictEqual(r.head.v, 2)
        assert.strictEqual(r.head.size, body.length)
        assert.strictEqual(r.head.sha256, sha256Of(body))
    })

    it('兩檔皆不存在為absent; 只有本體(寫到一半)為bad(headMissing, 可解壓者附本體, 不當成不存在而遭覆寫; R8)', async function() {
        let files = unitFiles(fd, ['daily'], '2026', '2026-01-02')
        assert.strictEqual((await readUnit(files, want)).state, 'absent')
        fs.mkdirSync(path.dirname(files.fpBody), { recursive: true })
        fs.writeFileSync(files.fpBody, zlib.gzipSync(Buffer.from('x')))
        let r = await readUnit(files, want)
        assert.deepStrictEqual([r.state, r.why, r.body.toString('utf8')], ['bad', 'headMissing', 'x'])
        fs.writeFileSync(files.fpBody, Buffer.from('not gzip'))
        let r2 = await readUnit(files, want)
        assert.deepStrictEqual([r2.state, r2.why, r2.body], ['bad', 'headMissing', null])
    })

    it('路徑中段不是資料夾(ENOTDIR等)為absent', async function() {
        fs.mkdirSync(path.join(fd, 'daily'), { recursive: true })
        fs.writeFileSync(path.join(fd, 'daily', '2026'), 'file in the way')
        let r = await readUnit(unitFiles(fd, ['daily'], '2026', '2026-01-02'), want)
        assert.strictEqual(r.state, 'absent')
    })

    it('表頭寫入失敗(兩檔提交之配對; R2): 舊表頭配新本體即因SHA-256不符判為壞檔', async function() {
        let files = unitFiles(fd, ['daily'], '2026', '2026-01-02')
        let b1 = Buffer.from('{"day":"2026-01-02","rows":[1]}')
        let b2 = Buffer.from('{"day":"2026-01-02","rows":[2]}') //同大小、內容不同
        assert.strictEqual(b1.length, b2.length)
        writeUnit(files, b1, headOf(b1))
        let w = writeUnit(files, b2, headOf(b2), { writeText: () => ({ error: Object.assign(new Error('x'), { code: 'EACCES' }) }) })
        assert.deepStrictEqual(w, { error: 'EACCES' })
        let r = await readUnit(files, want)
        assert.strictEqual(r.state, 'bad')
        assert.strictEqual(r.why, 'bodyHash')
    })

    it('endpoint不同(同主機不同路徑亦然; R39)為壞檔(why為endpoint, 帶本體供守門); fmt不同、來源或單位不同為壞檔(head)', async function() {
        let files = unitFiles(fd, ['daily'], '2026', '2026-01-02')
        let b = Buffer.from('{}')
        writeUnit(files, b, headOf(b))
        let e = await readUnit(files, { ...want, endpoint: 'http://127.0.0.1:1/other/' })
        assert.strictEqual(e.state, 'bad')
        assert.strictEqual(e.why, 'endpoint')
        assert.ok(e.body.equals(b))
        assert.strictEqual((await readUnit(files, { ...want, fmt: 'csv' })).why, 'head')
        assert.strictEqual((await readUnit(files, { ...want, unit: '2026-01-03' })).why, 'head')
        assert.strictEqual((await readUnit(files, { ...want, endpoint: undefined })).state, 'ok') //讀取之入口不核端點
    })

    it('表頭非JSON、本體無法解壓、大小不符皆為壞檔', async function() {
        let files = unitFiles(fd, ['daily'], '2026', '2026-01-02')
        let b = Buffer.from('{"a":1}')
        writeUnit(files, b, headOf(b))
        fs.writeFileSync(files.fpBody, Buffer.from('not gzip'))
        assert.strictEqual((await readUnit(files, want)).why, 'bodyGzip')
        fs.writeFileSync(files.fpBody, zlib.gzipSync(Buffer.from('{"a":12}')))
        assert.strictEqual((await readUnit(files, want)).why, 'bodySize')
        fsWriteTextAtomic(files.fpHead, '{bad')
        assert.strictEqual((await readUnit(files, want)).why, 'headJson')
        let h = headOf(b)
        h.sha256 = 'ABC'
        fsWriteTextAtomic(files.fpHead, JSON.stringify(h))
        assert.strictEqual((await readUnit(files, want)).why, 'head')
    })

    it('檔案存在而無法讀取(表頭之路徑為資料夾)為error(不是壞檔), 帶錯誤碼', async function() {
        let files = unitFiles(fd, ['daily'], '2026', '2026-01-02')
        fs.mkdirSync(files.fpHead, { recursive: true })
        let r = await readUnit(files, want)
        assert.strictEqual(r.state, 'error')
        assert.strictEqual(r.why, 'headRead')
        assert.ok(typeof r.code === 'string' && r.code !== 'ENOENT')
    })

    it('讀本體失敗之代碼只為系統與Node之錯誤碼: 其他字串、非字串、無代碼、非物件之失敗一律為readError', async function() {
        //規格: SRC-STORE-2(代碼不帶出錯誤物件上之任意文字)
        let files = unitFiles(fd, ['daily'], '2026', '2026-01-02')
        let b = Buffer.from('{}')
        writeUnit(files, b, headOf(b))
        let withCode = (code) => Object.assign(new Error('m'), { code })
        let real = fs.promises.readFile
        let codeOf = async (err) => {
            fs.promises.readFile = async (fp, ...a) => {
                if (fp === files.fpBody) {
                    throw err
                }
                return real.call(fs.promises, fp, ...a)
            }
            try {
                let r = await readUnit(files, want)
                assert.deepStrictEqual([r.state, r.why], ['error', 'bodyRead'])
                return r.code
            }
            finally {
                fs.promises.readFile = real
            }
        }
        for (let code of ['EBUSY', 'EACCES', 'EPERM', 'EISDIR', 'EMFILE', 'EIO', 'ERR_FS_FILE_TOO_LARGE']) {
            assert.strictEqual(await codeOf(withCode(code)), code)
        }
        for (let [name, err] of [['含路徑之字串', withCode('C:\\secret\\x')], ['自訂代碼', withCode('E_CUSTOM')], ['空字串', withCode('')], ['數字', withCode(5)], ['無代碼', new Error('m')], ['字串之失敗', 'EBUSY']]) {
            assert.strictEqual(await codeOf(err), 'readError', name)
        }
    })

    it('寫本體失敗回傳錯誤碼(不帶路徑)', function() {
        let files = unitFiles(fd, ['daily'], '2026', '2026-01-02')
        fs.mkdirSync(files.fpBody, { recursive: true }) //本體之路徑為資料夾, 改名必敗
        let b = Buffer.from('{}')
        let w = writeUnit(files, b, headOf(b))
        assert.ok(typeof w.error === 'string' && !w.error.includes(fd))
    })

})

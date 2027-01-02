import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { runSave, runRead, readRun, readerOf, defineAdapter, fixedOffsetClock, RUN_KEYS } from '../src/WDwdataSource.mjs'
import { pathIn, unitFiles } from '../src/unitStore.mjs'
import { resetGates } from './tools/resetGates.mjs'
import * as netGuard from './tools/netGuard.mjs'


//規格: sgud/rule/rulebook_contract.md 之 SRC-PATH-2(接於使用端根目錄之路徑一律經pathIn: 根目錄內之'..'於Windows以外不依字面消去, 寫讀落在作業系統解析同一字串所得之資料夾)
//期望值取自作業系統對同一字串之解析(先以原字串建一資料夾, 再查其實際位置), 不寫死平台; 來源為合成資料且不送請求
//於Windows, 作業系統之介面本身即依字面消去'..', 行為案於Windows以外才分得出改前改後; 各平台另以原始碼盤點之案守住


let fdRoot = path.resolve('./test/_tmp/api-unitsPaths')
let D1 = '2026-01-02'
let sep = path.sep
let nObtain = 0


let adapterOf = (over = {}) => defineAdapter({
    source: 'demo',
    dir: ['daily'],
    datasets: ['rows'],
    clock: fixedOffsetClock(0),
    fmt: 'json',
    commit: 'replace',
    keysOf: (p) => p.ids,
    listUnits: async () => ({ units: [{ key: D1 }], failed: [], pending: 0 }),
    unitKeyOfDay: (d) => d,
    isUnitKey: (k) => /^\d{4}-\d{2}-\d{2}$/.test(k),
    obtain: async (u) => {
        nObtain++
        return { kind: 'ok', body: Buffer.from(JSON.stringify({ day: u.key, ids: ['a', 'b'] })) }
    },
    classifyEmpty: () => 'unconfirmed',
    checkStored: (body, head, unit) => {
        let p = JSON.parse(body.toString('utf8'))
        return { ok: p.day === unit.key, parsed: p }
    },
    isMissing: () => false,
    rowsOf: (p) => p.ids.map((id) => `${p.day}#${id}`),
    ...over,
})


describe('api-unitsPaths', function() {

    //p, 以字面相接(不正規化)之測試資料夾內路徑
    let p = (...names) => [fdRoot, ...names].join(sep)
    let run = readRun(readerOf('w-dwdata-source', 'test', {}, RUN_KEYS), { timeRequestGap: 0, timeRequest: 30000, timeGrace: 0, userAgent: null })
    let save = (root, over) => runSave([{ adapter: adapterOf(over), datasets: ['rows'] }], { root, endpoints: { demo: 'http://demo.example/' }, from: null, to: null, refetchDays: [], refetchRecent: 0, recheckMissing: false, run })
    let read = (root, over) => runRead(adapterOf(over), { root, from: null, to: null, dataset: 'rows', codes: null })

    //realOf, 作業系統解析字串raw所得之資料夾(不存在者先以原字串建立)
    let realOf = (raw) => {
        fs.mkdirSync(raw, { recursive: true })
        return fs.realpathSync.native(raw)
    }

    //clear, 先拆連結再刪除(不經連結遞迴)
    let clear = () => {
        for (let f of ['a/link', 'real/b/demo/daily/2026']) {
            let st = fs.lstatSync(path.join(fdRoot, f), { throwIfNoEntry: false })
            if (st && st.isSymbolicLink()) {
                fs.unlinkSync(path.join(fdRoot, f))
            }
        }
        fs.rmSync(fdRoot, { recursive: true, force: true })
    }

    before(function() {
        netGuard.install()
    })

    after(function() {
        clear()
        assert.deepEqual(netGuard.uninstall(), [])
    })

    beforeEach(function() {
        resetGates()
        clear()
        nObtain = 0
        fs.mkdirSync(path.join(fdRoot, 'real', 'deep'), { recursive: true })
        fs.mkdirSync(path.join(fdRoot, 'a'), { recursive: true })
        fs.symlinkSync(path.join(fdRoot, 'real', 'deep'), path.join(fdRoot, 'a', 'link'), 'junction')
    })

    it('根目錄之..接於目錄連結之後者: 存檔落在作業系統解析同一字串所得之資料夾, 再存視為已存, 以同一字串讀得; 回傳之fd照所給', async function() {
        let root = p('a', 'link', '..', 'data')
        let real = realOf(root)
        let r = await save(root)
        assert.deepEqual([r.status, r.nSaved, r.fd], ['saved', 1, root])
        assert.deepEqual(fs.readdirSync(path.join(real, 'demo', 'daily')).sort(), [`${D1}.body.gz`, `${D1}.head.json`])
        let other = [path.join(fdRoot, 'a', 'data'), path.join(fdRoot, 'real', 'data')].filter((f) => path.relative(real, f) !== '')
        assert.equal(other.length, 1)
        assert.equal(fs.existsSync(other[0]), false, '另一種解讀之資料夾未建立')
        let r2 = await save(root)
        assert.deepEqual([r2.status, r2.nSkipped, nObtain], ['upToDate', 1, 1])
        assert.deepEqual((await read(root)).rows, [`${D1}#a`, `${D1}#b`])
    })

    it('既有之資料夾以不同寫法(經目錄連結與..)給者: 讀到既有之檔而不重取', async function() {
        let root = p('a', 'link', '..', 'old')
        await save(realOf(root))
        assert.equal(nObtain, 1)
        let r = await save(root)
        assert.deepEqual([r.status, r.nSkipped, nObtain], ['upToDate', 1, 1])
    })

    it('互斥之鍵依實際位置: 同一資料夾之兩種寫法依序存檔; ..依字面消去所得而實際不同之資料夾照舊並行', async function() {
        let overlapOf = async (r1, r2) => {
            let cur = 0
            let max = 0
            let listUnits = async () => {
                cur++
                max = Math.max(max, cur)
                for (let i = 0; i < 5; i++) {
                    await new Promise((resolve) => setImmediate(resolve))
                }
                cur--
                return { units: [{ key: D1 }], failed: [], pending: 0 }
            }
            await Promise.all([r1, r2].map((root) => save(root, { listUnits })))
            return max
        }
        let raw = p('a', 'link', '..', 'k')
        let real = realOf(raw)
        let others = [path.join(fdRoot, 'a', 'k'), path.join(fdRoot, 'real', 'k')].filter((f) => path.relative(real, f) !== '')
        assert.equal(others.length, 1)
        assert.equal(await overlapOf(raw, real), 1)
        assert.equal(await overlapOf(raw, others[0]), 2)
    })

    it('讀取之列舉(分桶夾、分桶夾為目錄連結者)亦依作業系統解析之位置; 名為純空白之目錄項略過而不誤讀工作目錄', async function() {
        let bucketOf = (k) => k.slice(0, 4)
        let root = p('a', 'link', '..', 'b')
        let real = realOf(root)
        await save(root, { bucketOf })
        let fdDaily = path.join(real, 'demo', 'daily')
        assert.deepEqual(fs.readdirSync(fdDaily), ['2026'])
        assert.deepEqual((await read(root, { bucketOf })).rows, [`${D1}#a`, `${D1}#b`])
        fs.mkdirSync(path.join(fdDaily, '\u3000'))
        fs.renameSync(path.join(fdDaily, '2026'), path.join(fdRoot, 'store'))
        fs.symlinkSync(path.join(fdRoot, 'store'), path.join(fdDaily, '2026'), 'junction')
        try {
            assert.deepEqual((await read(root, { bucketOf })).rows, [`${D1}#a`, `${D1}#b`])
        }
        finally {
            fs.unlinkSync(path.join(fdDaily, '2026'))
        }
    })

    it('一般之根目錄: 路徑與path.join相同(含結尾分隔); 於Windows, 無磁碟代號之根接目前磁碟而不改接工作目錄', function() {
        for (let fd of [fdRoot, `${fdRoot}${sep}`, p('x y'), p('中文')]) {
            assert.equal(pathIn(fd, 'demo'), path.join(fd, 'demo'))
            assert.equal(pathIn(fd, 'demo', 'daily', '2026'), path.join(fd, 'demo', 'daily', '2026'))
            assert.deepEqual(unitFiles(fd, ['daily'], '2026', D1), { fpHead: path.join(fd, 'daily', '2026', `${D1}.head.json`), fpBody: path.join(fd, 'daily', '2026', `${D1}.body.gz`) })
            assert.equal(unitFiles(fd, ['daily'], null, D1).fpHead, path.join(fd, 'daily', `${D1}.head.json`))
        }
        assert.equal(pathIn('/nodrive', 'demo', 'daily'), path.resolve('/nodrive', 'demo', 'daily'))
        assert.equal(pathIn('/nodrive', 'demo').includes(path.basename(process.cwd())), false)
    })

    it('原始碼之路徑接法: path.join只在pathIn內, path.resolve只在互斥之鍵之後備', function() {
        let sitesOf = (txt) => txt.split('\n').filter((l) => !/^\s*(?:\/\/|\*)/.test(l)).filter((l) => /path\s*\.\s*(?:join|resolve|normalize)\s*\(|path\s*\[/.test(l)).map((l) => l.trim())
        //掃描器自驗: 已知正例須命中, 註解列不計
        assert.equal(sitesOf('let a = path.join(x, y)\nlet b = path . resolve (x)\n//path.join(x)\n * path.join(x)').length, 2)
        let got = []
        let files = fs.readdirSync('./src').filter((f) => f.endsWith('.mjs'))
        assert.ok(files.length >= 9)
        for (let f of files) {
            let txt = fs.readFileSync(`./src/${f}`, 'utf8')
            assert.equal(/import\s*\{[^}]*\}\s*from\s*'(?:node:)?path'/.test(txt), false, `${f}: path以預設匯入使用`)
            got.push(...sitesOf(txt).map((l) => `${f}: ${l.replace(/\s*\/\/.*$/, '')}`))
        }
        assert.deepEqual(got.sort(), [
            'unitStore.mjs: return fsGetAbsPath(path.join(...names), { cwd: fsGetAbsPath(fd) })',
            'units.mjs: let k = r === null ? path.resolve(p) : r',
        ])
    })

})

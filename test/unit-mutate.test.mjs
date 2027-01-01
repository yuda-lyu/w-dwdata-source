import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { syntaxOf, tryMutation } from './tools/mutate.mjs'


//規格: sgud/rule/rulebook_contract.md〈變異驗證(鑑別力)〉(錨點須恰出現1次; 植入後先解析語法, 不合者列為失敗而不計入殺死、不跑測試; 植入之文字照字面; 結束即還原)


let fdRoot = path.resolve('./test/_tmp/unit-mutate')
let SRC = 'let add = (a, b) => {\n    return a + b\n}\n\n\nexport { add }\n'


describe('unit-mutate', function() {
    let root = path.join(fdRoot, 'root')
    let mirror = path.join(fdRoot, 'mirror')
    let fpMirror = path.join(mirror, 'src', 'a.mjs')
    let runs = []

    //suite, 測試執行之替身: 記錄呼叫當時鏡像內之內容
    let suite = (r) => (files, mt) => {
        runs.push({ files, mt, text: fs.readFileSync(fpMirror, 'utf8') })
        return r
    }

    beforeEach(function() {
        runs = []
        fs.rmSync(fdRoot, { recursive: true, force: true })
        for (let d of [root, mirror]) {
            fs.mkdirSync(path.join(d, 'src'), { recursive: true })
            fs.writeFileSync(path.join(d, 'src', 'a.mjs'), SRC)
        }
    })

    after(function() {
        fs.rmSync(fdRoot, { recursive: true, force: true })
    })

    it('植入後有語法錯誤者判為SYNTAX(不是KILLED), 不跑測試, 並還原', function() {
        for (let [anchor, repl] of [['return a + b', 'return a + '], ['let add = (a, b) => {', 'let add = (a, b) => { await a'], ['export { add }', 'let add = 1\n\nexport { add }']]) {
            let r = tryMutation({ id: 'X1', file: 'src/a.mjs', anchor, repl, desc: 'd' }, { root, mirror, runSuite: suite({ code: 1, pass: 3, fail: 2, titles: ['t'] }) })
            assert.equal(r.verdict, 'SYNTAX', repl)
            assert.match(r.why, /SyntaxError/)
            assert.equal(runs.length, 0)
            assert.equal(fs.readFileSync(fpMirror, 'utf8'), SRC)
        }
    })

    it('語法合者跑測試並依結果判定: 有紅者KILLED, 全綠者SURVIVED, 沒有案者UNDECIDED; 植入之文字照字面($&不作替換樣式); 皆還原', function() {
        let m = { id: 'X2', file: 'src/a.mjs', anchor: 'return a + b', repl: 'return a - b //$&', desc: 'd', files: ['test/x.test.mjs'], mochaTimeout: 7 }
        for (let [r0, verdict] of [[{ code: 1, pass: 3, fail: 2, titles: ['t'] }, 'KILLED'], [{ code: 0, pass: 5, fail: 0, titles: [] }, 'SURVIVED'], [{ code: 1, pass: 0, fail: 0, titles: [] }, 'UNDECIDED']]) {
            runs = []
            let r = tryMutation(m, { root, mirror, runSuite: suite(r0) })
            assert.deepEqual([r.verdict, r.pass, r.fail], [verdict, r0.pass, r0.fail])
            assert.deepEqual(runs, [{ files: ['test/x.test.mjs'], mt: 7, text: SRC.replace('a + b', 'a - b //$$&') }])
            assert.equal(fs.readFileSync(fpMirror, 'utf8'), SRC)
        }
    })

    it('錨點不是恰出現1次者判為ANCHOR而不跑測試; runSuite為null者只核對錨點與語法', function() {
        assert.equal(tryMutation({ id: 'X3', file: 'src/a.mjs', anchor: 'add', repl: 'sub', desc: 'd' }, { root, mirror, runSuite: suite({}) }).verdict, 'ANCHOR(2)')
        assert.equal(tryMutation({ id: 'X3', file: 'src/a.mjs', anchor: 'none', repl: 'sub', desc: 'd' }, { root, mirror, runSuite: null }).verdict, 'ANCHOR(0)')
        assert.equal(tryMutation({ id: 'X4', file: 'src/a.mjs', anchor: 'a + b', repl: 'a - b', desc: 'd' }, { root, mirror, runSuite: null }).verdict, 'OK')
        assert.equal(tryMutation({ id: 'X5', file: 'src/a.mjs', anchor: 'a + b', repl: 'a -', desc: 'd' }, { root, mirror, runSuite: null }).verdict, 'SYNTAX')
        assert.equal(runs.length, 0)
        assert.equal(syntaxOf(fpMirror), '')
    })

})

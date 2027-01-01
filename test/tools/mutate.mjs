//mutate, 變異驗證之跑器(開發用工具; 每輪改碼後重跑全部): 於鏡像根(只複製src、test、package.json; 裸名匯入向上解析至套件之node_modules)逐一植入test/tools/mutations.mjs所列之單點變異並跑測試, 統計殺死與存活
//用法(cwd為套件根): node test/tools/mutate.mjs --out ./tmp/<案名> [--check] [id ...]; --check只核對錨點與語法而不跑測試(改碼後先以此找出須更新之項)
//判定: 錨點須恰出現1次(否則ANCHOR, 視為失敗); 植入後先解析語法, 不合者SYNTAX(視為失敗, 不跑測試: 檔案載入不了則凡用到它之測試皆失敗, 該變異並未真正驗到); 通過數+失敗數為0者UNDECIDED; 有失敗或離開碼非0者KILLED; 全綠者SURVIVED. 單案行程逾時30秒、鏡像大小上限200MB(逾即中止); 清單項可帶files(只跑這些測試檔)與mochaTimeout(mocha之單案上限, 預設15000; 變異使等待懸置者縮短, 使其於行程逾時前以失敗收場)
import fs from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import { MUTATIONS } from './mutations.mjs'


let MAX_BYTES = 200 * 1024 * 1024


//copyDir, 遞迴複製(不跟連結; 略過_tmp)
let copyDir = (a, b) => {
    fs.mkdirSync(b, { recursive: true })
    for (let e of fs.readdirSync(a, { withFileTypes: true })) {
        if (e.name === '_tmp') {
            continue
        }
        let pa = path.join(a, e.name)
        let pb = path.join(b, e.name)
        if (e.isSymbolicLink()) {
            throw new Error('link in source')
        }
        if (e.isDirectory()) {
            copyDir(pa, pb)
        }
        else {
            fs.copyFileSync(pa, pb)
        }
    }
}


//sizeOf, 資料夾之總大小
let sizeOf = (d) => {
    if (!fs.existsSync(d)) {
        return 0
    }
    let n = 0
    for (let e of fs.readdirSync(d, { withFileTypes: true })) {
        let p = path.join(d, e.name)
        n += e.isDirectory() ? sizeOf(p) : fs.statSync(p).size
    }
    return n
}


//syntaxOf, 以node --check解析檔案(與執行時同一解析器; 副檔名為.mjs者照ES模組): 合者回傳'', 不合(含逾時)者回傳錯誤之說明
let syntaxOf = (fp) => {
    let r = spawnSync(process.execPath, ['--check', fp], { encoding: 'utf8', timeout: 30000, windowsHide: true })
    if (r.status === 0) {
        return ''
    }
    return (/^\w*Error: .*$/m.exec(r.stderr || '') || ['can not parse'])[0]
}


//tryMutation, 植入一項變異並判定, 結束即還原: root為原始檔之根, mirror為鏡像之根, runSuite(files, mochaTimeout)為跑測試之函數(回傳 { code, pass, fail, titles }; null為只核對錨點與語法, 合者之判定為'OK')
let tryMutation = (m, { root, mirror, runSuite }) => {
    let fp = path.join(mirror, m.file)
    let orig = fs.readFileSync(path.join(root, m.file), 'utf8')
    let crlf = orig.includes('\r\n')
    let a = crlf ? m.anchor.replace(/\n/g, '\r\n') : m.anchor
    let b = crlf ? m.repl.replace(/\n/g, '\r\n') : m.repl
    let n = orig.split(a).length - 1
    if (n !== 1) {
        return { id: m.id, desc: m.desc, verdict: `ANCHOR(${n})` }
    }
    fs.writeFileSync(fp, orig.replace(a, () => b)) //以函數給值: 植入之文字所含之'$&'等不作替換樣式解讀
    try {
        let why = syntaxOf(fp)
        if (why !== '') {
            return { id: m.id, desc: m.desc, verdict: 'SYNTAX', why }
        }
        if (runSuite === null) {
            return { id: m.id, desc: m.desc, verdict: 'OK' }
        }
        let r = runSuite(m.files || null, m.mochaTimeout)
        let verdict = r.pass + r.fail === 0 ? 'UNDECIDED' : (r.fail > 0 || r.code !== 0 ? 'KILLED' : 'SURVIVED')
        return { id: m.id, desc: m.desc, verdict, pass: r.pass, fail: r.fail, titles: r.titles }
    }
    finally {
        fs.writeFileSync(fp, orig)
    }
}


let main = () => {
    let check = process.argv.includes('--check')
    let args = process.argv.slice(2).filter((v) => v !== '--check')
    let oi = args.indexOf('--out')
    if (oi < 0 || !args[oi + 1]) {
        console.log('usage: node test/tools/mutate.mjs --out ./tmp/<case> [--check] [id ...]')
        process.exitCode = 2
        return
    }
    let outDir = path.resolve(args[oi + 1])
    let only = args.filter((v, i) => i !== oi && i !== oi + 1)
    let root = process.cwd()
    let mirror = path.join(outDir, 'mirror')
    let mocha = path.join(root, 'node_modules', 'mocha', 'bin', 'mocha.js')
    let runSuite = (files, mt) => {
        let r = spawnSync(process.execPath, [mocha, '--parallel', ...(files || ['test/*.test.mjs']), '--timeout', String(mt || 15000)], { cwd: mirror, encoding: 'utf8', timeout: 30000, windowsHide: true })
        let out = `${r.stdout || ''}\n${r.stderr || ''}`
        let pass = Number((/(\d+) passing/.exec(out) || [])[1] || 0)
        let fail = Number((/(\d+) failing/.exec(out) || [])[1] || 0)
        let titles = [...out.matchAll(/^\s+\d+\) (.+)$/gm)].map((m) => m[1].trim()).slice(0, 4)
        return { code: r.status, pass, fail, titles }
    }
    fs.rmSync(mirror, { recursive: true, force: true })
    copyDir(path.join(root, 'src'), path.join(mirror, 'src'))
    copyDir(path.join(root, 'test'), path.join(mirror, 'test'))
    fs.copyFileSync(path.join(root, 'package.json'), path.join(mirror, 'package.json'))
    if (!check) {
        let base = runSuite(null)
        console.log(`BASE pass=${base.pass} fail=${base.fail} code=${base.code}`)
        if (base.fail !== 0 || base.pass === 0) {
            console.log('baseline not green; abort')
            process.exitCode = 2
            return
        }
    }
    let good = check ? 'OK' : 'KILLED'
    let res = []
    for (let m of MUTATIONS) {
        if (only.length > 0 && !only.includes(m.id)) {
            continue
        }
        let r = tryMutation(m, { root, mirror, runSuite: check ? null : runSuite })
        res.push(r)
        if (r.titles) {
            console.log(`${m.id} ${r.verdict} pass=${r.pass} fail=${r.fail} ${m.desc} | ${r.titles.join(' || ')}`)
        }
        else if (r.verdict !== 'OK') {
            console.log(`${m.id} ${r.verdict} ${m.desc}${r.why ? ` | ${r.why}` : ''}`)
        }
        if (sizeOf(mirror) > MAX_BYTES) {
            console.log('mirror too large; abort')
            process.exitCode = 1
            break
        }
    }
    let bad = res.filter((x) => x.verdict !== good)
    console.log(`SUMMARY ${good.toLowerCase()}=${res.length - bad.length}/${res.length} other=${bad.map((x) => `${x.id}:${x.verdict}`).join(',')}`)
    if (bad.length > 0) {
        process.exitCode = 1
    }
    fs.writeFileSync(path.join(outDir, 'mutate-result.json'), JSON.stringify(res, null, 2))
    fs.rmSync(mirror, { recursive: true, force: true })
}


if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main() //被匯入者(測試)不執行
}


export { syntaxOf, tryMutation }

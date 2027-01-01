import assert from 'assert'
import fs from 'fs'
import * as api from '../src/WDwdataSource.mjs'


//規格: sgud/rule/rulebook_contract.md 之 SRC-API-1(公開面只匯出設計報告§7.4所列〔另增RUN_KEYS、SAVE_KEYS、showId, 理由見帳本〕; 測試輔助不由入口匯出而在test/tools/; X20)、SRC-API-2(不含任何特定來源之邏輯)


let EXPECTED = [
    //請求層
    'parseRetryAfter', 'createRequester',
    //單位層
    'defineAdapter', 'runSave', 'runDownload', 'runRead', 'fixedOffsetClock',
    //同步
    'createSync',
    //選項(§7.4之15個, 另增RUN_KEYS、SAVE_KEYS、showId)
    'readerOf', 'rejectOpt', 'rejectProxy', 'readRun', 'toEndpoint', 'readEndpoint', 'readEndpoints', 'readFdWrite', 'readFdRead', 'readDay', 'readDayRange', 'readRefetch', 'checkName', 'checkTimes', 'showCode',
    'RUN_KEYS', 'SAVE_KEYS', 'showId',
    //時鐘
    'realTimers',
]


describe('unit-exports', function() {

    it('入口之匯出恰為公開面(測試輔助、resetGates、內部函數不匯出)', function() {
        assert.deepStrictEqual(Object.keys(api).sort(), [...EXPECTED].sort())
        for (let k of ['resetGates', 'acquire', 'block', 'readUnit', 'writeUnit', 'newRun', 'requestOnce', 'classifyHttp']) {
            assert.ok(!(k in api), k)
        }
    })

    it('測試輔助在test/tools/(供使用端深層取用)', function() {
        for (let f of ['fakeTimers.mjs', 'fakeServer.mjs', 'netGuard.mjs', 'resetGates.mjs', 'adapterContract.mjs', 'toyAdapters.mjs']) {
            assert.ok(fs.existsSync(`./test/tools/${f}`), f)
        }
    })

    it('src不含任何特定來源之名稱(證交所、期交所、恐慌貪婪指數、CFTC等; 底層不判斷來源)', function() {
        let files = fs.readdirSync('./src').filter((f) => f.endsWith('.mjs'))
        assert.ok(files.length >= 9, `scanned ${files.length}`)
        let words = /twse|taifex|tpex|alternative\.me|cftc|binance|deribit|yahoo|fear.?greed|證交所|期交所|櫃買/i
        for (let f of files) {
            let txt = fs.readFileSync(`./src/${f}`, 'utf8')
            assert.ok(!words.test(txt), f)
        }
        assert.ok(words.test('twse'), '已知正例須命中(掃描器自驗)')
    })

})

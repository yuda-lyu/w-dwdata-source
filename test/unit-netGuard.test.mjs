import assert from 'assert/strict'
import dns from 'dns'
import net from 'net'
import { createFakeServer } from './tools/fakeServer.mjs'
import * as netGuard from './tools/netGuard.mjs'


//規格: sgud/rule/rulebook.md 之 G-3(測試輔助netGuard: 擋下非本機之連線, 埠以字串給者亦同; uninstall回傳被擋主機之字串陣列並還原)
//位址取文件用網段(192.0.2.0/24)與保留網域(.invalid); 底層之connect另換成只記錄之替身, 守門漏攔時亦不連出


describe('unit-netGuard', function() {

    afterEach(function() {
        netGuard.uninstall()
    })

    //hostsOf, 交到底層connect之主機(引數為(埠, 主機)、選項物件或已正規化之陣列)
    let hostOf = (args) => {
        let a = Array.isArray(args[0]) ? args[0][0] : args[0]
        return typeof a === 'object' && a !== null ? a.host : args[1]
    }

    it('擋下非本機之連線而不交到底層: 埠為數字、字串, 以引數或選項物件給者皆同; uninstall依序回傳主機', function() {
        let real = net.Socket.prototype.connect
        let passed = []
        net.Socket.prototype.connect = function(...args) {
            passed.push(hostOf(args))
            return this
        }
        try {
            netGuard.install()
            let socks = [[81, '192.0.2.1'], ['81', '192.0.2.2'], [{ port: 81, host: '192.0.2.3' }], [{ port: '81', host: '192.0.2.4' }]].map((args) => new net.Socket().on('error', () => {}).connect(...args))
            socks.push(net.connect('81', '192.0.2.5').on('error', () => {}))
            socks.push(new net.Socket().on('error', () => {}).connect('81', '127.0.0.1'))
            assert.deepEqual(passed.filter((h) => h.startsWith('192.')), [], '未交到底層')
            assert.ok(passed.includes('127.0.0.1'), '對照: 本機者照交')
            assert.deepEqual(netGuard.uninstall(), ['192.0.2.1', '192.0.2.2', '192.0.2.3', '192.0.2.4', '192.0.2.5'])
            for (let s of socks) {
                s.destroy()
            }
        }
        finally {
            netGuard.uninstall()
            net.Socket.prototype.connect = real
        }
    })

    it('fetch與DNS查詢亦擋下而以錯誤結束; 本機之連線照常; 還原後不再記錄', async function() {
        let before = [net.Socket.prototype.connect, dns.lookup]
        let s = await createFakeServer(() => ({ body: { ok: 1 } }))
        try {
            netGuard.install()
            await assert.rejects(() => fetch('http://demo.invalid/'))
            await assert.rejects(() => dns.promises.lookup('dns.invalid'))
            assert.deepEqual(await (await fetch(s.base)).json(), { ok: 1 })
            assert.deepEqual(netGuard.uninstall(), ['demo.invalid', 'dns.invalid'])
        }
        finally {
            await s.close()
        }
        assert.ok(net.Socket.prototype.connect === before[0] && dns.lookup === before[1], '已還原')
        assert.deepEqual(netGuard.uninstall(), [], '未安裝者回傳空陣列')
    })

    it('重複install者以最後一次之紀錄為準, 一次uninstall即還原', async function() {
        let before = net.Socket.prototype.connect
        netGuard.install()
        await assert.rejects(() => fetch('http://first.invalid/'))
        netGuard.install()
        await assert.rejects(() => fetch('http://second.invalid/'))
        assert.deepEqual(netGuard.uninstall(), ['second.invalid'])
        assert.ok(net.Socket.prototype.connect === before)
    })

})

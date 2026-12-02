import net from 'net'


//netGuard, 擋下非本機之連線(http、https與Node內建fetch皆經net.Socket.prototype.connect; 檢查在DNS查詢之前): 修前版或變異退回預設網址時亦不連出; install於before, uninstall於after並回傳被擋之主機
let LOCAL = new Set(['127.0.0.1', '::1', 'localhost'])
let connectReal = net.Socket.prototype.connect
let violations = []


let connectGuard = function(...args) {
    let a = Array.isArray(args[0]) ? args[0][0] : args[0]
    let host = null
    if (typeof a === 'object' && a !== null) {
        host = a.path ? null : (a.host || 'localhost')
    }
    else if (typeof a === 'number') {
        host = typeof args[1] === 'string' ? args[1] : 'localhost'
    }
    if (host !== null && !LOCAL.has(host)) {
        violations.push(host)
        process.nextTick(() => this.destroy(new Error('blocked non-local connection')))
        return this
    }
    return connectReal.apply(this, args)
}


let install = () => {
    violations = []
    net.Socket.prototype.connect = connectGuard
}


let uninstall = () => {
    net.Socket.prototype.connect = connectReal
    return violations
}


export { install, uninstall }

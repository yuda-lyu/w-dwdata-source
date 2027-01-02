import installNetGuard from 'w-package-tools/src/installNetGuard.mjs'


//netGuard, 擋下非本機之連線(TCP、UDP與DNS查詢; 由w-package-tools之installNetGuard攔截): 修前版或變異退回預設網址時亦不連出; install於before, uninstall於after並回傳被擋之主機
let guard = null


let install = () => {
    if (guard !== null) {
        guard.restore()
    }
    guard = installNetGuard()
}


let uninstall = () => {
    if (guard === null) {
        return []
    }
    let hosts = guard.take().map((v) => v.host)
    guard.restore()
    guard = null
    return hosts
}


export { install, uninstall }

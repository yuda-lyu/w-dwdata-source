//thenable, 使用端回呼之回傳為Promise(或他種thenable)時之判定與標記(單一擁有者): 必須同步取得結果之回呼(gateKeyOf、classify、classifyStatus、signal.stopped、timers.now、timers.mono)收到者由呼叫處以固定訊息拒絕; 回傳值不影響結果之回呼(取消登記、停止之回呼、timers.timeout、timers.cancel)只標記其拒絕. 可等待之回呼不經本檔, 直接await


let noop = () => {}


/**
 * 判定值是否為thenable(內部使用)：是者標記其拒絕為已處理(不成為未處理之拒絕)並回傳true，其結果不取用。then只讀一次；讀取then拋錯者視為非thenable，呼叫then拋錯者忽略。
 *
 * @function dropThenable
 * @param {*} v - 使用端回呼之回傳
 * @returns {Boolean} 回傳是否為thenable
 */
let dropThenable = (v) => {
    if (v === null || (typeof v !== 'object' && typeof v !== 'function')) {
        return false
    }
    let then = null
    try {
        then = v.then
    }
    catch (err) {
        return false
    }
    if (typeof then !== 'function') {
        return false
    }
    try {
        Reflect.apply(then, v, [noop, noop])
    }
    catch (err) {
        //then之拋錯不外洩
    }
    return true
}


/**
 * 呼叫物件之無參數函數並判定其回傳是否為thenable(內部使用；入口檢測signal.stopped、timers.now、timers.mono)：無此函數或其拋錯者為false(依各呼叫處之既有規則處理)。
 *
 * @function returnsThenable
 * @param {*} o - 物件
 * @param {String} k - 函數名
 * @returns {Boolean} 回傳是否回傳thenable
 */
let returnsThenable = (o, k) => {
    try {
        return dropThenable(o[k]())
    }
    catch (err) {
        return false
    }
}


export { dropThenable, returnsThenable }

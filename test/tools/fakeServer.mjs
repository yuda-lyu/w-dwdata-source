import http from 'http'


/**
 * 本機假伺服器(供本套件與使用端之測試；listen(0)取作業系統配發之埠)：每個請求以route(rq)決定回應，rq為 { method, path, query(URLSearchParams), headers, body(字串) }；route回傳 { status=200, headers={}, body(字串或Buffer或物件→JSON) }、'destroy'(切斷連線)或Promise(扣住回應至其resolve；afterEach呼叫releaseAll放行)。reqs記錄各請求之 { method, path, query(字串) }。
 *
 * @param {Function} route - (rq) => 回應
 * @returns {Promise} resolve回傳 { base(網址，結尾'/'), host, reqs, setRoute(fn), releaseAll(), close() }
 */
let createFakeServer = async (route) => {
    let st = { route, reqs: [], holds: new Set() }
    let server = http.createServer((req, res) => {
        let chunks = []
        req.on('data', (c) => chunks.push(c))
        req.on('end', async () => {
            let u = new URL(req.url, 'http://127.0.0.1')
            let rq = { method: req.method, path: u.pathname, query: u.searchParams, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') }
            st.reqs.push({ method: req.method, path: u.pathname, query: u.search })
            let r = null
            try {
                r = st.route(rq)
                if (r && typeof r.then === 'function') {
                    let hold = { release: null }
                    let p = new Promise((resolve) => {
                        hold.release = resolve
                    })
                    st.holds.add(hold)
                    r = await Promise.race([r, p.then(() => ({ status: 503, body: 'released' }))])
                    st.holds.delete(hold)
                }
            }
            catch (err) {
                r = { status: 500, body: 'route error' }
            }
            if (r === 'destroy') {
                req.socket.destroy()
                return
            }
            r = r || {}
            let body = r.body === undefined ? '' : r.body
            if (!Buffer.isBuffer(body) && typeof body !== 'string') {
                body = JSON.stringify(body)
            }
            res.writeHead(r.status || 200, { 'Content-Type': 'application/json', ...(r.headers || {}) })
            res.end(body)
        })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    let port = server.address().port
    return {
        base: `http://127.0.0.1:${port}/`,
        host: `127.0.0.1:${port}`,
        reqs: st.reqs,
        setRoute: (fn) => {
            st.route = fn
        },
        releaseAll: () => {
            for (let h of st.holds) {
                h.release()
            }
            st.holds.clear()
        },
        close: async () => {
            for (let h of st.holds) {
                h.release()
            }
            server.closeAllConnections()
            await new Promise((resolve) => server.close(resolve))
        },
    }
}


export { createFakeServer }

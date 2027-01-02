# 規則帳本:各使用端之對應

使用端為 w-dwdata 家族之來源型套件.本檔記各使用端以何種鉤子形狀接入、遷移時須注意之事;正式改用於各使用端之實作輪進行,本套件不含其來源之邏輯.

## 形狀與對應(1.0.0)

| 使用端之形狀 | commit | 單位與分桶 | obtain 之要點 | 本套件之契約測試(玩具來源) |
|---|---|---|---|---|
| 日報型(每單位一請求、回應原樣為本體) | `replace` | 日;`bucketOf` 取年 | 每單位 `env.fetch` 一次;空回應交 `classifyEmpty`(休市 `closed`、未上市 `notListed`、未公布 `transient`、已過寬限而不明 `unconfirmed`、窗外 `outOfWindow`);交易日曆等輔助資料:同一次呼叫內跨報表共用放 `env.shared`,跨呼叫之快取放 `env.fdSource` 下由來源自理;輔助請求以 `env.fetch(req, classify, { label })` 帶標籤;月單位之報表以 `isOpen(unit, env, stored)` 之 `stored.fetchedAt` 判「月中取得 ⇒ 月後再取」 | `toyAdapters.mjs` 之 `makeDailyAdapter`;`api-units`〈日單位原樣快照〉 |
| 全史型(一請求取全史再分月) | `merge` | 月;無分桶或取年 | 全史只請求一次並存於 `env.cache`(失敗亦快取;`failed` 各月帶同一 `request`);全史之最早日須涵蓋來源已知之最早日,否則回 `{ kind: 'invalid' }`(不完整之回應不當成功,H1);本體存該月之來源原列;當月 `isOpen`;本輪之已存月與末日以 `env.storedKeys('data')` 與 `env.readStored(key)` 取得(不以 `checkStored` 之 codes 推斷);**要範圍內全部之月皆重取並依鍵核對者,以 settings 之 `refetchRecent: Number.MAX_SAFE_INTEGER`**(不另設選項;採用端回饋 R10,經查無缺陷:`slice(-n)` 於 n 不小於單位數時即全部) | `makeMonthlyAdapter`;`api-units`〈月單位一請求取全史再分月〉;另於任務暫存夾以全史型原型之解析器與實查夾具跑通存讀往返(見 `state.md`) |
| 分頁型(一查詢可跨多年、分頁) | `merge` | 年 | 以 `env.needed` 合併相鄰之缺年為一個查詢範圍;分頁與跨頁去重(依列之穩定鍵)在 obtain 內;市場起始前之年為 `notListed`;跨年公布之開放判斷由來源之 `isOpen` 定;回應完整之核對(H1)以 listUnits 之計數查詢(存 `env.shared`/`env.cache`),obtain 之列數不符回 `{ kind: 'invalid', code: 'incomplete' }`;逐列之內容不合在 obtain 回 `invalid`,classify 只驗形狀(否則一個壞列使用盡重試而停抓同主機之全部報表) | `makeYearlyAdapter`(`verifyCounts`);`api-units`〈年單位相鄰缺年一請求、分頁〉、`api-unitsAdopter`〈R7〉 |
| 只用請求層者 | — | — | `createRequester`(`gateKeyOf` 可設全域鍵;`redirect: 'sameOrigin'`;`classifyStatus` 可依本體判限流或帶 `halt: 'source'`) | `api-request` |

## 1.0.2 對使用端之影響(採用端回饋 R1~R12)

以 1.0.1 為底層之三個使用端(日報型、全史型、分頁型)以本版之包取代其 `node_modules` 後之完整測試(2026-12-03,各複本以其根為工作目錄、本機守門):全史型 71/71、分頁型 77/77 綠;日報型 74/79,5 案皆為下表之預期改變(①×4、②×1),依下表改其測試後 79/79 綠(1.0.1 之基準亦 79/79).外審之修正(下表⑫)後以最終之包重跑:全史型 71/71、分頁型 77/77、日報型(同上之測試調整)79/79,守門皆無違規.下表⑬⑭(主控裁示,併入 1.0.2)後再以最終之包重跑:全史型 71/71、分頁型 77/77、日報型 79/79(無須再改其測試),守門(非本機連線即擋、複本內之模組解析到複本外即擋;每個 worker 皆載入)無違規.

| # | 改變 | 破壞性 | 日報型 | 全史型 | 分頁型 |
|---|---|---|---|---|---|
| ① | `failed` 每筆多 `request` 欄(R12) | 是(逐欄比對 `failed` 之測試) | 測試 4 處逐欄比對加 `request`(請求之失敗為序號,交易日曆等來源自組之失敗為 null);交易日曆之失敗可原樣帶 `env.fetch` 之 `request` | 無須改(全史請求失敗時各月同號) | 無須改 |
| ② | 同一注入之時鐘於多次呼叫共用節制與冷卻(R3) | 是(依賴「每次呼叫各自一份」之測試) | 測試於前段已停抓同主機而後段仍要請求者,先 `resetGates()` 或推進假時鐘;「1.0.1 每次呼叫各自一份」之註解可移除 | 相鄰兩次下載改用真時鐘之權宜可改回注入之時鐘 | 無 |
| ③ | 已存之檔不合格而本輪來源回無資料:不寫記號、`failed` 記 `unrepaired`(R8);只有本體者為壞檔(本體可解析者於來源回有資料時作為基準).1.0.2~1.0.24 只有本體不可解析者如此,可解析者記縮減;晚於 1.0.24 不論可否解析皆記 `unrepaired`(㉑) | 行為改變(status 由 saved 變 failed) | 無須改 | 原「壞檔被記號覆寫、只見 missing」改為 `unrepaired` | 無須改 |
| ④ | `isOpen(unit, env, stored)` 多第三參數(R4);開放中而重取、位元組相同者轉為不開放時只更新表頭 | 否(新增參數) | 「當月與前一月皆開放」之權宜可改為 `stored.fetchedAt` 早於該月結束(與公布)即開放;README 之已知限制可刪 | 可不改 | 跨年公布之年可同法 |
| ⑤ | `env.stored(key)`、`env.storedKeys(state)`、`env.readStored(key)`(R9) | 否 | — | `checkStored` 之 `codes instanceof Set` 分支(記已存月與末日)改用 `env.storedKeys('data')` 與 `env.readStored`;不再依賴 codes 之型別 | — |
| ⑥ | `env.fetch(req, classify, { label })`、`env.shared`(R2) | 否 | 交易日曆之請求帶 `{ label: <月> }`;多報表共用之當月日曆放 `env.shared`(同一次呼叫內只請求一次) | — | 計數查詢可放 `env.shared` |
| ⑦ | `readRun` 之 `timeGrace` 以非負安全整數讀取(R5) | 否(放寬) | — | — | 使用者可給 60 日以上;測試之權宜可改 |
| ⑧ | `checkAdapterContract` 以 codes 為 null 之 parsed 驗 keysOf、非空本體得空鍵者不合(R1) | 契約檢查變嚴 | 另驗之 H2 案可改用契約檢查;確無列之本體以 `allowEmptyKeys` 豁免 | 同 | 同 |
| ⑨ | `test/tools/syncStop.mjs` 之 `stopAtSyncDone(n)`(R11) | 否 | — | 自寫之 `stopAt` 可改用之 | — |
| ⑩ | 文件:逐列檢核在 obtain 回 `invalid`(R6)、計數核對之範例(R7)、全史全部重取之寫法(R10) | 否 | — | `refetchRecent: Number.MAX_SAFE_INTEGER` 之用法即文件之寫法 | 已如此設計 |
| ⑪ | 事件:`unit` 之 state 多 `refreshed`;`halt` 多 `req`、`request` | 否(只比對所需欄位者不受影響) | — | — | — |
| ⑫ | 外審所補(2026-12-03):`env.fetch` 之結果帶 `fetchedAt`,快取之回應以 `obtain` 回 `{ kind: 'ok', body, fetchedAt }` 帶回;`obtain` 之 `invalid` 可帶 `request`;新回應未涵蓋舊鍵者取得時刻不前進;`isOpen` 於整報表讀完後呼叫;完整解析不過之已存資料與雜湊不符之記號亦不被記號覆寫(`unrepaired`);執行參數之負 `timeGrace` 拒收;他份副本之時鐘快照共用 | 否(新增欄位與更保守之保留) | 交易日曆等快取之輔助資料不涉表頭,無須改 | 全史之快取宜帶 `fetchedAt`(處理中跨過月結束者之月中快照不致誤封存);不完整之全史回 `invalid` 時可帶 `request` | 自組之分頁請求失敗,`listUnits.failed` 與 `obtain` 之回傳保留 `request`;計數缺值不當成零 |
| ⑬ | `runDownload` 遇 obtain 之 `{ kind: 'invalid' }` 回 `kind: 'invalid'`(原為 `obtainError`;主控裁示,外審 B#14);回 `{ kind: 'ok' }` 而本體非 Buffer 者回 `invalidBody`(原為 `ok`;與存檔同) | 是(比對下載失敗之 kind 者;依 kind 分派者須補 `invalid` 之分支) | 下載失敗只回 undefined、不看 kind,無須改;其月單位報表之「不送出」(起日晚於迄日等,obtain 回 invalid)於下載亦改報 `invalid` | 下載失敗之紀錄 `kind[…]` 由 `obtainError` 變 `invalid`(逐日不合格之月),無須改碼;測試未比對 kind | 同全史型(計數不符之年為 `invalid`) |
| ⑭ | `runRead` 亦列只有本體之單位(鍵、分桶、範圍皆合者),重讀仍缺表頭即 reject `invalid data file: …`(原為靜默略過;主控裁示,外審 B#15);分桶夾內與單位檔同名之資料夾改為略過(原為 reject `can not read data file`) | 是(行為:原本少列而成功者改為 reject) | 讀取入口於該情形改為 reject(與壞檔同一訊息),無須改碼;其 README 若寫「壞檔即 reject」即已涵蓋 | 同左 | 同左 |

## 第838項對使用端之影響(已存資料之單位而本輪回空之回報、讀取時以連結保存之單位)

以本輪之包取代三個使用端複本之 `node_modules/w-dwdata-source` 後之完整測試(2026-12-03,各複本以其根為工作目錄;守門:複本內之模組解析到複本外即擋、非本機連線即擋,每個 worker 皆載入,違規 0):日報型 84/84、全史型 78/78、分頁型 83/83(取代前之基準同數皆綠).首版曾把 `outOfWindow` 亦納入縮減回報,日報型之「窗外而只缺表頭之月記 unavailable」案轉紅(83/84),判為本項之設計錯誤而改回(見 `rulebook_unit.md` SRC-UNIT-3),非使用端之預期改變.

| # | 改變 | 破壞性 | 日報型 | 全史型 | 分頁型 |
|---|---|---|---|---|---|
| ⑮ | 合格之已存資料之單位而空回應為 `transient` 者(已存之檔不合格者見 ③、㉑):replace 記 `shrunk`(nNew 0)、merge 記 `notInResponse`(舊鍵數),status 為 `anomaly`,不再只計 `nPending`(closed、notListed、unconfirmed 原已如此);`unit` 事件之縮減帶 `kind`(空回應之類別);已存資料之鍵數為 0 者 transient 照舊計 `nPending`;已存本體之 `keysOf` 不合者記 `invalidKeys`(原靜默當成 0 鍵);`outOfWindow` 不變(照舊 `unavailable`) | 行為(該情形之 status 由 upToDate/saved 變 anomaly,nPending 少 1) | 期交所當月已存而回空(transient)者改報 `shrunk`;測試無涉及之案,無須改 | 已以 `classifyEmpty` 依 `er.stored` 改回 `unconfirmed` 之權宜可留(底層亦已回報);權宜另使「只有端點不同之記號」於當月重寫記號,移除前須確認此差異,非必要 | 當年整年自來源消失由「只計 nPending、upToDate」改為 `notInResponse`(第831項需裁示1之B);其 README 之已知限制可刪;以其真實鉤子實測:舊 `upToDate`/nPending 1 → 新 `anomaly`/`notInResponse [['2026', 22]]` |
| ⑯ | `runRead` 對符號連結與目錄連結以 `stat` 跟隨(目標為檔即單位檔、資料夾即分桶夾;目標不存在略過;無法判定者:單位檔交讀取判定〔讀不到以 `can not read data file` reject〕,根層他項於給了 `bucketOf` 之報表以 `can not read data folder` reject、未給者略過) | 行為(原本被略過之連結單位改為讀入;給了 `bucketOf` 之報表,其根層無法判定之連結由靜默略過改為 reject) | 年分桶夾為 junction 者 readData 由 0 列(存檔卻視為已存)改為照常讀取(以其真實鉤子實測 45 列,同原位);其回饋列可結案 | 同左(分桶為年) | 無分桶:報表夾內之連結單位檔照常讀取 |

## 第846項對使用端之影響(日期處理改用 wsemi)

- 公開面與簽章不變(27 個匯出);`wsemi` 之相依下限升為 `^1.9.97`(新函數與 `getTimeBetween` 之起訖相同語意).
- `parseRetryAfter`:年份 0000~0099 之 HTTP 日期由「無效」改為「過去之日期」(0);年份超出 0000~9999 者為無效.實務之回應不含此類年份.
- `test/tools/toyAdapters.mjs`(隨包之玩具來源):無效日或月之輸入回 `[]`(舊版回垃圾值);各使用端未取用此檔.
- 使用端不需改動.

## 晚於 1.0.24 之影響(dw1798;三個使用端之外審所指之共用缺陷)

下表供各使用端之下一輪直接照做;〔碼〕為須改程式,〔測〕為須改測試之期望,〔文〕為須改 README 或 JSDoc,[無]為不須改動.以本版跑三者之 `unit-*`、`api-*` 之結果見表後.

| # | 改變 | 日報型 | 全史型 | 分頁型 |
|---|---|---|---|---|
| ⑰ | 互斥之鍵改為資料夾之實際位置(大小寫〔限 Windows〕、`..`、目錄連結共用一把鎖) | [無] | [無] | [無];其外審所述「大小寫不同之兩個 `fdData` 並行存檔」自此依序 |
| ⑱ | `syncDone` 之回調內 `run()` 立即開新一輪;`stop()` 後舊輪未結束時再 `run()`,舊輪結束後立即開新輪 | 〔文〕README 之 `stop()` 說明(「再 `run()` 即開新輪」)補上:舊輪未結束者於其結束後立即開始,不並行 | 〔文〕同步入口之 JSDoc 補上此二情形 | 同全史型 |
| ⑲ | `attempt` 事件之回調內停止者該次不送出 | [無] | [無];其外審所述「回調內停止仍送出」自此不成立 | [無] |
| ⑳ | `onTrace` 給了而不是函數者於 `debug: true` 時警告 | [無];其 README 所述「無效者警告」自此成立 | [無] | [無] |
| ㉑ | 已存之檔不合格而來源回無資料者一律記 `unrepaired`,不再記縮減 | [無];其 README 與存檔之 JSDoc 所述自此成立.窗外而只缺表頭之月照舊記 `unavailable`(其既有之案不變) | 〔測〕只剩本體之月、表頭損毀之當月而來源回空者(兩案),期望由 `anomaly`/`notInResponse` 改為 `failed`/`unrepaired`;〔文〕README 與存檔之 JSDoc「本體仍可解析者列入 `notInResponse`」一句改為記入 `failed`(`kind: 'unrepaired'`) | 〔文〕README 之 `unrepaired` 說明若限於「本體不可解析」者,改為不論可否解析 |
| ㉒ | 補回表頭而有舊鍵不在新回應者,表頭之 `fetchedAt` 記為 `1970-01-01T00:00:00.000Z`,其後各輪仍重取並回報 | [無](`replace` 之報表缺鍵者不寫) | [無];其每輪皆重取範圍內全部之月,原已每輪回報 | [無];其 `isOpen` 依 `stored.fetchedAt` 與界線比較,此值判為開放,與底層一致 |
| ㉓ | `readEndpoint(rd, def, { exact: true })` 與 `endpointExact: true`(預設不變) | [無] | 〔碼〕網址本身即為整個請求位址:存檔與下載兩個入口之 `readEndpoint` 皆加 `{ exact: true }`,`runSave` 之 settings 與 `runDownload` 之 ctx 皆加 `endpointExact: true`(兩處須一致),自行去除結尾斜線之碼移除;〔測〕預設網址與自訂網址有無結尾斜線各一案;〔文〕寫明照所給使用.使用之網址因此不同者(原表頭記有結尾斜線),既有資料於下一次存檔重取一次,須寫入其 Breaking changes | [無] |
| ㉔ | 資料根目錄拒絕純空白與含純空白路徑段者;讀取之 `fdData` 無效時之警告文字改為 `must be a non-blank string without blank path segments or NUL characters` | 〔測〕釘住該警告全文之一案改為新文字;碼[無](讀寫皆經 `readFdWrite`、`readFdRead` 與 `runSave`、`runRead`) | 〔碼〕讀取入口自行以 `chkPath(fdData, 'fdData')` 檢測者加 `{ nonBlank: true }`;〔測〕純空白與含純空白段各一案 | 同全史型 |
| ㉕ | `timeRetry: 0` 配很大之重試次數不再得 `NaN`;`debug`、`funLog` 晚於業務鍵讀取 | [無] | [無] | [無] |
| ㉖ | 冷卻中而未送出者同鍵至多印一列 | 〔文〕下載之 JSDoc 稱未送出之失敗不印者,改為「同一次執行、同一主機至多印一列」 | [無] | [無] |
| ㉗ | `first`、`last`、讀取範圍之說明(行為不變) | 〔文〕`first`、`last` 寫明只計寫入資料之單位;讀取寫明「只檢核範圍內之單位」 | 同左 | 同左 |
| ㉘ | 不重試、不停抓之回應(既有行為,本版寫明) | [無] | [無] | 〔碼〕以使用者所給之上限(`limit`)查詢而筆數達到上限者,`classify` 由 `{ kind: 'invalidResponse', retry: true, … }` 改為 `{ kind: 'badRequest', code: 'limit' }`(不帶 `retry`、`halt`):只送一次、不停抓整台主機;真正之形狀不合仍為 `invalidResponse` 加 `retry: true`;〔測〕小於市場數之 `limit` 只送一次,同主機之下一請求照送 |

**以本版跑三者之 `unit-*`、`api-*`(2026-12-29;改前版為對照,三者皆全過)**:日報型 89 案中 1 案轉紅(㉔ 之警告文字),全史型 82 案中 2 案轉紅(㉑),分頁型 91 案全過.轉紅之 3 案皆為上表所列之刻意改變,依〔測〕改期望即可,不是缺陷.

## 晚於 1.0.25 之影響(sn1902)

標記同上表.三個使用端之鉤子(除原即非同步之 `listUnits`、`obtain`)、`classify`、`classifyStatus` 皆為同步函數,且只經匯出之公開面取用,故回呼一項皆[無].

| # | 改變 | 日報型 | 全史型 | 分頁型 |
|---|---|---|---|---|
| ㉙ | `opt.fdData` 含 Windows 保留名或以點、空白結尾之段者,存檔於建夾與連網之前拒絕(限 Windows) | 碼[無](經 `readFdWrite`);〔文〕README 與存檔之 JSDoc 之 `fdData` 補此規則;〔測〕加一案:拒絕且 0 請求 | 同左 | 同左 |
| ㉚ | 鉤子給成 `async` 者等待其結果;須同步之回呼(`gateKeyOf`、`classify`、`classifyStatus`、`signal.stopped`、`timers.now`、`timers.mono`)給成 `async` 者拒絕 | [無] | [無];由使用者注入 `timers` 者依底層之訊息拒絕 | [無] |
| ㉛ | `checkName` 拒絕只含全形空白之名稱,半形空白者之訊息改為 `invalid name: must be a non-blank string` | [無](測試釘住訊息全文者為空字串與非字串,兩者之訊息不變) | [無](只驗訊息之起首) | [無](同左) |
| ㉜ | `rejectProxy` 於 `opt` 無效時拋錯 | [無](皆先呼叫 `rejectOpt`,訊息相同) | [無] | [無] |
| ㉝ | `opt.refetchDays` 之元素為存取器者拒絕 | [無](一般之陣列不受影響) | [無](不讀此鍵) | 同日報型 |
| ㉞ | 帶帳密之網址不送出 | [無](端點之帳密原由 `readEndpoint` 拒絕,請求之網址由端點組成) | [無] | [無] |
| ㉟ | 表頭帶 BOM 者可讀;`dayOf` 只收年份 0000~9999 內之時刻;工廠設定之讀取拋錯為固定訊息 | [無](`dayOf` 前已驗為有限數) | [無](以現在之時刻呼叫) | [無](`clock` 為自有實作) |

**以本版跑三者之 `unit-*`、`api-*`(2026-12-29;改前版為對照)**:日報型 88 過 1 敗,全史型 80 過 2 敗,分頁型 91 案全過,三者之通過與失敗之案及其訊息皆與改前版相同.3 個失敗之案即上一節 ㉔、㉑ 所列而尚未跟改者,與本節之改變無關.

## 晚於 1.0.26 之影響(fh1951)

標記同上表.依三個使用端之原始碼核對(唯讀搜尋 `dayOf(`、`missing`、`outOfWindow`、`onStop(`、`onTrace`),未以本版跑其測試.

| # | 改變 | 日報型 | 全史型 | 分頁型 |
|---|---|---|---|---|
| ㊱ | 已存資料而資料集無列之單位,本輪回空而為 `outOfWindow`,或已存為 0 鍵而為 `transient` 者,亦記入 `missing` | 碼[無];已存而個股表無列之日,重取時來源回窗外者,該輪之 `missing` 自此與略過該日之輪相同 | [無](不回報缺列) | [無](當年回空為 `transient`,已存之年有鍵者原即記入) |
| ㊲ | `fixedOffsetClock(…).dayOf` 對不是數值者(`null`、布林、`BigInt` 等)一律拋固定訊息 | [無](皆以現在之時刻或已驗之數呼叫) | [無](同左) | [無](`clock` 為自有實作) |
| ㊳ | `runSave`、`runDownload` 之設定讀取拋錯者,訊息指明該鍵 | [無](設定皆為自組之一般物件) | [無] | [無] |
| ㊴ | 停止後才以 `onStop` 登記之回呼同步拋錯者不影響該輪 | [無](不自行登記) | [無] | [無] |
| ㊵ | 〔文件〕傳入 `signal` 者,觀察回調以 `signal.onTrace` 為準 | [無](`createSync` 與執行參數兩處皆已給) | [無](同左) | [無](同左) |

## 晚於 1.0.27 之影響(ds1788)

標記同上表.

| # | 改變 | 日報型 | 全史型 | 分頁型 |
|---|---|---|---|---|
| ㊶ | `opt.fdData` 之最末段含控制字元或 `<>:"|?*` 者(Windows),或含孤立之代理碼元者,於入口以 `opt.fdData` 之名稱拒絕 | 碼[無](經 `readFdWrite`);〔文〕README 原載「最末段由底層拒絕而訊息為 `settings.root`、同步任務於各輪回報 `error`」須更正 | 碼[無];〔文〕同左;〔測〕釘住該訊息者改用新字串 | 碼[無](經 `readFdWrite`) |
| ㊷ | `runSave` 之 `settings`、`runRead` 之 `ctx` 可給 `rootName` | 選配:讀取之入口給 `rootName: 'fdData'`、存檔給 `rootName: 'opt.fdData'`,底層之訊息即為使用端之參數名 | 同左 | 同左 |
| ㊸ | 跟隨同源轉址不等待原本體之取消 | [無](不跟隨轉址) | [無](不跟隨轉址) | [無](不跟隨轉址) |

## 晚於 1.0.28 之影響

標記同上表.三者以本版之原始碼各跑其全套,轉紅而與本版有關者只有 ㊹ 所列全史型之一案.

| # | 改變 | 日報型 | 全史型 | 分頁型 |
|---|---|---|---|---|
| ㊹ | `gate` 事件只在該次曾等待(已送出 `wait`)時送出(SRC-REQ-8) | 碼[無] | 碼[無];〔測〕「於 `gate` 事件之回調內停止」一格以第一次送出取得該事件,第一次送出未曾等待故不再有,改為使該次須等待(如先送出一次,或同鍵已有在冷卻者) | 碼[無] |
| ㊺ | `result`、`retry` 事件多 `code`(SRC-REQ-8) | 碼[無] | 碼[無] | 碼[無] |
| ㊻ | 資料根目錄內之 `..` 於 Windows 以外不依字面消去(SRC-PATH-2) | 碼[無](根目錄照原字串交給底層) | 〔碼〕入口以 `path.resolve` 先行接合根目錄與資料集名者,`..` 於該處即已依字面消去;改用 wsemi `fsGetAbsPath(<資料集名>, { cwd: <根目錄> })` 才與底層一致 | 同左 |
| ㊼ | 讀檔失敗之代碼只為系統與 Node 之錯誤碼,其餘為 `readError`(SRC-STORE-2) | 碼[無] | 碼[無] | 碼[無] |
| ㊽ | `test/tools/netGuard.mjs` 須有 w-package-tools(1.1.51 起)為開發依賴(G-3) | 碼[無](已有);匯入與回傳之形狀不變 | 同左 | 同左 |
| ㊾ | `settings.kinds`、`halt: 'none'`(SRC-REQ-13、14) | 選配;經 `env.fetch` 取得者,底層之分類不含自訂名,故只供直接呼叫 `createRequester` 者使用 | 同左 | 同左 |

只用請求端(直接呼叫 `createRequester`)之使用端:以逐鍵比對事件之測試須補 `code`;自行略過等待不足 1 毫秒之 `gate` 者可移除該段;原以內建分類借名表示來源特有狀態(如維護中)者,可改以 `settings.kinds` 宣告.

## 自骨架遷移(第一個採用者之 `src/core/`)

- 節制之選項名 `timeInterval` → `timeRequestGap`;各執行參數之預設改由來源以 `readRun(rd, defaults)` 給.
- `opt.proxy` 給了即拒(`rejectProxy`);進度紀錄與同步之錯誤不含資料名稱(`createSync` 之 `label` 只收代號).
- 鉤子:`report` → `dir`(段陣列)與 `bucketOf`;`buildRequest`、`classifyBody` → 單一之 `obtain(unit, env)`(內以 `env.fetch(req, classify)`);`measure` → `keysOf`(依鍵提交);`listUnits` 回之單位不再帶 `parts`;`rowsOf` 多一個 `range` 參數(下載與讀取之逐列裁切由來源做);時區改 `clock`(`fixedOffsetClock(480)`).
- 表頭 v1 → v2(加 `fmt`、`endpoint`、`sha256`,`origin` 改 `endpoint`):舊檔一律視為壞檔重抓;骨架未發布,無既有資料之遷移問題.
- 結果物件:`shrunk` 之欄位改為 `{ nOld, nNew, nLost }`(鍵數);新增 `added`、`changed`、`notInResponse`、`nUnchanged`、`haltedKeys` 與 `status: 'anomaly'`;`haltedSources` 保留.
- 既有家族套件(其他來源型)之遷移另排;不可由來源重建之舊檔,先離線轉換、驗證後再切換,不得先刪.

# 規則帳本:底層之契約(公開面、單位檔、鉤子、回呼、路徑、選項)

每條:規則 → 站點(程式之單一擁有者) → 測試(檔與案名之關鍵字) → 盤點指令.出處標設計報告之條號(X1~X20、R1~R41)與缺陷編號(G1、G2、G3、G13、H1).

本檔於 2026-12-30 續拆為 `rulebook_contract.md`(本檔)、`rulebook_request.md`、`rulebook_unit.md`(只搬移,標題與內容不變);各條所在之檔見 `rulebook.md` 之索引,或以條號 Grep 本資料夾.

## SRC-API 公開面

- **SRC-API-1 入口只匯出公開面**(X20):`src/WDwdataSource.mjs` 之具名匯出恰為——請求層 `parseRetryAfter`、`createRequester`;單位層 `defineAdapter`、`runSave`、`runDownload`、`runRead`、`fixedOffsetClock`;同步 `createSync`;選項 `readerOf`、`rejectOpt`、`rejectProxy`、`readRun`、`toEndpoint`、`readEndpoint`、`readEndpoints`、`readFdWrite`、`readFdRead`、`readDay`、`readDayRange`、`readRefetch`、`checkName`、`checkTimes`、`showCode`;時鐘 `realTimers`;**另增** `RUN_KEYS`、`SAVE_KEYS`(各入口之 `readerOf` 預讀鍵之單一來源,原則 4)與 `showId`(V20 ⑦ 之代號紀錄).`resetGates`、內部函數不匯出.測試:`unit-exports`.盤點:`node --input-type=module -e "import * as m from './src/WDwdataSource.mjs'; console.log(Object.keys(m).sort().join())"`.
- **SRC-API-2 不含特定來源之邏輯**:見 `rulebook.md` G-1.

## SRC-STORE 單位檔(`src/unitStore.mjs`)

- **SRC-STORE-1 兩檔提交**:`<root>/<source>/<dir...>/<bucket?>/<key>.body.gz`(本體 gzip)與 `.head.json`;先本體後表頭,皆原子寫入(wsemi `fsWriteBufferAtomic`、`fsWriteTextAtomic`).表頭 v2:`{ v, source, report, unit, state, fmt, endpoint, fetchedAt, size, sha256 }`.測試:`unit-unitStore`.
- **SRC-STORE-2 讀取之核對**(X3、X13):來源、報表、單位、`fmt`(只表本體之編碼)、`endpoint`(存檔之入口核對;讀取之入口不核)、大小、SHA-256 任一不符即壞檔(`bad`;本體可解壓者附本體,why 為 `endpoint`、`bodySize`、`bodyHash` 等);兩檔皆不存在(含路徑中段不是資料夾,`ENOTDIR`)為不存在;**只有本體者為壞檔 `headMissing`**(可解壓者附本體;原載「只有本體者為不存在」→ 改為,2026-12-03,採用端回饋 R8:不存在之判定會使原位元組被記號覆寫);檔案存在而無法讀取(被占用、無權限)為 `error`(不是壞檔).表頭以 wsemi `fsReadJsonCore`(注入 `fs`,非同步)讀取,三種狀態依其 `state` 分:`missing` 為不存在、`corrupt` 為壞檔(`headJson`)、`unreadable` 為 `error`(帶原錯誤碼);檔首一個 BOM 移除後解析(晚於 1.0.25;原自寫讀檔加解析,帶 BOM 者判壞檔).表頭寫失敗時舊表頭配新本體即因雜湊不符被重抓(R2).本體未變而只須更新取得時刻者以 `writeHead` 只寫表頭(大小與 SHA-256 不變).測試:`unit-unitStore`〈表頭寫入失敗〉〈endpoint不同〉〈只有本體〉〈路徑中段不是資料夾〉、`api-units`〈X13〉、`api-inputs`〈表頭之讀取〉三案.

## SRC-ADP 鉤子(`src/adapter.mjs`)

- **SRC-ADP-1 `defineAdapter` 只收 21 個鉤子**(原則 1):`source`、`dir`、`bucketOf`、`datasets`、`clock`、`fmt`、`commit`、`keysOf`、`listUnits`、`unitKeyOfDay`、`isUnitKey`、`isOpen`、`obtain`、`classifyEmpty`、`checkStored`、`isMissing`、`rowsOf`、`mergeBodies`、`redirect`、`gateKeyOf`、`classifyStatus`.預設:`bucketOf`(null)、`fmt`(`'raw'`)、`isOpen`(false)、`redirect`(`'none'`)、`gateKeyOf`(主機)、`classifyStatus`(無).`mergeBodies` 於 `commit: 'merge'` 必給、`'replace'` 不得給.未列之鍵、存取器、形狀不合即同步拋固定訊息;選填者為 null 視為未給(SRC-REQ-10).迴圈只收經 `defineAdapter` 者(WeakSet).測試:`unit-adapter`.
- **SRC-ADP-2 時區**(X1):`clock = { dayOf, midnightOf }`;`fixedOffsetClock(offsetMin)`(-840~840).日光節約之時區由來源自算.`midnightOf` 之日期有效性用 wsemi 之 `isday`(無效為 NaN),毫秒↔日期之換算用 wsemi 之 `date2dayTZ`、`timeTZ2ms`(時差併入毫秒後以 UTC 換算;見 `rulebook.md` G-5);`dayOf` 之時刻不是有限數或年份超出 0000~9999 者拋 `invalid ms: must be a number of milliseconds within the years 0000 to 9999`(晚於 1.0.25;原範圍外者回傳不完整之字串).**先判為有限數值才平移**(晚於 1.0.26,fh1951):先相加者,`null` 與布林成為數值而得出日期,`BigInt` 拋引擎之錯誤.同形之時刻參數逐處核對,無他處須改:`parseRetryAfter` 之 `now` 先判型別,`midnightOf` 先以 `isday` 判,`obtain` 之 `fetchedAt` 以 `Number.isSafeInteger` 判,節制與冷卻之毫秒取自已檢測之設定與已判為有限數之 `Retry-After`;`timers.now`、`mono` 之回傳為注入者之責(只驗不是 thenable).測試:`unit-adapter`〈fixedOffsetClock〉〈fixedOffsetClock之邊界〉、`api-inputs`〈固定時差之時鐘〉二案.
- **SRC-ADP-3 鉤子之契約檢查**(§7.6、R37):`test/tools/adapterContract.mjs` 之 `checkAdapterContract`(鍵之字典序即時間序、本體於 codes 為 null 與空 Set 皆可過 checkStored、**keysOf 以單位迴圈實際所用之 parsed〔codes 為 null〕驗**,須為穩定不重複之字串且非空本體不得得空鍵〔`allowEmptyKeys` 可豁免〕、merge 之新舊與合併後三份本體皆驗同一鍵之形狀再比對聯集、`changed` 須不重複;`keysOf`、`mergeBodies` 拋錯記為不合(不吞成空鍵);1.0.2 起,採用端回饋 R1;merges 之形狀與拋錯為外審 B#16,2026-12-03).測試:`unit-adapter`〈鉤子之契約檢查〉(含三個負對照)、〈R1〉2 案(含不穩定之鍵、拋錯、合併後重複之鍵).
- **SRC-ADP-4 `isOpen(unit, env, stored)` 與 `classifyEmpty(unit, emptyResult, now)`**(1.0.2,採用端回饋 R4):`stored` 為本輪讀到之該單位之已存狀態 `{ state, fetchedAt }`,鉤子可據以表達「已存本體取得於單位結束前 ⇒ 仍開放」;以第三參數為準(重取後以新取得時刻重判時,`env.stored(該單位)` 亦為新狀態,兩種讀法一致);`isOpen` 於整報表之已存狀態讀完後才呼叫(`env.stored` 可查任一單位,不依單位之序;外審 B#7、B#10);`classifyEmpty` 之 `now` 為注入時鐘之現在(毫秒).測試:`api-unitsAdopter`〈R4〉〈isOpen以env.stored判斷者〉〈R9: env.stored之各狀態〉.

## SRC-CB 使用端回呼之同步與非同步(晚於 1.0.25;`src/thenable.mjs`、`src/timers.mjs`、`src/request.mjs`、`src/units.mjs`)

原則:使用端給成 `async` 之回呼,其 Promise 不得被當成一般值,其拒絕不得成為未處理之拒絕.各回呼須恰屬下列一類;新增回呼時先歸類,並同步更新 README〈回呼之同步與非同步〉之表.

- **SRC-CB-1 可等待者一律 `await`**:鉤子之 `bucketOf`、`clock.dayOf`、`keysOf`、`unitKeyOfDay`、`isUnitKey`、`isOpen`、`classifyEmpty`、`checkStored`、`isMissing`、`rowsOf`、`mergeBodies`(呼叫處皆在非同步流程內,等待不改變各單位之次序),拒絕同拋錯;`listUnits`、`obtain`、`runRound` 原即等待.站點全集:`src/units.mjs` 內全部 `adapter.<鉤子>(` 之呼叫(`gateKeyOf` 除外,見下條).盤點:`git grep -nE "adapter\.(clock\.)?[a-zA-Z]+\(" -- src/units.mjs`(每列皆須帶 `await`;`runFetch` 之 `keyOfUrl(adapter.gateKeyOf, …)` 不在其內).測試:`api-callbacks`〈可等待之鉤子〉.
- **SRC-CB-2 須同步者收到 thenable 即拒**:`gateKeyOf`(同鍵依呼叫次序排隊;`invalidRequest`、code `'gateKeyOf'`)、`classify` 與 `classifyStatus`(自放開許可至設定停抓之間不得讓出,否則同鍵排隊中之請求先送出;`unknownFormat`、code `'classifyAsync'`、`'classifyStatusAsync'`,不重試)、`signal.stopped`(每次送出前立即判定;`runSave`、`runDownload` 於連網與建夾前 reject,請求端回 `invalidRequest`、code `'signal'`;入口之後才回傳 thenable 者視為已停止)、`timers.now` 與 `timers.mono`(`takeTimers` 取快照時各呼叫一次,同步拋).單一擁有者:`keyOfUrl`、`classOf`、`isAsyncSignal` 與 `isStopped`、`takeTimers`.測試:`api-callbacks`〈必須同步之回呼〉.
- **SRC-CB-3 回傳不影響結果者只標記拒絕**:`timers.timeout`(回傳原樣交回 `cancel`,不解讀)、`timers.cancel`、取消登記之函數(`signal.onStop` 回傳 Promise 者等待其結果為該函數)、以 `onStop` 登記之回呼;`onTrace`、`settings.log`、`opt.funLog` 由 wsemi 之 `getTrace`、`callLog` 與 `getOptReader` 處理.`clock.midnightOf`、`timers.sleep` 底層不呼叫.測試:`api-callbacks`〈回傳值不影響結果之回呼〉.
- **SRC-CB-4 thenable 之判定**:單一擁有者 `src/thenable.mjs` 之 `dropThenable`——具 `then` 函數者(不限原生 Promise),`then` 只讀一次,以空函數接住其拒絕;讀取 `then` 拋錯者視為非 thenable.可等待者直接 `await`,不經此檔.測試:`api-callbacks`〈thenable之then只讀一次〉〈非原生之thenable〉.
- 測試輔助 `test/tools/adapterContract.mjs` 之 `checkAdapterContract` 同步呼叫鉤子,只供同步之鉤子使用.

## SRC-PATH 寫入目標之路徑(晚於 1.0.25)

- **SRC-PATH-1 由呼叫端給而用於組寫入路徑之值,於建夾與取得之前檢測**(`opt.fdData`、`settings.root`、`name` 並先於連網;分桶名須待 `listUnits` 列出單位後才得知,故只先於取得該單位與寫檔,`listUnits` 本身所送之請求在其前):Windows 保留名(`con`、`nul`、`com1` 等)或以點、空白結尾之段,寫檔函數必拒,原先完成下載才以 `saveError` 失敗.站點全集——`opt.fdData`(`readFdWrite`,`rd.strictPath` 之 `nonBlank`、`winName`)、`settings.root`(`chkRoot`,`winName` 為 true)、分桶名(`bucketOf` 之回傳;組出單位檔路徑後以 `chkPath` 之 `winName` 檢測,不合者 `invalidUnit`)、`name`(`checkName`,`segment` 已含此規則).**已套而不須改**:`source`、`dir`、`datasets`(`defineAdapter` 只收代號)、單位鍵(樣式限定,且檔名另帶 `.body.gz`、`.head.json`,`CON`、`x.` 皆可存).**刻意不套**:只供讀取之路徑(`readFdRead`、`ctx.root`).`winName` 由 wsemi 於 Windows 判定,其他平台照收.測試:`api-inputs`〈寫入目標之路徑〉四案(其中二案限 Windows).

## SRC-OPT 選項(`src/opts.mjs`;dspec〈輸入參數之檢測機制〉之家族單一實作)

- **SRC-OPT-1 `readerOf(pkg, fn, opt, keys)`**:wsemi `getOptReader` 之快照(V11);**`debug`、`funLog` 不論在 `keys` 之何處,皆晚於其他鍵讀取**(晚於 1.0.24;`readerOf` 自預讀之鍵除去二者,由 `getOptReader` 於其後讀;`funLog` 只在 `debug` 為 true 時讀);pkg、fn 為程式常數,不合即拋.測試:`unit-opts`〈readerOf: debug晚於keys之全部鍵讀取〉.
- **SRC-OPT-2 `rejectOpt`**(V4 丙):有嚴格鍵之入口拒非一般物件之 opt(即 wsemi 之 `rd.assertOpt`).
- **SRC-OPT-3 `rejectProxy`**(§11 第 655 行「是否連網」;X19;原則 4):`opt.proxy` 給了(含假值、讀取拋錯)即拒,undefined、null 視為未給;以 `rd.strict` 實作,opt 本身無效者拋同 `rejectOpt` 之訊息(晚於 1.0.25;原靜默返回).
- **SRC-OPT-4 `readRun(rd, defaults)`**(K3、K4、V5;X9):`timeRequestGap`、`timeRequest`、`timeGrace`、`userAgent`(null 為不送)之預設由來源給,`timeSyncInterval` 預設有給才讀;`retryTimes` 3、`timeRetry` 1000、`timeRetryMax` 60000、`netFailTimes` 3、`useShowLog` false 為底層之預設;無效改用預設、`opt.debug` 時經 `funLog` 警告(不帶值);`onTrace` 給了而不是函數者亦警告(晚於 1.0.24;仍視為未給).`timeGrace` 以非負安全整數讀取(dspec §3.2 N2 之範圍子型、K6;不是計時器之延遲,只與時刻相加比較;原載以計時器之上限約 24.8 日讀取 → 改,2026-12-03,採用端回饋 R5).
- **SRC-OPT-5 下載來源**(嚴格鍵):`toEndpoint`(檢查之值即使用之值)、`readEndpoint`(單一來源)、`readEndpoints`(多來源;鍵限已知之來源代號,存取器不讀).預設一律補結尾斜線;**`settings.exact`**(晚於 1.0.24;三函數之末參數 `{ exact: true }`,程式常數)為 true 者有無結尾斜線皆照所給,供網址本身即為整個請求位址、其後只接查詢字串之來源(只有主機之網址依 URL 之定義路徑為 `/`);無效值之拒絕規則不變.其後交 `runSave`、`runDownload` 者須另給 `endpointExact: true`,否則於該處補上.表頭之 `endpoint` 為使用之值,改用 exact 而使用之網址因此不同者,舊檔視為端點不同而重取一次.測試:`unit-opts`〈exact為true者〉、`api-unitsSettings`〈endpointExact為true者〉.
- **SRC-OPT-6 路徑**:`readFdWrite`(寫入目標,嚴格鍵,§11 第 660 行)、`readFdRead`(只讀,K3:無效改用預設並警告)、二者皆以 `chkPath` 之 `nonBlank` 判純空白與純空白之路徑段為無效(晚於 1.0.24;讀取入口若改為拒絕須改 dspec 之 K3,未改;直接以絕對路徑呼叫 `runRead` 者拒絕,SRC-UNIT-12)、`checkName`(一般參數,wsemi `chkPath` 之 `segment` 與 `nonBlank`;純空白者含全形空白皆拒,晚於 1.0.25).寫入目標另依 SRC-PATH-1.
- **SRC-OPT-7 範圍與重抓**(嚴格鍵):`readDay`、`readDayRange`(起迄先後,原則 4)、`readRefetch`(`refetchDays` 至多 10000 個〔先查元素數再複製〕且元素訊息帶索引、`refetchRecent`、`recheckMissing`)、`checkTimes`(一般參數).
- **SRC-OPT-9 工廠與輔助設定之讀取**(晚於 1.0.25):`createRequester` 之 `settings`(含 `settings.retry`)、`createSync` 之 `s`、`settings.exact`、`endpointExact` 皆以 wsemi `getOptReader`(`nested`)讀取:各鍵只讀一次,null 視為未給,讀取拋錯者拋該鍵之固定訊息而不外露原錯誤;設定物件內之 `debug`、`funLog` 不讀(二鍵只屬 `opt`).陣列選項(`opt.refetchDays`)之逐元素檢測用 `chkValues`,存取器元素不讀而拒.`runSave`、`runDownload`、`runRead` 之 `groups`、`settings`、`ctx` 經 `snapOf` 取快照,**讀取拋錯之鍵逐鍵記為 `UNREADABLE`**(晚於 1.0.26,fh1951;原任一鍵拋錯即以整體之訊息拒絕),於取用該鍵時由其檢測以該鍵之固定訊息拒絕;不經逐鍵檢測者另行比對(`runSettingsOf` 之全部鍵、`ctx.codes`);`runDownload`、`runRead` 之 `ctx` 除 `endpointExact`、`timers`、`root` 之純空白外,只有列出全部欄位之單一訊息.新增鍵時須確認其檢測不收 Symbol.盤點:`git grep -n "UNREADABLE\|snapOf(" -- src/units.mjs`(`snapOf(` 呼叫 6 處).**刻意不套**:`readRun`、`readEndpoints` 之預設為程式常數且必給;`defineAdapter` 之 `g(k)` 拒存取器,語意不同;`normKeys` 驗鉤子之回傳(允許空字串、不得重複),`chkValues` 無此種類.測試:`api-inputs`〈設定之讀取〉(含〈runSave、runDownload、runRead: 設定之各鍵讀取拋錯者〉逐鍵).
- **SRC-OPT-8 訊息與紀錄**(V19、V20):訊息 `invalid <名稱>: must be <種類>`,不帶輸入值;`showCode`(遠端字串遮罩、40 字)、`showId`(英數與 `.-_`、32 字).
- 測試:`unit-opts`(21 案,含「訊息不含輸入值」之斷言、超出請求端範圍之整數改用預設).盤點:`git grep -n "rd\.\(strict\|int\|strictInt\)\|rd(" -- src/opts.mjs`.

## 變異驗證(鑑別力)

- **每次改碼後重跑全部變異**:`node test/tools/mutate.mjs --out ./tmp/<案名>`(1.0.2 起入專案;清單 `test/tools/mutations.mjs`,M01~M53 為 1.0.0~1.0.1 之契約、N01~N22 為採用端回饋 R1~R12、N23~N48 為外審所補之測試、N49~N56 為下載與讀取之分類(主控裁示與其外審)、N57~N77 為第838項(已存資料之單位而本輪回空之回報、讀取時以連結保存之單位;N70~N77 為外審所補;N05、N54、N55 之錨點隨改碼更新)、N78~N113 為 ds1728(請求之檢測與快照、排隊中停止、設定之快照、選填之 null)、N114 起為 dw1798(互斥之鍵、同步之重新起動、觀察回調內停止、不合格之已存檔、取得時刻不明、網址照所給、資料根目錄、重試等待、未送出之紀錄;N02、N04、N05、N08、N32、N75、N89、N100、N101、M26、M36 等之錨點隨改碼更新)、N142 起為 sn1902(N175~N179 為機械變異存活而補案者;寫入路徑、回呼之同步與非同步、帶帳密之網址、設定之讀取、表頭之讀取;M15、M18、N21、N86、N87、N98、N99、N103、N135、N136 等 23 項之錨點隨改碼更新,N21 因此於 Windows 亦可判別);鏡像根為 `<out>/mirror`,只複製 `src`、`test`、`package.json`,裸名匯入向上解析至套件之 `node_modules`;單案行程逾時 30 秒、鏡像上限 200 MB).判定:錨點須恰出現 1 次(否則 ANCHOR,須更新清單)、通過＋失敗為 0 者 UNDECIDED、有失敗者 KILLED、全綠者 SURVIVED;KILLED 以外者須處理(補案或附等價證據).各輪結果記於 `exp/experience.md`.

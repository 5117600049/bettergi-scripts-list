(async function () {
    "use strict";

    // ============================================================
    //  尘歌壶 · 好感（赠礼）套装家具自动制作 —— 每日一次流程
    //  每天运行：
    //   1) 直接传送到大世界七天神像，再大地图传送进尘歌壶
    //      （不检测当前是否在壶内；传送后等派蒙图标出现再继续；地图失败时用背包小道具兜底）
    //   2) 从出生点到阿圆处「制作摆设」→「制作队列」，先收取一次家具；
    //      若当前追踪的家具还没做完，则继续制作，然后今日结束
    //   3) 若已无追踪中的家具：优先检查室外赠礼套装，室外全做完再检查室内赠礼套装
    //      （室内：出生点按住 S → OCR 识别进入宅邸 → F → 右上角手形图标 → 室内套装）
    //      发现未集齐套装即加入待制作列表并制作，今日结束
    //   4) 连续 2 天检查室外+室内均无需要制作的 → 判定当前已全部完成，
    //      进入 42 天省时模式：期间每日只收家具，不再扫描室内外；
    //      42 天后（版本更新可能新增套装）恢复检查
    //  说明：不购买仙速瓶、不删除任何物品；遇到道具超过上限只写日志结束。
    // ============================================================

    const useBottle = !settings || settings.useSpeedBottle !== false;
    const autoNextSet = !settings || settings.autoNextSet !== false;

    const TAG = "[壶]";
    const STATE_FILE = "local.json";
    const IDLE_DAYS = 42;   // 连续 2 天全空后，延迟 42 天再检查室内/室外（版本更新周期）
    function say(msg) { log.info(TAG + " " + msg); }
    function warn(msg) { log.warn(TAG + " " + msg); }
    function phaseName(p) { return p === "outdoor" ? "室外" : (p === "indoor" ? "室内" : "省时模式"); }

    function pad2(n) { return n < 10 ? "0" + n : String(n); }
    function todayStr() {
        const d = new Date();
        return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    }
    function addDays(s, n) {
        const p = String(s || "").split("-");
        if (p.length !== 3) return "";
        const d = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10));
        d.setDate(d.getDate() + n);
        return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    }
    function defaultState() {
        return {
            phase: "outdoor",
            outdoorTitle: "",
            indoorTitle: "",
            lastSetTitle: "",
            emptyCheckDates: [],
            idleUntil: "",
            lastRunDate: ""
        };
    }
    function loadState() {
        const st = defaultState();
        try {
            const txt = file.readTextSync(STATE_FILE);
            if (txt) {
                // 兼容历史追加写入造成的多个 JSON 拼接：取最后一个 JSON 对象
                const ms = txt.match(/\{[^{}]*\}/g);
                if (ms && ms.length > 0) {
                    const obj = JSON.parse(ms[ms.length - 1]);
                    if (obj) {
                        if (obj.phase === "outdoor" || obj.phase === "indoor" || obj.phase === "idle") st.phase = obj.phase;
                        if (obj.outdoorTitle) st.outdoorTitle = String(obj.outdoorTitle);
                        if (obj.indoorTitle) st.indoorTitle = String(obj.indoorTitle);
                        if (obj.lastSetTitle) st.lastSetTitle = String(obj.lastSetTitle);
                        if (Array.isArray(obj.emptyCheckDates)) st.emptyCheckDates = obj.emptyCheckDates.map(String);
                        if (obj.idleUntil) st.idleUntil = String(obj.idleUntil);
                        if (obj.lastRunDate) st.lastRunDate = String(obj.lastRunDate);
                    }
                }
            }
        } catch (e) { }
        // 迁移旧版只有 phase + lastSetTitle 的进度文件
        if (!st.outdoorTitle && !st.indoorTitle && st.lastSetTitle) {
            if (st.phase === "indoor") st.indoorTitle = st.lastSetTitle;
            else st.outdoorTitle = st.lastSetTitle;
        }
        if (!st.lastSetTitle && settings && settings.lastSetTitle) st.lastSetTitle = String(settings.lastSetTitle);
        return st;
    }
    function saveState() {
        state.lastRunDate = todayStr();
        try {
            file.writeTextSync(STATE_FILE, JSON.stringify(state));
        } catch (e) {
            warn("保存进度失败: " + e.message);
        }
    }
    let state = loadState();
    let phase = state.phase;
    let lastSetTitle = state.lastSetTitle;

    // 记录「室内外均无套装可制作」的日期；连续 2 天成立则进入 42 天省时模式
    function recordEmptyCheck(today) {
        const yesterday = addDays(today, -1);
        const arr = state.emptyCheckDates || [];
        if (arr.length > 0 && arr[arr.length - 1] !== today && arr[arr.length - 1] !== yesterday) {
            state.emptyCheckDates = [];    // 日期不连续，重新计数
        }
        if (state.emptyCheckDates.indexOf(today) < 0) state.emptyCheckDates.push(today);
        if (state.emptyCheckDates.length > 10) state.emptyCheckDates = state.emptyCheckDates.slice(-10);
        const hasToday = state.emptyCheckDates.indexOf(today) >= 0;
        const hasYesterday = state.emptyCheckDates.indexOf(yesterday) >= 0;
        if (hasToday && hasYesterday) {
            state.idleUntil = addDays(today, IDLE_DAYS);
            state.phase = "idle";
            state.emptyCheckDates = [];
            saveState();
            phase = state.phase;
            return true;
        }
        saveState();
        return false;
    }
    function clearEmptyCheck() {
        state.emptyCheckDates = [];
        state.idleUntil = "";
        saveState();
    }

    // ---------------- 模板 ----------------
    let potIconRo = null;
    let homeIconRo = null;
    let paimonRo = null;
    try {
        potIconRo = RecognitionObject.TemplateMatch(file.ReadImageMatSync("assets/pot_icon.png"), 100, 100, 1200, 800);
        potIconRo.Threshold = 0.85;
        potIconRo.InitTemplate();
        homeIconRo = RecognitionObject.TemplateMatch(file.ReadImageMatSync("assets/sereniteapot_home.png"), 200, 100, 1600, 850);
        homeIconRo.Threshold = 0.85;
        homeIconRo.InitTemplate();
        // 左上角派蒙头像：传送落地回到主界面后才会出现
        paimonRo = RecognitionObject.TemplateMatch(file.ReadImageMatSync("assets/paimon.png"), 0, 0, 110, 110);
        paimonRo.Threshold = 0.75;
        paimonRo.InitTemplate();
    } catch (e) {
        log.error(TAG + " 模板加载失败: " + e.message);
    }

    // ---------------- 基础工具 ----------------
    async function tap(key, ms) {
        keyDown(key);
        await sleep(ms || 120);
        keyUp(key);
        await sleep(120);
    }

    async function altClick(x, y) {
        keyDown("VK_LMENU");
        await sleep(450);
        click(x, y);
        await sleep(300);
        keyUp("VK_LMENU");
        await sleep(200);
    }

    // OCR 识别指定矩形区域，返回 [{text,x,y,w,h}]
    function ocr(x, y, w, h) {
        const gw = (typeof genshin !== "undefined" && genshin.width) ? genshin.width : 1920;
        const gh = (typeof genshin !== "undefined" && genshin.height) ? genshin.height : 1080;
        x = Math.max(0, Math.round(x)); y = Math.max(0, Math.round(y));
        w = Math.min(Math.round(w), gw - x); h = Math.min(Math.round(h), gh - y);
        const out = [];
        if (w <= 0 || h <= 0) return out;
        const region = captureGameRegion();
        try {
            const res = region.findMulti(RecognitionObject.ocr(x, y, w, h));
            if (res && res.count > 0) {
                for (let i = 0; i < res.count; i++) {
                    const r = res[i];
                    const text = (r.text || "").trim();
                    if (text.length > 0) {
                        out.push({ text: text, x: r.x, y: r.y, w: r.Width, h: r.Height });
                    }
                }
            }
        } catch (e) {
            log.warn(TAG + " 画面文字识别异常: " + e.message);
        } finally {
            try { region.dispose(); } catch (e) { }
        }
        return out;
    }

    function texts(list) {
        return list.map(function (t) { return t.text; }).join(" | ");
    }

    function pick(list, sub) {
        for (let i = 0; i < list.length; i++) {
            if (list[i].text.indexOf(sub) >= 0) return list[i];
        }
        return null;
    }

    function normTitle(s) {
        return String(s || "").replace(/[\s\|丨·・.。:：]/g, "");
    }

    // OCR 偶尔把「室内」识成繁体「室內」，统一归一化
    function normText(s) {
        return String(s || "").replace(/內/g, "内");
    }

    function clickItem(t) {
        click(Math.round(t.x + t.w * 0.5), Math.round(t.y + t.h * 0.5));
    }

    async function waitUntil(fn, timeoutMs, intervalMs) {
        const t0 = Date.now();
        const iv = intervalMs || 400;
        while (Date.now() - t0 < timeoutMs) {
            if (await fn()) return true;
            await sleep(iv);
        }
        return false;
    }

    async function findTemplate(ro) {
        if (!ro) return null;
        const region = captureGameRegion();
        try {
            const res = region.find(ro);
            if (res && res.isExist()) {
                const info = { x: res.x, y: res.y, w: res.Width, h: res.Height };
                return info;
            }
        } catch (e) {
            log.warn(TAG + " 图标识别异常: " + e.message);
        } finally {
            try { region.dispose(); } catch (e) { }
        }
        return null;
    }

    // 检测左上角派蒙图标（传送落地、回到主界面后才会出现）
    function hasPaimonIcon() {
        const region = captureGameRegion();
        try {
            if (!paimonRo) return false;
            const res = region.find(paimonRo);
            return !!(res && res.isExist());
        } catch (e) {
            return false;
        } finally {
            try { region.dispose(); } catch (e) { }
        }
    }

    // 等待传送落地：派蒙图标出现后再继续下一步操作
    async function waitForHud(timeoutMs) {
        const ok = await waitUntil(hasPaimonIcon, timeoutMs || 30000, 500);
        await sleep(800);
        if (!ok) warn("等待进入主界面超时，请确认画面是否已加载完成");
        return ok;
    }

    // ---------------- 大地图传送：进壶 / 出壶 ----------------
    // 打开大地图（先确保回到主界面，再确认地图确实打开）
    async function openBigMap() {
        // 先连按 ESC 退出对话/弹窗/子界面，避免 M 键失效
        await tap("Escape");
        await sleep(450);
        await tap("Escape");
        await sleep(450);
        for (let tryCount = 0; tryCount < 3; tryCount++) {
            await genshin.returnMainUi();
            await sleep(700);
            await tap("M");
            await sleep(2000);
            const br = texts(ocr(1550, 930, 370, 150));
            if (br.indexOf("提瓦特") >= 0 || br.indexOf("探索度") >= 0 ||
                br.indexOf("洞天仙力") >= 0 || br.indexOf("极映阶") >= 0) return true;
            say("大地图未打开，重新尝试");
            await tap("Escape");
            await sleep(700);
        }
        return false;
    }

    // 尘歌壶洞天形态（地图右下角文字显示当前形态名），不同形态阿圆与宅邸入口位置不同
    const POT_FORMS = ["罗浮洞", "翠黛峰", "清琼岛", "绘绮庭", "妙香林", "旋流屿", "炽空境", "掠影群", "极映阶"];
    let potForm = "";

    // 从壶内大地图右下角读取当前洞天形态名称（ OCR 容错：匹配前两字即可）
    function detectPotForm() {
        const t = texts(ocr(1600, 920, 320, 140));
        for (let i = 0; i < POT_FORMS.length; i++) {
            const name = POT_FORMS[i];
            const key = name.substring(0, 2);
            if (t.indexOf(name) >= 0 || t.indexOf(key) >= 0) {
                potForm = name;
                say("识别到当前洞天形态: " + name);
                return name;
            }
        }
        say("未识别到洞天形态名，阿圆与室内入口将使用通用引导");
        return "";
    }

    // 点击地图右下角大图标，打开区域选择面板（带重试）
    async function openMapAreaPanel() {
        for (let i = 0; i < 3; i++) {
            click(1840, 1010);
            await sleep(1600);
            const t = texts(ocr(1280, 0, 640, 1080));
            if (t.indexOf("地图") >= 0 || t.indexOf("尘歌壶") >= 0) return true;
            say("区域面板未出现，重试点击右下角图标");
            await sleep(900);
        }
        return false;
    }

    // 在区域面板中点选指定区域
    async function clickMapArea(areaName) {
        const list = ocr(1270, 60, 650, 960);
        const item = pick(list, areaName);
        if (!item) {
            warn("地图区域面板未找到「" + areaName + "」");
            return false;
        }
        clickItem(item);
        await sleep(2200);
        return true;
    }

    // 直接传送到须弥七天神像（BGI 中指定的七天神像），等主界面出现后再继续
    async function gotoStatue() {
        say("传送到须弥七天神像...");
        await genshin.tpToStatueOfTheSeven();
        await waitForHud();
    }

    // 通过大地图传送进入尘歌壶，等派蒙图标出现（主界面已加载）后再继续移动
    async function enterPotByMap() {
        say("地图传送进入尘歌壶...");
        await openBigMap();
        if (!(await openMapAreaPanel())) { warn("未能打开地图区域面板"); return false; }
        if (!(await clickMapArea("尘歌壶"))) return false;
        detectPotForm();   // 右下角显示当前洞天形态名，用于选择阿圆快速路线

        let home = null;
        for (let i = 0; i < 6; i++) {
            home = await findTemplate(homeIconRo);
            if (home) break;
            if (i < 5) {
                say("壶内地图未找到宅邸图标，调整地图缩放后重试");
                try { await genshin.setBigMapZoomLevel(2.5 - i * 0.2); } catch (e) { }
                await sleep(1000);
            }
        }
        if (!home) { warn("壶内地图未找到宅邸图标"); return false; }
        click(Math.round(home.x + home.w * 0.5), Math.round(home.y + home.h * 0.5));
        await sleep(1200);

        const opts = ocr(1200, 620, 560, 300);
        const mansion = pick(opts, "宅邸");
        if (mansion) {
            say("点击「宅邸」条目");
            clickItem(mansion);
            await sleep(1300);
        } else {
            say("未识别到宅邸条目，直接尝试点击传送按钮");
        }

        const tp = pick(ocr(1380, 930, 540, 150), "传送");
        if (tp) clickItem(tp);
        else click(1653, 1008);
        say("等待进入尘歌壶...");
        await waitForHud();
        say("已通过地图传送进入尘歌壶");
        return true;
    }

    // ---------------- 背包尘歌壶：兜底方案（必须先到七天神像） ----------------
    async function usePotGadget() {
        say("兜底方案：打开背包 → 小道具 → 尘歌壶 → 放置");
        await genshin.returnMainUi();
        await sleep(600);
        await tap("B");
        await sleep(1300);
        click(1048, 50);              // 小道具页签
        await sleep(1200);

        let found = null;
        for (let i = 0; i < 4 && !found; i++) {
            found = await findTemplate(potIconRo);
            if (!found) await sleep(500);
        }
        if (!found) { warn("背包中未找到尘歌壶图标"); return false; }
        click(Math.round(found.x + found.w / 2), Math.round(found.y + found.h / 2));
        await sleep(1200);
        // 等「放置」按钮出现
        await waitUntil(function () {
            return texts(ocr(1500, 950, 420, 120)).indexOf("放置") >= 0;
        }, 5000, 400);
        await sleep(500);
        for (let i = 0; i < 3; i++) {
            click(1660, 1022);        // 放置
            await sleep(1600);
            const top = texts(ocr(50, 10, 260, 60));
            if (top.indexOf("小道具") < 0) break;
            say("背包仍打开，重试点击放置");
            await sleep(600);
        }
        await sleep(1600);
        await tap("F");
        await waitForHud();
        return true;
    }

    async function enterPotByBag() {
        say("背包兜底进入尘歌壶...");
        potForm = "";   // 未经地图右下角确认形态，不套用旧形态的快捷路线
        if (!(await usePotGadget())) return false;
        say("已通过背包小道具进入尘歌壶");
        return true;
    }

    // 统一重置到尘歌壶室外出生点：传送七天神像 → 地图进壶
    async function ensureAtSpawn() {
        if (await enterPotByMap()) return true;
        warn("地图进壶失败，改用七天神像 + 背包小道具兜底");
        await gotoStatue();
        return await enterPotByBag();
    }

    // ---------------- 进入室内宅邸 ----------------
    // 「宅邸」的「邸」字 OCR 易误识别（邱/邨/邸…），只校验动作词 + 「宅/邸/邱/邨」
    function isHomePrompt(t) {
        if (!t) return 0;
        const home = t.indexOf("宅") >= 0 || t.indexOf("邸") >= 0 || t.indexOf("邱") >= 0 || t.indexOf("邨") >= 0;
        if (!home) return 0;
        if (t.indexOf("离开") >= 0 || t.indexOf("退出") >= 0) return -1;
        if (t.indexOf("进入") >= 0 || t.indexOf("进人") >= 0) return 1;
        return 0;
    }

    // 壶内出生点按住 S 退到宅邸门口：
    //  OCR 到「进入宅邸」→ 按 F 进入；若已在室内出现「离开宅邸」→ 直接继续
    async function enterIndoorFromSpawn() {
        say("从壶内出生点按住 S 走向宅邸入口（洞天形态: " + (potForm || "未知") + "）...");
        let prompt = "";
        let state = 0;
        // 先检查是否本来就已在宅邸里
        let init = isHomePrompt(texts(ocr(560, 380, 800, 280)));
        if (init === -1) {
            say("已在宅邸内（出现「离开宅邸」提示），无需再按 F");
            return true;
        }
        keyDown("s");
        try {
            for (let i = 0; i < 60; i++) {
                await sleep(320);
                const t = texts(ocr(560, 380, 800, 280));
                if (i % 8 === 0) say("正在走向宅邸...");
                state = isHomePrompt(t);
                if (state !== 0) { prompt = t; break; }
            }
        } finally {
            keyUp("s");
            await sleep(250);
        }
        if (state === 0) {
            const last = texts(ocr(560, 380, 800, 280));
            warn("【报错】洞天形态「" + (potForm || "未知") + "」按住 S 约 20 秒仍未找到宅邸入口，最后看到的文字: " + last);
            log.error(TAG + " 报错停止：前往室内宅邸超时，该洞天形态室内入口位置不同，需人工确认或补充快捷路线");
            return false;
        }
        if (state === -1) {
            say("出现「" + prompt + "」，说明已进入宅邸，直接打开放置界面");
            return true;
        }
        say("识别到进入宅邸提示: " + prompt + "，按 F 进入室内");
        await tap("F");
        await sleep(2400);
        return true;
    }

    // 退出室内：直接传送回大世界七天神像
    // （室内不能直接在宅邸里找阿圆，必须先回大世界再重新进壶重置到室外出生点）
    async function exitIndoorToWorld() {
        say("退出室内：传送回大世界七天神像...");
        await gotoStatue();
        return true;
    }

    // ---------------- 与阿圆交互 ----------------
    function hasAYuanPrompt() {
        const t = texts(ocr(1020, 475, 340, 115));
        return t.indexOf("阿圆") >= 0 || t.indexOf("壶灵") >= 0 || t.indexOf("对话") >= 0;
    }

    // 需要：已经出现阿圆交互提示。按下 F 并在对话中选「制作摆设」
    async function talkAYuanAndChooseCraft() {
        // 清琼岛地形特殊：刚识别到阿圆交互提示时角色尚未停稳，立即按 F 容易被吞掉
        if (potForm === "清琼岛") say("清琼岛：稍等片刻再与阿圆对话");
        for (let attempt = 0; attempt < 2; attempt++) {
            if (potForm === "清琼岛") await sleep(2000);
            await tap("F");
            await sleep(1200);
            for (let i = 0; i < 6; i++) {
                const opts = ocr(1150, 380, 660, 470);
                const craft = pick(opts, "制作摆设");
                if (craft) {
                    say("对话选项已出现，点击「制作摆设」");
                    await sleep(200);
                    click(Math.round(craft.x + craft.w * 0.5), Math.round(craft.y + craft.h * 0.5));
                    await sleep(1700);
                    return "ok";
                }
                if (pick(opts, "信任等阶") || pick(opts, "洞天百宝")) {
                    warn("对话选项出现但未找到「制作摆设」: " + texts(opts));
                    return "nooption";
                }
                await tap("Space");
                await sleep(800);
            }
            warn("阿圆对话未出现选项，重试按 F");
        }
        return "none";
    }

    async function waitCraftUi() {
        const ok = await waitUntil(function () {
            const t = texts(ocr(150, 100, 600, 70));
            return t.indexOf("摆设配方") >= 0 || t.indexOf("制作队列") >= 0;
        }, 9000, 500);
        if (!ok) return false;
        await sleep(600);
        for (let i = 0; i < 3; i++) {
            click(505, 137);          // 制作队列页签
            await sleep(1300);
            const t = texts(ocr(40, 175, 320, 60));
            if (t.indexOf("待制作列表") >= 0) return true;
        }
        warn("未进入制作队列页签");
        return false;
    }

    async function tryOpenCraft() {
        const r = await talkAYuanAndChooseCraft();
        if (r === "ok") {
            if (await waitCraftUi()) { say("制作界面已打开"); return true; }
            warn("点击「制作摆设」后未出现制作界面");
        }
        return false;
    }

    // 按住方向键 durationMs 毫秒；checkPrompt=true 时每 200ms 检测阿圆交互提示
    async function holdMoveKey(key, durationMs, checkPrompt) {
        keyDown(key);
        try {
            const steps = Math.max(1, Math.ceil(durationMs / 200));
            for (let i = 0; i < steps; i++) {
                await sleep(200);
                if (checkPrompt && hasAYuanPrompt()) return true;
            }
        } finally {
            keyUp(key);
            await sleep(200);
        }
        return checkPrompt ? hasAYuanPrompt() : false;
    }

    // 已实测的洞天形态快捷路线（传送进壶后阿圆位置固定）：
    //  罗浮洞：按住 D 1s 右移一小步即到
    //  清琼岛：点按 A 0.5s → 按下鼠标中键 → 等 1s → 按住 W 向前走
    //  极映阶：按住 S 3s → 按住 D 3s → 等 1s
    //  炽空境：点按 S 0.3s → 按住 D 1s
    //  掠影群：点按 S 1.5s → 按住 D 1.5s
    //  妙香林：每次点按 D 300ms，识别到阿圆交互提示立即停下（长按易冲过头）
    //  其余形态待补充；所有快捷路线未找到 NPC 时统一回退旋转 + OCR 标签兜底
    async function gotoAYuanQuick() {
        if (!potForm) return false;
        say("尝试「" + potForm + "」阿圆快速路线...");
        if (potForm === "罗浮洞") {
            await holdMoveKey("d", 1000, true);
        } else if (potForm === "清琼岛") {
            await holdMoveKey("a", 500, false);
            try { middleButtonClick(); } catch (e) { warn("中键回正视角失败: " + e.message); }
            await sleep(1000);
            await holdMoveKey("w", 6000, true);
        } else if (potForm === "极映阶") {
            await holdMoveKey("s", 3000, false);
            await holdMoveKey("d", 3000, false);
            await sleep(1000);
        } else if (potForm === "炽空境") {
            await holdMoveKey("s", 300, false);
            await holdMoveKey("d", 1000, false);
        } else if (potForm === "掠影群") {
            await holdMoveKey("s", 1500, false);
            await holdMoveKey("d", 1500, false);
        } else if (potForm === "妙香林") {
            // 每次点按 D 300ms 并检测交互提示，避免一直按住冲过头（最多 40 次）
            for (let i = 0; i < 40; i++) {
                if (hasAYuanPrompt()) break;
                keyDown("d");
                await sleep(300);
                keyUp("d");
                if (hasAYuanPrompt()) break;
                await sleep(150);
            }
        } else {
            return false;
        }
        if (hasAYuanPrompt()) {
            say("「" + potForm + "」快速路线已到达阿圆交互范围");
            return await tryOpenCraft();
        }
        warn("「" + potForm + "」快速路线未出现阿圆交互提示，回退旋转查找兜底");
        return false;
    }

    // 旋转视角 + OCR 识别「阿圆/壶灵」名字标签引导转向，走近后按 F 打开制作界面
    // （不依赖固定转动量，兼容不同 DPI / 鼠标灵敏度；所有快捷路线的最终兜底）
    async function gotoAYuanByOcr() {
        try { middleButtonClick(); } catch (e) { }
        await sleep(900);

        for (let round = 0; round < 70; round++) {
            if (hasAYuanPrompt()) {
                say("出现阿圆交互提示，开始对话");
                return await tryOpenCraft();
            }
            const all = ocr(180, 80, 1560, 620);
            const ayuan = pick(all, "阿圆") || pick(all, "壶灵");
            if (ayuan) {
                const cx = ayuan.x + ayuan.w * 0.5;
                const cy = ayuan.y + ayuan.h * 0.5;
                say("识别到阿圆，正在走近");
                // 先垂直对齐，避免被角色遮挡
                if (cy > 300) {
                    const dy = Math.min(160, Math.round((cy - 200) * 0.35));
                    moveMouseBy(0, dy);
                    await sleep(420);
                    continue;
                }
                // 水平对齐到画面中央
                const dx = cx - 960;
                if (Math.abs(dx) > 100) {
                    const stepX = Math.max(-140, Math.min(140, Math.round(dx * 0.35)));
                    moveMouseBy(stepX, 0);
                    await sleep(420);
                    continue;
                }
                say("已对准阿圆，开始走近");
                keyDown("w");
                try {
                    for (let i = 0; i < 30; i++) {
                        await sleep(180);
                        if (hasAYuanPrompt()) { say("出现阿圆交互提示"); break; }
                    }
                } finally {
                    keyUp("w");
                    await sleep(250);
                }
                if (hasAYuanPrompt()) return await tryOpenCraft();
                warn("走近后未出现交互提示，重新扫描");
            }
            moveMouseBy(75, 0);
            await sleep(360);
        }
        warn("未能到达阿圆处");
        return false;
    }

    // 从出生点：先按洞天形态走快捷路线，未找到 NPC 时统一回退旋转查找兜底
    async function gotoAYuanFromSpawn() {
        say("从出生点寻找阿圆，洞天形态: " + (potForm || "未知"));
        if (await gotoAYuanQuick()) return true;
        if (potForm) say("快捷路线未找到阿圆，启动旋转查找兜底");
        return await gotoAYuanByOcr();
    }

    // ---------------- 制作队列界面操作 ----------------
    function readQueueCount() {
        const raw = texts(ocr(330, 105, 420, 60));
        let m = raw.match(/制作队列\D{0,4}(\d+)\s*[\/／]\s*(\d+)/);
        if (!m) m = raw.match(/(\d+)\s*[\/／]\s*(\d+)/);
        if (m) return { cur: parseInt(m[1]), max: parseInt(m[2]), raw: raw };
        return { cur: -1, max: -1, raw: raw };
    }

    function readBottleCount() {
        const raw = texts(ocr(1690, 20, 120, 60));
        const m = raw.match(/(\d+)/);
        return m ? parseInt(m[1]) : -1;
    }

    async function clickPendingCard() {
        click(250, 300);
        await sleep(1200);
    }

    function readPendingPanel() {
        const center = texts(ocr(600, 440, 900, 160));
        const btn = texts(ocr(1600, 950, 320, 110));
        if (center.indexOf("已全部获得") >= 0 || btn.indexOf("移除列表") >= 0) return "ALL_OWNED";
        if (center.indexOf("暂无需制作") >= 0) return "NO_PENDING";
        if (btn.indexOf("加入制作") >= 0) return "HAS_PENDING";
        return "UNKNOWN:" + center + " / " + btn;
    }

    function detectOverflow() {
        const t1 = texts(ocr(400, 120, 1120, 180));
        if (t1.indexOf("超过上限") >= 0) return t1;
        const t2 = texts(ocr(400, 460, 1120, 200));
        if (t2.indexOf("超过上限") >= 0) return t2;
        return "";
    }

    async function confirmGotScreen() {
        for (let i = 0; i < 16; i++) {
            const b = texts(ocr(760, 860, 420, 100));
            const title = texts(ocr(700, 80, 600, 90));
            if (b.indexOf("确认") >= 0 || title.indexOf("获得") >= 0) {
                await sleep(350);
                click(951, 909);
                await sleep(1600);
                return true;
            }
            await sleep(450);
        }
        return false;
    }

    // 点击左下角「全部获取」，自动处理 加速弹窗 / 获得界面 / 超上限提示
    async function claimAll() {
        click(196, 1018);
        await sleep(1500);
        for (let i = 0; i < 8; i++) {
            const ov = detectOverflow();
            if (ov) return { status: "overflow", raw: ov };

            const dlg = texts(ocr(680, 420, 600, 300));
            if (dlg.indexOf("加速制作") >= 0 || dlg.indexOf("仙速瓶") >= 0) {
                let cost = -1;
                const m = dlg.match(/消耗\s*(\d+)\s*个/) || dlg.match(/(\d+)\s*个仙速瓶/);
                if (m) cost = parseInt(m[1]);
                const owned = readBottleCount();
                say("加速制作需要仙速瓶 " + cost + " 个，当前拥有 " + owned + " 个");
                if (!useBottle) {
                    click(1346, 297);
                    await sleep(800);
                    return { status: "nobottle_disabled", cost: cost, owned: owned };
                }
                if (cost > 0 && owned >= cost) {
                    click(951, 761);
                    await sleep(1800);
                    const ok = await confirmGotScreen();
                    if (ok) {
                        say("已使用 " + cost + " 个仙速瓶，完成并领取");
                        return { status: "claimed", cost: cost, owned: owned };
                    }
                    warn("点击加速后未识别到获得界面");
                    return { status: "claim_unknown", cost: cost };
                }
                say("仙速瓶不足（需要 " + cost + "，拥有 " + owned + "），不加速，关闭弹窗");
                click(1346, 297);
                await sleep(800);
                return { status: "nobottle", cost: cost, owned: owned };
            }

            const got = texts(ocr(760, 860, 420, 100));
            if (got.indexOf("确认") >= 0) {
                click(951, 909);
                await sleep(1600);
                say("已直接领取已完成摆设");
                return { status: "claimed", cost: 0 };
            }
            await sleep(450);
        }
        return { status: "unknown" };
    }

    async function processPendingList() {
        for (let iter = 0; iter < 40; iter++) {
            const q = readQueueCount();
            say("制作队列 " + q.cur + "/" + q.max);

            if (q.cur < 0) {
                await sleep(700);
                const q2 = readQueueCount();
                if (q2.cur < 0) { warn("无法读取制作队列数量"); return "UNKNOWN_QUEUE"; }
            }
            if (q.cur > 0) {
                const res = await claimAll();
                if (res.status === "overflow") {
                    warn("领取时提示「道具数量超过上限」，脚本不执行删除操作，请手动去背包清理超限家具后再运行");
                    return "OVERFLOW";
                }
                if (res.status === "nobottle") {
                    warn("仙速瓶不足，无法加速领取；制作队列将自然完成，本次结束");
                    return "NO_BOTTLE";
                }
                if (res.status === "nobottle_disabled") {
                    say("未启用仙速瓶加速，制作队列继续自然制作，本次结束");
                    return "NO_BOTTLE_DISABLED";
                }
                if (res.status === "claimed") { await sleep(900); continue; }
                warn("领取结果无法确认，今日结束");
                return "UNKNOWN_CLAIM";
            }

            await clickPendingCard();
            const state = readPendingPanel();

            if (state === "ALL_OWNED") return "SET_COMPLETE";
            if (state === "NO_PENDING") return "NO_PENDING";

            if (state === "HAS_PENDING") {
                const before = readQueueCount();
                click(1755, 1012);            // 加入制作
                await sleep(1700);
                const ov = detectOverflow();
                if (ov) warn("加入制作后出现提示: " + ov);
                const after = readQueueCount();
                say("已点击「加入制作」，队列 " + before.cur + " → " + after.cur);
                if (after.cur > before.cur) { await sleep(500); continue; }
                const msg = texts(ocr(350, 150, 1220, 780));
                warn("加入制作后队列没有增加，可能材料不足");
                return "JOIN_FAILED";
            }

            warn("待制作列表画面无法识别");
            return "UNKNOWN_PANEL";
        }
        warn("待制作列表处理轮数超过上限");
        return "MAX_ITER";
    }

    // ---------------- 退出到主界面 ----------------
    // 彻底结束对话：派蒙图标出现即代表对话已说完
    // 先尝试直接返回主界面，若仍在对话中则持续按空格推进；停在「再见」选项时直接点掉
    async function leaveToHud() {
        await genshin.returnMainUi();
        await sleep(600);
        if (hasPaimonIcon()) return true;
        say("正在结束对话，等待回到主界面...");
        for (let i = 0; i < 40; i++) {
            const opts = ocr(1150, 380, 660, 470);
            const bye = pick(opts, "再见");
            if (bye) {
                say("点击「再见」结束对话");
                clickItem(bye);
                await sleep(900);
            } else {
                await tap("Space");
                await sleep(350);
            }
            if (hasPaimonIcon()) {
                await sleep(500);
                say("已回到主界面");
                return true;
            }
        }
        await tap("Escape");
        await sleep(500);
        try { await genshin.returnMainUi(); } catch (e) { }
        await sleep(600);
        const ok = hasPaimonIcon();
        if (!ok) warn("对话尚未结束，未能回到主界面");
        return ok;
    }

    // ---------------- 摆设放置界面 ----------------
    async function openPlacement(isIndoor) {
        say("打开摆设放置界面（" + (isIndoor ? "室内" : "室外") + "）");
        let ok = false;
        for (let i = 0; i < 3; i++) {
            await altClick(1360, 47);
            ok = await waitUntil(function () {
                const t = normText(texts(ocr(900, 700, 950, 120)));
                return t.indexOf("室外套装") >= 0 || t.indexOf("室内套装") >= 0;
            }, 9000, 700);
            if (ok) break;
            say("放置界面未打开，重试");
        }
        if (!ok) warn("未检测到放置界面");
        return ok;
    }

    async function exitPlacement() {
        click(1850, 48);
        await sleep(1400);
        const all = ocr(380, 230, 1160, 600);
        const dlg = texts(all);
        if (dlg.indexOf("退出编辑") >= 0 || dlg.indexOf("放弃修改") >= 0) {
            say("出现退出编辑确认框，选择放弃修改");
            const giveup = pick(all, "放弃修改");
            if (giveup) clickItem(giveup);
            else click(747, 756);
            await sleep(2200);
        }
        return true;
    }

    async function readDetailTitle() {
        const t = texts(ocr(560, 15, 840, 80));
        return normTitle(t);
    }

    async function gotoDetailByTitle(title) {
        for (let i = 0; i < 80; i++) {
            const t = await readDetailTitle();
            if (t === title) return true;
            click(1760, 501);
            await sleep(850);
        }
        return false;
    }

    async function selectNextIncompleteSet(isIndoor) {
        const wantTab = isIndoor ? "室内套装" : "室外套装";
        if (!(await openPlacement(isIndoor))) return "ERROR";
        await sleep(800);

        // 室外套装页签固定在 (1440,777)；室内套装页签位置不同，用 OCR 定位后回退 (1300,775)
        let tabPos = null;
        if (isIndoor) {
            const tabs = ocr(900, 730, 800, 90);
            const t = pick(tabs, "室内套装") || pick(tabs, "室內套装") || pick(tabs, "室内");
            if (t) tabPos = { x: Math.round(t.x + t.w * 0.5), y: Math.round(t.y + t.h * 0.5) };
            if (!tabPos) tabPos = { x: 1300, y: 775 };
        } else {
            tabPos = { x: 1440, y: 777 };
        }
        click(tabPos.x, tabPos.y);
        await sleep(1600);
        let tabText = normText(texts(ocr(900, 730, 800, 90)));
        if (tabText.indexOf(wantTab) < 0) {
            click(tabPos.x, tabPos.y);
            await sleep(1500);
            tabText = normText(texts(ocr(900, 730, 800, 90)));
        }
        if (tabText.indexOf(wantTab) < 0) {
            warn("未能选中「" + wantTab + "」页签");
            await exitPlacement();
            return "ERROR";
        }

        let fl = texts(ocr(1700, 800, 230, 75));
        if (fl.indexOf("赠礼") < 0) {
            click(181, 839);
            await sleep(1500);
            fl = texts(ocr(1700, 800, 230, 75));
            say("已切换到赠礼套装筛选");
        }

        // 找到第一个套装卡片右上角的「i」图标（兼容卡片横向滚动位置变化）
        let iPos = null;
        try {
            const region = captureGameRegion();
            try {
                const res = region.findMulti(setIRo);
                if (res && res.count > 0) {
                    let best = null;
                    for (let i = 0; i < res.count; i++) {
                        if (!best || res[i].x < best.x) best = res[i];
                    }
                    if (best) {
                        iPos = { x: Math.round(best.x + best.Width * 0.5), y: Math.round(best.y + best.Height * 0.5) };
                    }
                }
            } finally { try { region.dispose(); } catch (e) { } }
        } catch (e) { }
        if (!iPos) iPos = isIndoor ? { x: 631, y: 910 } : { x: 315, y: 898 };
        say("打开第一个赠礼套装详情");
        click(iPos.x, iPos.y);
        await sleep(1800);
        let firstTitle = "";
        for (let i = 0; i < 5 && !firstTitle; i++) {
            firstTitle = await readDetailTitle();
            if (!firstTitle) await sleep(600);
        }
        if (!firstTitle) {
            warn("未能读取第一个套装详情的标题");
            await exitPlacement();
            return "ERROR";
        }
        say("开始扫描" + (isIndoor ? "室内" : "室外") + "赠礼套装，首套: " + firstTitle);

        // 室外/室内分别记录上次处理的套装，各自快进，避免跨阶段白扫一圈
        const resumeTitle = isIndoor ? state.indoorTitle : state.outdoorTitle;
        if (resumeTitle && resumeTitle !== firstTitle) {
            const jumped = await gotoDetailByTitle(resumeTitle);
            if (jumped) {
                say("已快进到上次处理的套装: " + resumeTitle + "，继续向后扫描");
                click(1760, 501);
                await sleep(1300);
            } else {
                say("未找到上次的套装「" + resumeTitle + "」，从第一个重新扫描");
                await gotoDetailByTitle(firstTitle);
                await sleep(300);
            }
        }

        const seen = {};
        seen[firstTitle] = true;
        let emptyCount = 0;

        for (let k = 1; k <= 90; k++) {
            let title = await readDetailTitle();
            if (!title) {
                await sleep(700);
                title = await readDetailTitle();
            }
            if (!title) {
                emptyCount++;
                warn("第 " + k + " 次未识别到套装标题");
                if (emptyCount >= 4) break;
                continue;
            }
            emptyCount = 0;
            if (k > 1 && seen[title]) {
                say("套装标题回到已扫描过的「" + title + "」，说明已扫描完一圈");
                await exitPlacement();
                return "ALL_DONE";
            }
            seen[title] = true;
            say("第 " + k + " 套: " + title);

            click(773, 1013);         // 快捷获取
            await sleep(1600);

            // 若套装含暂时无法直接获得的摆设/图纸，会弹「是否继续」确认框
            const dlg = texts(ocr(550, 250, 820, 350));
            if (dlg.indexOf("是否继续") >= 0 || dlg.indexOf("继续快捷获取") >= 0) {
                say("  → 出现快捷获取确认弹窗，点击确认");
                const opts = ocr(550, 680, 820, 120);
                const confirm = pick(opts, "确认");
                if (confirm) clickItem(confirm);
                else click(1173, 752);
                await sleep(1600);
            }

            const centerMsg = texts(ocr(600, 440, 720, 180));
            const btnText = texts(ocr(1400, 965, 500, 100));
            const missHead = texts(ocr(140, 100, 720, 70));

            if (centerMsg.indexOf("全部获得") >= 0) {
                say("  → 家具已集齐，跳过");
                click(1840, 48);
                await sleep(1100);
                click(1760, 501);
                await sleep(1300);
                continue;
            }

            if (btnText.indexOf("加入待制作列表") >= 0) {
                say("  → 发现未集齐套装「" + title + "」，点击加入待制作列表");
                click(1720, 1020);
                await sleep(1600);

                const mid = texts(ocr(680, 360, 560, 360));
                if (mid.indexOf("覆盖") >= 0 || mid.indexOf("已存在") >= 0) {
                    say("  → 出现待制作列表覆盖确认，点击确认");
                    const all = ocr(480, 360, 960, 520);
                    const okBtn = pick(all, "确认");
                    if (okBtn) clickItem(okBtn);
                    else click(1100, 760);
                    await sleep(1700);
                }
                say("  → 已加入待制作列表: " + title);
                lastSetTitle = title;
                state[isIndoor ? "indoorTitle" : "outdoorTitle"] = title;
                state.lastSetTitle = title;
                state.phase = isIndoor ? "indoor" : "outdoor";
                if (settings) settings.lastSetTitle = title;
                saveState();
                phase = state.phase;

                click(1840, 48);
                await sleep(1100);
                click(1840, 48);
                await sleep(1100);
                await exitPlacement();
                return "FOUND:" + title;
            }

            if (btnText.indexOf("移除待制作列表") >= 0) {
                say("  → 套装「" + title + "」是当前已完成的待制作列表，跳过继续扫描");
                click(1840, 48);
                await sleep(1100);
                click(1760, 501);
                await sleep(1300);
                continue;
            }

            warn("  当前套装画面无法识别，跳过并翻到下一个套装");
            click(1840, 48);
            await sleep(1100);
            click(1760, 501);
            await sleep(1300);
        }

        warn("扫描过程异常结束");
        await exitPlacement();
        return "ERROR";
    }

    // ---------------- 主流程 ----------------
    async function finishLog(msg) {
        say(msg);
    }

    // 统一重置到壶内室外出生点：
    // 不管当前在哪（壶内、室内宅邸、秘境、大世界），都直接传送七天神像再地图进壶
    async function ensureOutdoorSpawn() {
        say("重置到室外出生点：先传送七天神像，再地图进壶");
        await leaveToHud();
        await gotoStatue();
        return await ensureAtSpawn();
    }

    // 到阿圆处收取家具 / 继续制作当前追踪中的套装
    // 返回 "CONTINUE"：当前追踪套装已全部获得，可继续检查室内外
    // 返回 "STOP"：今日流程应结束（已写好结束日志）
    async function craftAndFinishDay(tag) {
        if (!(await ensureOutdoorSpawn())) { await finishLog(tag + "：重置到室外出生点失败，结束"); return "STOP"; }
        if (!(await gotoAYuanFromSpawn())) { await finishLog(tag + "：未能到达阿圆并打开制作界面，结束"); return "STOP"; }
        const r = await processPendingList();
        if (r === "OVERFLOW") {
            await finishLog("道具数量超过上限，需人工清理背包（脚本不删除物品），任务结束");
            await leaveToHud();
            return "STOP";
        }
        if (r === "NO_BOTTLE" || r === "NO_BOTTLE_DISABLED") {
            await finishLog("仙速瓶不足或未开启加速，队列继续自然制作，今日结束");
            await leaveToHud();
            return "STOP";
        }
        if (r === "JOIN_FAILED") {
            await finishLog("加入制作失败（可能材料不足），任务结束");
            await leaveToHud();
            return "STOP";
        }
        if (r !== "SET_COMPLETE" && r !== "NO_PENDING") {
            await finishLog("处理待制作列表时遇到未预期情况，今日结束");
            await leaveToHud();
            return "STOP";
        }
        say("当前追踪家具已全部获得");
        return "CONTINUE";
    }

    async function main() {
        const today = todayStr();
        say("====== 每日流程启动，日期: " + today + "，当前阶段: " + phaseName(phase) + "，上次套装: " + (lastSetTitle || "无") + " ======");

        // 42 天省时模式判定（只有版本更新才可能新增套装）
        const idleMode = !!(state.idleUntil && today < state.idleUntil);
        if (state.idleUntil && today >= state.idleUntil) {
            say("42 天省时模式已到期（截止 " + state.idleUntil + "），恢复室内/室外套装检查");
            state.idleUntil = "";
            state.emptyCheckDates = [];
            state.phase = "outdoor";
            saveState();
            phase = state.phase;
        } else if (idleMode) {
            say("处于 42 天省时模式（至 " + state.idleUntil + "），今日只收取家具，不扫描套装");
        }

        // 1) 进壶 → 阿圆 → 先收取一次家具；若追踪中家具未做完则继续制作，然后今日结束
        if (await craftAndFinishDay("收取家具/继续制作") === "STOP") return;
        if (idleMode) {
            await finishLog("42 天省时模式：今日已收家具，不扫描室内外套装，任务结束");
            await leaveToHud();
            return;
        }
        if (!autoNextSet) {
            await finishLog("未开启自动切换套装，今日结束");
            await leaveToHud();
            return;
        }
        if (!(await leaveToHud())) { await finishLog("未能回到壶内主界面，结束"); return; }

        // 2) 当前追踪家具已全部获得：优先检查室外赠礼套装
        const out = await selectNextIncompleteSet(false);
        if (out.indexOf("FOUND:") === 0) {
            clearEmptyCheck();
            state.phase = "outdoor";
            saveState();
            phase = state.phase;
            say("发现室外未集齐套装「" + out.substring(6) + "」，开始制作");
            await craftAndFinishDay("新室外套装制作");
            return;
        }
        if (out !== "ALL_DONE") { await finishLog("室外套装检查失败，今日结束"); return; }

        // 3) 室外全部集齐后，再检查室内赠礼套装
        if (!(await ensureOutdoorSpawn())) { await finishLog("重置到室外出生点失败，结束"); return; }
        if (!(await enterIndoorFromSpawn())) { await finishLog("未能进入宅邸，结束"); return; }
        const ind = await selectNextIncompleteSet(true);
        if (ind.indexOf("FOUND:") === 0) {
            clearEmptyCheck();
            state.phase = "indoor";
            saveState();
            phase = state.phase;
            if (!(await exitIndoorToWorld())) { await finishLog("退出室内回大世界失败，结束"); return; }
            say("发现室内未集齐套装「" + ind.substring(6) + "」，开始制作");
            await craftAndFinishDay("新室内套装制作");
            return;
        }
        if (ind !== "ALL_DONE") { await finishLog("室内套装检查失败，今日结束"); return; }

        // 4) 室内外均无需要制作的：连续 2 天则进入 42 天省时模式
        const enteredIdle = recordEmptyCheck(today);
        if (enteredIdle) {
            await finishLog("连续 2 天检查室外与室内均无需要制作的套装，判定已全部完成；"
                + IDLE_DAYS + " 天内每日只收家具，下次检查日期: " + state.idleUntil);
        } else {
            await finishLog("今日室外与室内均无需要制作的套装（连续 "
                + state.emptyCheckDates.length + " 天），明日复查仍无则进入 "
                + IDLE_DAYS + " 天省时模式");
        }
    }

    try {
        await main();
    } catch (e) {
        log.error(TAG + " 报错停止：运行异常 - " + (e && e.message ? e.message : e));
    } finally {
        // 无论正常结束还是中途停止，最后都传送回须弥七天神像，让角色留在大世界
        try {
            await leaveToHud();
            await gotoStatue();
        } catch (e) {
            warn("传送回须弥七天神像失败: " + (e && e.message ? e.message : e));
        }
        log.info(TAG + " ==== 本次任务结束 ====");
    }
})();

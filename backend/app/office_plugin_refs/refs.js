/* 文献引用桥（v0.4.1）：隐形 ONLYOFFICE 插件。
 * 应用侧「文献」面板把插入/收集/改写任务 POST 到服务端任务箱（按文档会话键 doc_key 绑定）；
 * 本插件随编辑器自启动，轮询任务箱 → callCommand 在文档线程执行 Builder API → 结果回 POST。
 * - doc_key 从 info.documentCallbackUrl 解析（与页面侧 editorConfig.document.key 同值；
 *   info.documentId 是 DS 内部会话标识，与页面侧不同值——实测）
 * - 本地已完成 request_id 去重：回执丢失后重试不重复执行（重发缓存结果，幂等）
 * - ready 握手：init 后 postMessage 到顶层 + 轮询即服务端心跳（侧栏据此启用入口） */
(function () {
  "use strict";
  var SOURCE = "paper-studio-refs";
  var POLL_MS = 800;
  var docKey = null;
  var busy = false;
  var stopped = false;
  var done = {}; // request_id → 结果缓存（回执丢失重试时幂等重发）

  function report(step) {
    try {
      fetch("/api/office-plugin-refs/debug", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ step: String(step).slice(0, 180) })
      }).catch(function () { /* 调试回传失败不影响桥接 */ });
    } catch (e) { /* 同上 */ }
  }

  function apiBase() { return "/api/office-plugin-refs"; }

  function resolveDocKey() {
    // doc_key 必须与页面侧 editorConfig.document.key 同值。
    // info.documentId 是 DS 内部会话标识（每次打开都变，与页面侧不同值——实测）；
    // documentCallbackUrl 形如 {public}/api/office/callback/<pid>/<key>?cap=…，从中取 <key>。
    try {
      var info = window.Asc && window.Asc.plugin && window.Asc.plugin.info;
      if (!info) return null;
      var cb = String(info.documentCallbackUrl || "");
      var m = /\/api\/office\/callback\/([^\/\?]+)\/([^\\?\/]+)/.exec(cb);
      if (m) return decodeURIComponent(m[2]);
      if (typeof info.documentId === "string" && info.documentId) return info.documentId;
    } catch (e) { /* fallthrough */ }
    return null;
  }

  function fetchTask() {
    return fetch(apiBase() + "/task?doc_key=" + encodeURIComponent(docKey),
      { credentials: "same-origin", cache: "no-store", redirect: "error" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { return d && d.task ? d.task : null; });
  }

  function postResult(task, ok, data, error) {
    return fetch(apiBase() + "/result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ doc_key: docKey, request_id: task.request_id, ok: ok, data: data || null, error: error || null })
    }).catch(function () { /* 回执丢失：任务仍在箱内，本插件会再次 GET 并按 done 缓存幂等重发 */ });
  }

  // ---------- 文档操作：Builder 代码在 callCommand 沙箱内运行（可序列化、只许引用参数） ----------

  function builderInsertCitation() {
    // v0.4.1 实测：RunMacro 沙箱内 Range.AddText/AddElement(Sdt) 的修改**不落盘**
    // （rangeText 空、AddElement undefined、写入后 Search 不到）。因此插入一律走
    // 插件侧 executeMethod("PasteHtml")——落在用户真实光标处，与提案应用同一条写路径。
    var doc = Api.GetDocument();
    var sdtSupported = false;
    try {
      var p0 = doc.GetElement ? doc.GetElement(0) : null;
      sdtSupported = typeof Api.CreateInlineLvlSdt === "function" && !!p0 && typeof p0.GetAllSdt === "function";
    } catch (e) { sdtSupported = false; }
    return { ok: true, sdtSupported: sdtSupported };
  }

  function pasteViaPlugin(text, isHtml) {
    return new Promise(function (resolve) {
      var escaped = isHtml ? String(text)
        : String(text)
          .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
          .split(String.fromCharCode(10)).join("<br>");
      window.Asc.plugin.executeMethod("PasteHtml", [escaped], function (ret) {
        resolve({ ok: true, mode: "paste-html", ret: ret === undefined ? null : ret });
      });
    });
  }

  function builderInsertCitationLegacy(payload) {
    var doc = Api.GetDocument();
    var label = typeof payload.label === "string" ? payload.label.slice(0, 200) : "";
    if (!label) throw new Error("引用标签为空");
    var range = typeof doc.GetRangeBySelect === "function" ? doc.GetRangeBySelect() : null;
    if (!range) throw new Error("请先把光标放到要插入引用的正文位置");
    var mode = "plain";
    var sdtSupported = false;
    try {
      var p0 = doc.GetElement ? doc.GetElement(0) : null;
      sdtSupported = typeof Api.CreateInlineLvlSdt === "function" && !!p0 && typeof p0.GetAllSdt === "function";
    } catch (e) { sdtSupported = false; }
    if (sdtSupported) {
      try {
        var sdt = Api.CreateInlineLvlSdt();
        var run = Api.CreateRun();
        run.AddText(label);
        sdt.AddElement(0, run);
        sdt.SetTag("paper-ref:" + JSON.stringify(payload.rids));
        var placed = false;
        if (typeof range.AddElement === "function") {
          range.AddElement(sdt);
          placed = true;
        } else {
          var para = doc.GetCurrentParagraph();
          if (para && typeof para.AddElement === "function") {
            para.AddElement(sdt);
            placed = true;
          }
        }
        mode = placed ? "sdt" : "plain";
        if (!placed) range.AddText(label);
      } catch (e) {
        range.AddText(label);
        mode = "plain";
      }
    } else {
      range.AddText(label);
    }
    return { ok: true, mode: mode };
  }

  function builderCollectRefs(payload) {
    // v3（2026-11-16，P1-0-A）：v0.4.1 起插入走 PasteHtml 纯文本，文档里没有 paper-ref 内容控件
    // 可认——扫描静态引用文本 [n] / [n,m]（v2）+ 范围写法 [1-3]/[1–3]/[1—3] 及混合 [1, 3-5]（v3）。
    // - 范围仅接受合法小范围：端点均 1..999、end>=start、跨度<=100——[2020-2024] 一类年份/非法区间不展开；
    // - 同时递归扫描表格单元格内段落（GetRowsCount/GetRow/GetCell/GetContent，容错缺 API 时安全回退）；
    // - 返回 numbers（按出现顺序去重）、appear_order（正文首次出现顺序，供面板检出顺序标引倒置/断号）、
    //   in_table_count（表格内命中的引用标记组数，诊断用）；
    // - 遇「[参考文献-平台生成]」托管标记或独立「参考文献」/「References」标题段即停止：
    //   其后是文献表区，其自身编号不算正文引用。
    if (payload && payload.__diagnose) {
      var doc = Api.GetDocument();
      var out = { elements: typeof doc.GetElementsCount === "function" ? doc.GetElementsCount() : -1,
                  hasSearch: typeof doc.Search, paraTypes: [] };
      var n = out.elements;
      for (var i = 0; i < Math.min(n, 6); i += 1) {
        var el = doc.GetElement(i);
        out.paraTypes.push(el && el.GetClassType ? el.GetClassType() : "null");
      }
      var range = typeof doc.GetRangeBySelect === "function" ? doc.GetRangeBySelect() : null;
      out.rangeNull = !range;
      if (range) {
        out.hasAddElement = typeof range.AddElement;
        out.hasAddText = typeof range.AddText;
        out.rangeText = range.GetText ? String(range.GetText()).slice(0, 40) : null;
      }
      var para = typeof doc.GetCurrentParagraph === "function" ? doc.GetCurrentParagraph() : null;
      out.curPara = para ? (para.GetText ? String(para.GetText()).slice(0, 60) : "para?") : "null";
      out.hasCreateSdt = typeof Api.CreateInlineLvlSdt;
      if (typeof Api.CreateInlineLvlSdt === "function") {
        try {
          var sdt = Api.CreateInlineLvlSdt();
          out.sdtOk = !!sdt;
          out.sdtAddElement = sdt && typeof sdt.AddElement;
          out.sdtSetTag = sdt && typeof sdt.SetTag;
        } catch (e) { out.sdtErr = String((e && e.message) || e); }
      }
      return { ok: true, diag: out };
    }
    var doc = Api.GetDocument();
    var numbers = [];
    var appearOrder = [];
    var inTableCount = 0;
    var stoppedAt = "";
    // 单括号解析：逗号分 token；非数字 token（年份/文字标签）→ 整括号放弃；
    // 范围 token 端点倒序或跨度 >100 → 仅放弃该 token（其余 token 保留）
    function collectBracketNumbers(content) {
      var tokens = String(content).split(/\s*[,，]\s*/);
      var out = [];
      for (var t = 0; t < tokens.length; t += 1) {
        var tok = tokens[t].replace(/^\s+|\s+$/g, "");
        if (!tok) continue;
        if (/^[0-9]{1,3}$/.test(tok)) { out.push(parseInt(tok, 10)); continue; }
        var m = /^([0-9]{1,3})\s*[-–—−]\s*([0-9]{1,3})$/.exec(tok);
        if (!m) return [];
        var start = parseInt(m[1], 10), end = parseInt(m[2], 10);
        if (end < start || end - start > 100) continue;
        for (var v = start; v <= end; v += 1) out.push(v);
      }
      var valid = [];
      for (var k = 0; k < out.length; k += 1) if (out[k] >= 1 && out[k] <= 999) valid.push(out[k]);
      return valid;
    }
    function record(nums, fromTable) {
      if (fromTable) inTableCount += 1;
      for (var k = 0; k < nums.length; k += 1) {
        if (numbers.indexOf(nums[k]) === -1) numbers.push(nums[k]);
        if (appearOrder.indexOf(nums[k]) === -1) appearOrder.push(nums[k]);
      }
    }
    var re = /\[([0-9]{1,4}(?:\s*[,，\-–—−]\s*[0-9]{1,4})*)\]/g;
    function scanText(text, fromTable) {
      re.lastIndex = 0;
      var m = re.exec(text);
      while (m) {
        var nums = collectBracketNumbers(m[1]);
        if (nums.length) record(nums, fromTable);
        m = re.exec(text);
      }
    }
    function scanTable(table, fromTable, depth) {
      if (!table || depth > 4) return;
      try {
        var rows = typeof table.GetRowsCount === "function" ? table.GetRowsCount() : 0;
        for (var r = 0; r < rows; r += 1) {
          var row = typeof table.GetRow === "function" ? table.GetRow(r) : null;
          if (!row) continue;
          var cells = typeof row.GetCellsCount === "function" ? row.GetCellsCount() : 0;
          for (var c = 0; c < cells; c += 1) {
            var cell = typeof row.GetCell === "function" ? row.GetCell(c) : null;
            if (!cell) continue;
            var content = typeof cell.GetContent === "function" ? cell.GetContent() : null;
            if (content) scanContainer(content, fromTable, depth + 1);
          }
        }
      } catch (e) { /* 表格遍历失败按安全回退：保留已收集结果 */ }
    }
    function scanContainer(container, fromTable, depth) {
      if (!container || depth > 4) return;
      var n2 = typeof container.GetElementsCount === "function" ? container.GetElementsCount() : 0;
      for (var i2 = 0; i2 < n2; i2 += 1) {
        var el2 = typeof container.GetElement === "function" ? container.GetElement(i2) : null;
        if (!el2) continue;
        var type = "";
        try { type = typeof el2.GetClassType === "function" ? String(el2.GetClassType()) : ""; } catch (e2) { type = ""; }
        if (type === "table") { scanTable(el2, fromTable, depth + 1); continue; }
        if (typeof el2.GetText === "function") scanText(String(el2.GetText() || ""), fromTable);
      }
    }
    var n = typeof doc.GetElementsCount === "function" ? doc.GetElementsCount() : 0;
    for (var i = 0; i < n; i += 1) {
      var el = doc.GetElement(i);
      if (!el) continue;
      var cls = "";
      try { cls = typeof el.GetClassType === "function" ? String(el.GetClassType()) : ""; } catch (e3) { cls = ""; }
      if (cls === "table") { scanTable(el, true, 0); continue; }
      if (typeof el.GetText !== "function") continue;
      var text = String(el.GetText() || "");
      if (text.indexOf("[参考文献-平台生成]") === 0) { stoppedAt = "marker"; break; }
      var collapsed = text.replace(/\s+/g, "");
      if (collapsed === "参考文献" || collapsed.toLowerCase() === "references") { stoppedAt = "heading"; break; }
      scanText(text, false);
    }
    return { ok: true, numbers: numbers, appear_order: appearOrder, in_table_count: inTableCount, stopped_at: stoppedAt };
  }

  function builderSetBibliography(payload) {
    if (payload === undefined && typeof Asc !== "undefined" && Asc.scope) payload = Asc.scope.paperRefsPayload;
    payload = payload || {};
    // 托管块两端各有一个平台写入的标记段：删除边界由自己的文本界定。
    // 安全序（对照官方 plugin_base_api：RunMacro 只把异常转错误回执、不回滚文档，
    // 因此恢复必须自己做）：
    //   ① 只读预检（修订/批注/书签/托管区节点类型/恢复接口）——任何不满足，
    //      未做任何修改即返回；
    //   ② 托管块全结构快照（ToJSON/Api.ToJSON + JSON 有效性 + 节点类型）；
    //   ③ 预构建并校验新块（未落盘）；
    //   ④ 删除旧块——任一段失败，按快照原位恢复已删段落（逐段核验），报错不追加；
    //   ⑤ 追加新块——任一段失败，清理本次已插入节点并按快照恢复旧块，报错不假成功；
    //   ⑥ 终验：头标记/条目/尾标记逐段核对通过才返回 ok:true。
    var HEAD_PREFIX = "[参考文献-平台生成]";
    var TAIL_PREFIX = "[参考文献-平台生成]（完）";
    var doc = Api.GetDocument();
    var items = Array.isArray(payload.items) ? payload.items.slice(0, 500) : [];

    // 块外核验签名：类型必须一致；文本仅在双方都可得时才比较（表格等无 GetText 节点按类型核验）
    function nodeSig(el) {
      if (!el) return {type: "null", text: null};
      var type = typeof el.GetClassType === "function" ? String(el.GetClassType()) : "unknown";
      var text = typeof el.GetText === "function" ? String(el.GetText() || "") : null;
      return {type: type, text: text};
    }
    function sigMatch(a, b) {
      return a.type === b.type && (a.text === null || b.text === null || a.text === b.text);
    }

    // ---------- ① 定位托管块（只读）：区分 无标记 / 唯一完整一组 / 异常形态 ----------
    var count = typeof doc.GetElementsCount === "function" ? doc.GetElementsCount() : 0;
    var head = -1, tail = -1, headCount = 0, tailCount = 0;
    for (var i = 0; i < count; i += 1) {
      var el = doc.GetElement(i);
      if (!el || typeof el.GetText !== "function") continue;
      var t0 = String(el.GetText() || "");
      var isTail = t0.indexOf(TAIL_PREFIX) === 0;
      var isHead = !isTail && t0.indexOf(HEAD_PREFIX) === 0;
      if (isHead) { headCount += 1; if (head === -1) head = i; }
      if (isTail) { tailCount += 1; if (tail === -1) tail = i; }
    }
    var hasBlock = head >= 0 && tail > head;  // 唯一且完整的一组头尾才可自动替换
    if (tailCount > 1 || headCount > 1) {
      return {ok: false, code: "stale",
        message: "检测到重复的文献托管块标记（开始标记 " + headCount + " 个、结束标记 " + tailCount
          + " 个）——为避免误删正文，本次不做自动更新。请手动清理到仅剩一组完整的「[参考文献-平台生成]」标记段与「（完）」标记段后重试。"};
    }
    if (tail >= 0 && head === -1) {
      return {ok: false, code: "stale",
        message: "检测到孤立的结束标记（「（完）」标记段），未找到对应的开始标记——本次不做自动更新。请手动清理该标记段后重试。"};
    }
    if (head >= 0 && tail >= 0 && tail < head) {
      return {ok: false, code: "stale",
        message: "文献托管块标记顺序倒置（结束标记位于开始标记之前）——本次不做自动更新。请手动交换两标记段的位置后重试。"};
    }
    if (head >= 0 && tail === -1) {
      // 旧格式托管块（只有开始标记、没有结束标记）：无法确认块内段落归属，
      // 停止自动迁移并明确报错——避免把用户正文（如以 [2] 开头的段落）当条目删掉。
      return {ok: false, code: "stale",
        message: "检测到旧版参考文献块（只有开始标记、没有结束标记）——为避免误删正文，本次不做自动更新。"
          + "请手动删除旧块（从「[参考文献-平台生成]」标记段到条目末尾），删除后再点一次「更新参考文献表」，"
          + "即会写入带结束标记的新格式托管块；此后可放心一键更新。"};
    }

    // ---------- ② 只读预检（有旧块才需要删除类风险检查；接口检查始终需要） ----------
    var problems = [];
    if (typeof Api.FromJSON !== "function") problems.push("编辑器缺少 FromJSON 接口");
    if (typeof Api.CreateParagraph !== "function" || typeof Api.CreateRun !== "function") {
      problems.push("编辑器缺少段落构建接口");
    }
    if (hasBlock) {
      if (typeof doc.IsTrackRevisions === "function" && doc.IsTrackRevisions()) {
        problems.push("文档处于修订模式（托管块替换会丢失审阅锚点）");
      }
      if (typeof doc.GetAllComments === "function") {
        try {
          if (doc.GetAllComments().length > 0) problems.push("文档存在批注（跨段锚点无法随托管块迁移）");
        } catch (e) { problems.push("无法检查文档批注"); }
      } else problems.push("无法检查文档批注");
      var bm = doc.Document && doc.Document.Ru;
      if (bm && typeof bm.We === "function" && typeof bm.u_ === "function" && typeof bm.Eo === "function") {
        try {
          bm.We();
          for (var b = 0; b < bm.u_(); b += 1) {
            var bname = bm.Eo(b);
            if (bname && bname !== "_GoBack") { problems.push("文档存在书签（" + bname + "），锚点无法随托管块迁移"); break; }
          }
        } catch (e) { problems.push("无法检查文档书签"); }
      } else problems.push("无法检查文档书签");
      for (var z = head; z <= tail; z += 1) {
        var ze = doc.GetElement(z);
        var zt = ze && typeof ze.GetClassType === "function" ? ze.GetClassType() : "unknown";
        if (zt !== "paragraph") { problems.push("托管区含非段落节点（位置 " + z + "：" + zt + "）"); continue; }
        var canSerialize = (typeof Api.ToJSON === "function") || (typeof ze.ToJSON === "function");
        if (!canSerialize) problems.push("托管区段落缺少序列化接口（位置 " + z + "）");
        if (typeof ze.InsertParagraph !== "function") problems.push("托管区段落缺少插入接口（位置 " + z + "）");
      }
      if (typeof doc.AddElement !== "function") {
        problems.push("编辑器缺少按位置插入接口（原位写入与恢复都需要）");
      }
      if (head > 0) {
        var anchorEl = doc.GetElement(head - 1);
        // 前一节点是表格等无 InsertParagraph 的正常节点时，退回按位置 AddElement——不再拒绝（本轮审查问题 2）
        var anchorOk = !!anchorEl && typeof anchorEl.InsertParagraph === "function";
        if (!anchorOk && typeof doc.AddElement !== "function") {
          problems.push("托管块前一段缺少插入锚点接口且编辑器缺少按位置插入接口（位置 " + (head - 1) + "）");
        }
      }
    }
    if (problems.length) {
      return {ok: false, code: "stale",
        message: "无法安全更新参考文献表：" + problems.join("；") + "。本次未做任何修改。"};
    }

    // ---------- ③ 托管块全结构快照（含 JSON 有效性验证 + 未处理修订拒绝） ----------
    // 删除会连带丢弃块内修订锚点——存在未处理修订（reviewType/changes/prChange 等）
    // 时拒绝自动更新，不自动接受或拒绝修订，保证正文零修改。
    // 扫描有深度与节点数预算：**超预算一律按"无法证明安全"拒绝（fail-closed）**，
    // 不允许把没扫到的深层结构判为无修订。
    var REVISION_MAX_DEPTH = 12;
    var REVISION_MAX_NODES = 20000;
    function scanRevisionNoise(node, depth, budget) {
      if (depth > REVISION_MAX_DEPTH || budget.left <= 0) return "over";
      budget.left -= 1;
      if (!node || typeof node !== "object") return false;
      if (node.reviewType && node.reviewType !== "common") return true;
      if (node.changes && node.changes.length) return true;
      if (node.prChange || node.rPrChange || node.pPrChange) return true;
      for (var key in node) {
        if (Object.prototype.hasOwnProperty.call(node, key)) {
          var value = node[key];
          if (value && typeof value === "object") {
            if (Object.prototype.toString.call(value) === "[object Array]") {
              for (var idx = 0; idx < value.length; idx += 1) {
                var rArr = scanRevisionNoise(value[idx], depth + 1, budget);
                if (rArr) return rArr;  // true=有修订 / "over"=超预算，都上抛
              }
            } else {
              var rObj = scanRevisionNoise(value, depth + 1, budget);
              if (rObj) return rObj;
            }
          }
        }
      }
      return false;
    }
    var snapshot = [];
    if (hasBlock) {
      for (var s = head; s <= tail; s += 1) {
        var se = doc.GetElement(s);
        var json = typeof Api.ToJSON === "function" ? String(Api.ToJSON(se) || "") : String(se.ToJSON() || "");
        var parsed = null;
        try { parsed = JSON.parse(json); } catch (e) { /* 无效 JSON */ }
        if (!json || !parsed || (parsed.type && parsed.type !== "paragraph")) {
          return {ok: false, code: "stale",
            message: "托管块序列化异常（位置 " + s + "）——未做任何修改。请重试；若反复出现，请手动删除两标记段之间的旧条目后重试。"};
        }
        var budget = {left: REVISION_MAX_NODES};
        var scan = scanRevisionNoise(parsed, 0, budget);
        if (scan === "over") {
          return {ok: false, code: "stale",
            message: "托管块结构超出修订扫描预算（嵌套深度超过 " + REVISION_MAX_DEPTH
              + " 层或节点数超过 " + REVISION_MAX_NODES + "）——无法证明块内没有未处理修订，"
              + "本次拒绝自动更新（未做任何修改）。请手动核对该块或接受/拒绝全部修订后重试。"};
        }
        if (scan) {
          return {ok: false, code: "stale",
            message: "托管块内含未处理的修订记录——为保证正文零丢失，本次不做自动更新（未做任何修改）。"
              + "请在 Word 中接受或拒绝全部修订后重试。"};
        }
        var stag = "";
        try { stag = (typeof se.GetTag === "function" && se.GetTag()) || ""; } catch (e) { /* noop */ }
        snapshot.push({json: json, tag: stag === "paper-bibliography" ? "paper-bibliography" : null,
          text: typeof se.GetText === "function" ? String(se.GetText() || "") : ""});
      }
      // 块外内容快照（删除前基线）：head 之前与 tail 之后的所有节点。
      // 用「类型+文本（可能缺失）」签名而非纯文本——表格等无 GetText 的正常节点
      // 不能被当成核验失败（本轮审查问题 4）。nodeSig/sigMatch 定义在函数顶层。
      var outsideBefore = [];
      for (var o3 = 0; o3 < count; o3 += 1) {
        if (o3 >= head && o3 <= tail) continue;
        outsideBefore.push(nodeSig(doc.GetElement(o3)));
      }
    }

    // ---------- ④ 预构建并校验新块（纯内存，未落盘） ----------
    // 样式继承（P1-0-A）：从旧块首条文献段落安全尝试读取段落样式/字号/字体/行距——
    // 任何读取失败或接口缺失都按「无样式可继承」处理（新块保持默认样式），绝不因
    // 样式读取失败中断更新；沿用同样只在写入时逐项尝试，单项失败不阻断其余。
    var oldEntryStyle = null;
    if (hasBlock && tail - head >= 2) {
      oldEntryStyle = (function () {
        var st = { style: null, fontName: null, fontSize: null, spacing: null };
        try {
          var first = doc.GetElement(head + 1);
          if (!first) return st;
          if (typeof first.GetStyle === "function") {
            var s = first.GetStyle();
            if (s && typeof s === "object") st.style = s;
          }
          var run0 = typeof first.GetElement === "function" ? first.GetElement(0) : null;
          if (run0) {
            if (typeof run0.GetFontName === "function") {
              var fn = run0.GetFontName();
              if (typeof fn === "string" && fn) st.fontName = fn;
            }
            if (typeof run0.GetFontSize === "function") {
              var fs = run0.GetFontSize();
              if (typeof fs === "number" && fs > 0 && isFinite(fs)) st.fontSize = fs;
            }
          }
          if (typeof first.GetSpacingBetween === "function") {
            var sp = first.GetSpacingBetween();
            if (typeof sp === "number" && sp > 0 && isFinite(sp)) st.spacing = sp;
          }
        } catch (e) { /* 读取失败 = 无样式可继承 */ }
        return st;
      })();
    }
    var expected = [];
    var newParas = [];
    function buildPara(text, tag, withEntryStyle) {
      var para = Api.CreateParagraph();
      var run = Api.CreateRun();
      if (run.AddText(String(text).slice(0, 2000)) === false) throw new Error("Run.AddText 失败");
      if (withEntryStyle && oldEntryStyle) {
        try {
          if (oldEntryStyle.style && typeof para.SetStyle === "function") para.SetStyle(oldEntryStyle.style);
          if (oldEntryStyle.fontName && typeof run.SetFontName === "function") run.SetFontName(oldEntryStyle.fontName);
          if (oldEntryStyle.fontSize && typeof run.SetFontSize === "function") run.SetFontSize(oldEntryStyle.fontSize);
          if (oldEntryStyle.spacing && typeof para.SetSpacingBetween === "function") para.SetSpacingBetween(oldEntryStyle.spacing, "auto");
        } catch (e) { /* 单项样式沿用失败不阻断（保持默认样式） */ }
      }
      if (para.AddElement(run) === false) throw new Error("AddElement 失败");
      if (tag && typeof para.SetTag === "function") {
        try { para.SetTag(tag); } catch (e) { /* 块级 tag 不可用则跳过 */ }
      }
      return para;
    }
    try {
      newParas.push(buildPara(HEAD_PREFIX + "（由文献面板管理；删除此标记前请先在面板更新）", null, false));
      for (var m = 0; m < items.length; m += 1) {
        // CSL 纯文本条目以 "[1]\t…" 开头，DS 里制表符渲染为空导致编号与内容粘连——补一个空格
        newParas.push(buildPara(String(items[m]).replace(/^(\[\d+\])\s*/, "$1 "), "paper-bibliography", true));
      }
      newParas.push(buildPara(TAIL_PREFIX, null, false));
    } catch (e) {
      return {ok: false, code: "stale", message: "预构建新文献块失败：" + ((e && e.message) || e) + "。未做任何修改。"};
    }
    for (var v = 0; v < newParas.length; v += 1) {
      var expectedText = String(newParas[v].GetText());
      if (!expectedText) {
        return {ok: false, code: "stale", message: "预构建新文献块校验失败（第 " + (v + 1) + " 段为空）——未做任何修改。"};
      }
      expected.push(expectedText);
    }

    // ---------- ⑤ 原位替换：新块写入旧块位置（附录/正文位置保持不变） ----------
    // 顺序：删旧块 → 排走 DS 删除后自动保留的空段 → 在 head 原位逐段写入新块 → 终验
    // （新块+块外签名核对）。任一步失败：清理**仅本次写入的节点**并按快照恢复旧块；
    // 清理或恢复任一未完成 → 抛错保留现场，绝不报告「已恢复原状/无净变更」。
    var insertedOk = 0;  // 本次已成功落位并通过按位核验的新段数（失败清理只动这些节点）
    function removeRange(from, to) {
      for (var d = to; d >= from; d -= 1) {
        try {
          if (doc.GetElement(d).Delete() === false) {
            var err = new Error("Delete 返回 false（位置 " + d + "）");
            err.failIdx = d;
            throw err;
          }
        } catch (e1) {
          if (!e1 || e1.failIdx === undefined) {
            var wrapped = new Error("Delete 异常（位置 " + d + "）：" + ((e1 && e1.message) || e1));
            wrapped.failIdx = d;
            throw wrapped;
          }
          throw e1;
        }
      }
    }
    // 从 fromIdx 起按快照重建托管块（anchor 逐个后插），失败返回错误描述、成功返回 ""
    function restoreBlock(fromIdx) {
      var insertBase = doc.GetElementsCount();
      var anchor = fromIdx > 0 ? doc.GetElement(fromIdx - 1) : null;
      for (var r = fromIdx; r <= tail; r += 1) {
        var snap = snapshot[r - head];
        var rp = null;
        try { rp = Api.FromJSON(snap.json); } catch (e) { return "位置 " + r + " 反序列化异常：" + ((e && e.message) || e); }
        if (!rp || typeof rp.GetClassType !== "function" || rp.GetClassType() !== "paragraph") {
          return "位置 " + r + " 反序列化结果不是段落";
        }
        if (snap.tag && typeof rp.SetTag === "function") {
          try { rp.SetTag(snap.tag); } catch (e) { /* noop */ }
        }
        if (anchor && typeof anchor.InsertParagraph === "function") {
          var placed = anchor.InsertParagraph(rp, "after", true);
          if (!placed) return "位置 " + r + " InsertParagraph 失败";
        } else if (typeof doc.AddElement === "function") {
          doc.AddElement(r, rp);
        } else {
          return "位置 " + r + " 无可用插入接口";
        }
        var placedEl = doc.GetElement(r);
        if (!placedEl || typeof placedEl.GetText !== "function" || String(placedEl.GetText()) !== snap.text) {
          return "位置 " + r + " 恢复后内容与快照不符";
        }
        // 每次插入后核对节点数确实 +1（插入返回真但未落位的异常形态）
        if (doc.GetElementsCount() !== insertBase + (r - fromIdx) + 1) {
          return "位置 " + r + " 插入后节点数与预期不符";
        }
        anchor = placedEl;
      }
      for (var v2 = fromIdx; v2 <= tail; v2 += 1) {
        var elv = doc.GetElement(v2);
        if (!elv || typeof elv.GetText !== "function" || String(elv.GetText()) !== snapshot[v2 - head].text) {
          return "位置 " + v2 + " 恢复终验不符";
        }
      }
      return "";
    }
    // 排走 DS 的自动补位空段。**只处理一种形态**：删除后文档本应为空（块=整文档）时
    // DS 删一补一留下的空段——它不可移除也无需移除（按位写入会落在它之前），
    // 检测到"删除后数量未减"即停止。其余任何空段（含块后用户的格式空段，1 个或
    // 连续多个）都在预期节点数之内、属于用户内容，绝不删除（本轮审查问题 1）。
    function drainAutoEmpties(pos, extras) {
      var removed = 0;
      while (removed < extras) {
        var el = doc.GetElement(pos);
        if (!el) return "";
        var t2 = typeof el.GetText === "function" ? String(el.GetText() || "") : null;
        if (t2 === null || t2 !== "") {
          return "位置 " + pos + " 存在非空的 DS 补位节点——无法安全排空";
        }
        var beforeCount = doc.GetElementsCount();
        try {
          if (el.Delete() === false) return "DS 自动保留空段删除返回 false（位置 " + pos + "）";
        } catch (e2) {
          return "DS 自动保留空段删除异常（位置 " + pos + "）：" + ((e2 && e2.message) || e2);
        }
        removed += 1;
        if (doc.GetElementsCount() >= beforeCount && removed < extras) {
          return "DS 删一补一：剩余 " + (extras - removed) + " 个补位空段无法排尽";
        }
      }
      return "";
    }

    // 在 pos 原位逐段写入新块并按位核验；失败返回错误描述，insertedOk 记录已落位段数。
    // 前一节点是表格等无 InsertParagraph 的正常节点时，整段走按位置 AddElement（本轮审查问题 2）。
    function insertNewAt(pos) {
      var insertBase = doc.GetElementsCount();
      var anchor = pos > 0 ? doc.GetElement(pos - 1) : null;
      var useAnchor = !!(anchor && typeof anchor.InsertParagraph === "function");
      if (pos > 0 && !useAnchor && typeof doc.AddElement !== "function") {
        return "位置 " + (pos - 1) + " 缺少插入锚点接口且编辑器缺少按位置插入接口";
      }
      for (var a = 0; a < newParas.length; a += 1) {
        var placedEl = null;
        if (useAnchor) {
          var placed = anchor.InsertParagraph(newParas[a], "after", true);
          if (!placed) return "第 " + (a + 1) + " 段 InsertParagraph 失败";
          placedEl = placed && typeof placed === "object" ? placed : doc.GetElement(pos + a);
        } else {
          doc.AddElement(pos + a, newParas[a]);
          placedEl = doc.GetElement(pos + a);
        }
        if (doc.GetElementsCount() !== insertBase + a + 1) {
          return "第 " + (a + 1) + " 段插入后节点数与预期不符";  // 数量未增=未落位，不计入清理范围
        }
        insertedOk = a + 1;  // 已确认落位（无论内容校验是否通过，失败清理都必须包含它）
        if (!placedEl || typeof placedEl.GetText !== "function" || String(placedEl.GetText()) !== expected[a]) {
          return "第 " + (a + 1) + " 段写入校验失败";
        }
        if (useAnchor) anchor = placedEl;
      }
      return "";
    }

    // 只清理本次写入的节点 [fromPos, toPos]——绝不触碰其后的附录/正文（本轮审查问题 3）
    function cleanupInserted(fromPos, toPos) {
      for (var c2 = toPos; c2 >= fromPos; c2 -= 1) {
        try {
          if (doc.GetElement(c2).Delete() === false) return "Delete 返回 false（位置 " + c2 + "）";
        } catch (e3) { return String((e3 && e3.message) || e3); }
      }
      return "";
    }

    // 删除失败 → 原位恢复已删部分（此时新块尚未写入，恢复后无混合）
    var failIdx = -1, delErrMsg = "";
    if (hasBlock) {
      try {
        removeRange(head, tail);
      } catch (eDel) {
        failIdx = typeof eDel.failIdx === "number" ? eDel.failIdx : head;
        delErrMsg = (eDel && eDel.message) || "删除失败";
      }
      if (failIdx >= 0) {
        var restoreError = restoreBlock(failIdx + 1);
        if (restoreError) {
          // 恢复未完成：保留现场。自动保存/协同下「刷新不保存」不可靠——
          // 引导 Ctrl+Z 撤销核对并暂勿保存，而不是刷新。
          throw new Error("旧参考文献块清理失败且自动恢复未完成（清理：" + delErrMsg
            + "；恢复：" + restoreError + "）——请立即 Ctrl+Z 撤销本次操作并核对文末参考文献块，"
            + "撤销确认前请勿保存；然后把本提示反馈给管理员。");
        }
        return {ok: false, code: "stale",
          message: "旧参考文献块清理失败（" + delErrMsg + "）——已按快照恢复原状（逐段核验通过），未写入新块。"
            + "请重试；若反复出现，请手动删除两标记段之间的旧条目后重试。"};
      }
    }

    // 统一恢复：清理本次写入节点 + 按快照恢复旧块；任一未完成 → 抛错保留现场
    function rollbackInPlace(appendErrMsg) {
      var cleanupError = insertedOk > 0 ? cleanupInserted(head, head + insertedOk - 1) : "";
      var restoreError2 = cleanupError ? "未执行（清理未完成，为保现场不继续）" : restoreBlock(head);
      if (cleanupError || restoreError2) {
        throw new Error("新参考文献块写入失败（" + appendErrMsg + "）且清理/恢复未完成（清理："
          + (cleanupError || "完成") + "；恢复：" + (restoreError2 || "完成")
          + "）——请立即 Ctrl+Z 撤销本次操作并核对文末参考文献块，撤销确认前请勿保存；然后把本提示反馈给管理员。");
      }
      return {ok: false, code: "stale",
        message: "新参考文献块写入失败（" + appendErrMsg + "）——已清理本次写入节点并按快照恢复旧块"
          + "（逐段核验通过），附录与正文位置不变。请重试；若反复出现，请反馈管理员。"};
    }

    var writeError = "";
    if (hasBlock) {
      // 排空只发生在一种形态：删除后文档本应为空（head=0 且块后无任何内容），
      // DS 补位的空段才存在。expectedCount>0 时（块后有附录/用户空段/正文）一律不排——
      // 那些空段是用户内容（本轮审查问题 1）。
      var afterCount = count - tail - 1;
      var expectedCount = head + afterCount;
      var nowCount = doc.GetElementsCount();
      var drainErr = "";
      if (expectedCount === 0 && nowCount > 0) {
        drainErr = drainAutoEmpties(0, nowCount - expectedCount);
      }
      if (drainErr) {
        // 空段排走失败：按位写入会错位。先恢复旧块，再如实报告残留空段。
        var restoreError3 = restoreBlock(head);
        if (restoreError3) {
          throw new Error("参考文献块更新中止（" + drainErr + "）且自动恢复未完成（恢复：" + restoreError3
            + "）——请立即 Ctrl+Z 撤销本次操作并核对文末参考文献块，撤销确认前请勿保存；然后把本提示反馈给管理员。");
        }
        return {ok: false, code: "stale",
          message: "参考文献块更新中止（" + drainErr + "）——已按快照恢复旧块（逐段核验通过），"
            + "文档可能残留编辑器自动保留的空段，可在编辑器中手动删除。请重试；若反复出现，请反馈管理员。"};
      }
      // 插入与终验纳入统一恢复范围：任何异常（不只是返回 false）都走
      // 清理本次写入节点 + 按快照恢复旧块（本轮审查问题 3）。
      try {
        writeError = insertNewAt(head);
        if (!writeError) {
          // ---------- ⑥ 终验：新块逐段 + 块外（含表格等无 GetText 节点）签名核对 ----------
          for (var f = 0; f < newParas.length; f += 1) {
            var fe = doc.GetElement(head + f);
            if (!fe || typeof fe.GetText !== "function" || String(fe.GetText()) !== expected[f]) {
              writeError = "参考文献块写入校验失败（位置 " + (head + f) + "）";
              break;
            }
          }
          if (!writeError) {
            for (var qb = 0; qb < head; qb += 1) {
              if (!sigMatch(nodeSig(doc.GetElement(qb)), outsideBefore[qb])) {
                writeError = "块外内容核验不符（位置 " + qb + "）";
                break;
              }
            }
          }
          if (!writeError) {
            var afterBase = head + newParas.length;
            for (var qa = 0; qa < count - tail - 1; qa += 1) {
              if (!sigMatch(nodeSig(doc.GetElement(afterBase + qa)), outsideBefore[head + qa])) {
                writeError = "块外内容核验不符（位置 " + (afterBase + qa) + "）";
                break;
              }
            }
          }
        }
      } catch (eW) {
        writeError = "插入/终验异常：" + ((eW && eW.message) || eW);
      }
      if (writeError) return rollbackInPlace(writeError);
      return {ok: true, count: items.length, replaced: true};
    }

    // 无旧块：先探测独立「参考文献/References」标题段（仅作诊断回报）。-1=无标题；
    // -2=多个标题（歧义，不报告位置）；其余=唯一标题位置。插入契约保持文末追加——
    // 标题后无正文内容时文末追加即紧随标题；标题后已有内容时不在用户内容中间插入。
    var bibHeadingIndex = -1;
    for (var bh = 0; bh < count; bh += 1) {
      var be = doc.GetElement(bh);
      if (!be || typeof be.GetText !== "function") continue;
      var bt = String(be.GetText() || "").replace(/\s+/g, "");
      if (bt === "参考文献" || bt.toLowerCase() === "references") {
        if (bibHeadingIndex >= 0) { bibHeadingIndex = -2; break; }
        bibHeadingIndex = bh;
      }
    }
    // 首建写入文档末尾（语义即文末生成，无位置保持问题）；失败清理本次写入段
    var base = -1;
    var appendError = "";
    try {
      base = doc.GetElementsCount();
      for (var a2 = 0; a2 < newParas.length; a2 += 1) {
        if (typeof doc.Push === "function") doc.Push(newParas[a2]);
        else if (typeof doc.InsertParagraph === "function") doc.InsertParagraph(newParas[a2], "after", false);
        else throw new Error("无可用追加接口");
        var nowN = doc.GetElementsCount();
        var placedEl2 = nowN > 0 ? doc.GetElement(nowN - 1) : null;
        if (!placedEl2 || typeof placedEl2.GetText !== "function" || String(placedEl2.GetText()) !== expected[a2]) {
          throw new Error("第 " + (a2 + 1) + " 段写入校验失败");
        }
      }
    } catch (eApp) {
      appendError = (eApp && eApp.message) || "追加失败";
      var cleanupError2 = "";
      var nowN2 = doc.GetElementsCount();
      for (var c3 = nowN2 - 1; c3 >= base && c3 >= 0; c3 -= 1) {
        try {
          if (doc.GetElement(c3).Delete() === false) { cleanupError2 = "Delete 返回 false（位置 " + c3 + "）"; break; }
        } catch (e4) { cleanupError2 = String((e4 && e4.message) || e4); break; }
      }
      if (cleanupError2) {
        throw new Error("新参考文献块写入失败（" + appendError + "）且清理未完成（" + cleanupError2
          + "）——请立即 Ctrl+Z 撤销本次操作并核对文末参考文献块，撤销确认前请勿保存；然后把本提示反馈给管理员。");
      }
      return {ok: false, code: "stale",
        message: "新参考文献块追加失败（" + appendError + "）——已清理本次写入的段落，未做任何净变更。请重试；若反复出现，请反馈管理员。"};
    }
    return {ok: true, count: items.length, replaced: false, bib_heading: bibHeadingIndex};
  }

  // 捕获当前 Word 光标锚点（用于「论文写作」空光标生成：记录目标段落、段内精确位置、段内前后文与邻段上下文）
  function builderCaptureCursor(payload) {
    if (payload === undefined && typeof Asc !== "undefined" && Asc.scope) payload = Asc.scope.paperRefsPayload;
    var doc = Api.GetDocument();
    function normPara(raw) {
      return String(raw || "").replace(/\r\n$/, "").replace(/[\r\n]$/, "");
    }
    var count = typeof doc.GetElementsCount === "function" ? doc.GetElementsCount() : 0;
    var selRange = typeof doc.GetRangeBySelect === "function" ? doc.GetRangeBySelect() : null;
    var curPara = typeof doc.GetCurrentParagraph === "function" ? doc.GetCurrentParagraph() : null;
    if (!curPara && selRange && typeof selRange.GetParagraph === "function") {
      try {
        var ps = selRange.GetParagraph();
        if (ps && ps.length) curPara = ps[0];
      } catch (e) { /* noop */ }
    }
    var paraIndex = -1;
    var paraText = curPara && typeof curPara.GetText === "function" ? normPara(curPara.GetText()) : "";
    for (var i = 0; i < count; i += 1) {
      var el = doc.GetElement(i);
      if (curPara && el === curPara) {
        paraIndex = i;
        break;
      }
    }
    if (paraIndex === -1 && curPara && typeof curPara.GetInternalId === "function") {
      var wantId = curPara.GetInternalId();
      for (var m = 0; m < count; m += 1) {
        var em = doc.GetElement(m);
        if (em && typeof em.GetInternalId === "function" && em.GetInternalId() === wantId) {
          paraIndex = m;
          break;
        }
      }
    }
    if (paraIndex === -1 && paraText) {
      var hits = [];
      for (var j = 0; j < count; j += 1) {
        var el2 = doc.GetElement(j);
        if (el2 && typeof el2.GetText === "function" && normPara(el2.GetText()) === paraText) {
          hits.push(j);
        }
      }
      if (hits.length === 1) paraIndex = hits[0];
    }

    var inlineOffset = null;
    var inlineBefore = "";
    var inlineAfter = "";
    if (curPara && typeof curPara.GetRange === "function") {
      var pRange = null;
      try { pRange = curPara.GetRange(); } catch (e) { pRange = null; }
      var paraStart = pRange && typeof pRange.GetStartPos === "function" ? pRange.GetStartPos() : 0;
      var paraEnd = pRange && typeof pRange.GetEndPos === "function" ? pRange.GetEndPos() : paraText.length;

      if (paraText.length === 0) {
        inlineOffset = 0;
        inlineBefore = "";
        inlineAfter = "";
      } else {
        // ONLYOFFICE 10.0.0 实测：空光标下 doc.GetRangeBySelect().GetStartPos() 恒返回段首偏移，
        // 须用 doc.GetCurrentSentence("before"/"after") 获取真实段内光标前后文；
        // 有非空选区或模拟环境无 GetCurrentSentence 时再回退 selStart - paraStart。
        var sentBefore = "";
        var sentAfter = "";
        try {
          if (typeof doc.GetCurrentSentence === "function") {
            sentBefore = normPara(doc.GetCurrentSentence("before"));
            sentAfter = normPara(doc.GetCurrentSentence("after"));
          }
        } catch (e) { sentBefore = ""; sentAfter = ""; }

        var charPos = -1;
        if (sentBefore || sentAfter) {
          var combined = sentBefore + sentAfter;
          var idxAll = [];
          if (combined) {
            var pos0 = paraText.indexOf(combined);
            while (pos0 !== -1 && idxAll.length < 10) {
              idxAll.push(pos0 + sentBefore.length);
              pos0 = paraText.indexOf(combined, pos0 + 1);
            }
          }
          if (idxAll.length === 1) {
            charPos = idxAll[0];
          } else if (sentBefore && !sentAfter && paraText.slice(-sentBefore.length) === sentBefore) {
            charPos = paraText.length;
          } else if (!sentBefore && sentAfter && paraText.slice(0, sentAfter.length) === sentAfter) {
            charPos = 0;
          } else if (sentBefore) {
            var bHits = [];
            var bp = paraText.indexOf(sentBefore);
            while (bp !== -1 && bHits.length < 10) {
              bHits.push(bp + sentBefore.length);
              bp = paraText.indexOf(sentBefore, bp + 1);
            }
            if (bHits.length === 1) {
              charPos = bHits[0];
            } else if (bHits.length > 1 && sentAfter) {
              var narrowed = [];
              for (var bi = 0; bi < bHits.length; bi += 1) {
                if (paraText.slice(bHits[bi]).indexOf(sentAfter) === 0) narrowed.push(bHits[bi]);
              }
              if (narrowed.length === 1) charPos = narrowed[0];
            }
          } else if (sentAfter) {
            var aPos = paraText.indexOf(sentAfter);
            if (aPos !== -1 && paraText.indexOf(sentAfter, aPos + 1) === -1) {
              charPos = aPos;
            }
          }
        }

        if (charPos === -1 && selRange && typeof selRange.GetStartPos === "function") {
          var selStart = selRange.GetStartPos();
          var selEnd = typeof selRange.GetEndPos === "function" ? selRange.GetEndPos() : selStart;
          if (typeof selStart === "number" && selStart >= paraStart && selStart <= paraEnd) {
            if (selEnd > selStart || typeof doc.GetCurrentSentence !== "function") {
              charPos = Math.min(paraText.length, selStart - paraStart);
            }
          }
        }

        if (charPos >= 0) {
          inlineOffset = charPos;
          inlineBefore = paraText.slice(0, charPos);
          inlineAfter = paraText.slice(charPos);
        }
      }
    }

    function textAt(idx) {
      if (idx < 0 || idx >= count) return "";
      var e = doc.GetElement(idx);
      return e && typeof e.GetText === "function" ? normPara(e.GetText()) : "";
    }
    var before = paraIndex > 0 ? textAt(paraIndex - 1).slice(-400) : "";
    var after = paraIndex >= 0 && paraIndex + 1 < count ? textAt(paraIndex + 1).slice(0, 400) : "";
    return {
      ok: true,
      paragraph_index: paraIndex >= 0 ? paraIndex : null,
      paragraph_text: paraText.slice(0, 2000),
      inline_offset: inlineOffset,
      inline_before: inlineBefore.slice(-400),
      inline_after: inlineAfter.slice(0, 400),
      context_before: before,
      context_after: after,
      offset: inlineOffset
    };
  }

  // 定位与严格撤销（Builder 侧）：
  // 1) 插入型提案（insert=true）：校验并恢复原段内光标位置（单行/多段均在段内光标处写入，绝不退化成 InsertParagraph after）；
  //    原位置已变化/歧义则保持正文不变并返回 relocate_needed/ambiguous；旧提案缺段内位置返回 missing_anchor。
  // 2) 严格撤销（undo=true & undo_insert=true）：仅移除本次插入的内容（单行删段内精确范围，多段删跨段插入范围并复原拆分句），
  //    遇到相同文本歧义或后续人工修改则拒绝撤销，绝不猜测位置、删整段或覆盖作者修改。
  // 3) 替换型提案：原文全文唯一精确检索（保留原有行为）。
  function builderLocateOriginal(payload) {
    if (payload === undefined && typeof Asc !== "undefined" && Asc.scope) payload = Asc.scope.paperRefsPayload;
    payload = payload || {};
    var doc = Api.GetDocument();

    function normPara(raw) {
      return String(raw || "").replace(/\r\n$/, "").replace(/[\r\n]$/, "");
    }
    var count = typeof doc.GetElementsCount === "function" ? doc.GetElementsCount() : 0;
    function getParaText(idx) {
      if (idx < 0 || idx >= count) return "";
      var el = doc.GetElement(idx);
      return el && typeof el.GetText === "function" ? normPara(el.GetText()) : "";
    }
    function rangeText(para, start, end, fallbackFull) {
      if (end <= start) return "";
      try {
        var r = para.GetRange(start, end);
        if (r && typeof r.GetText === "function") return normPara(r.GetText());
      } catch (e) { /* fallback */ }
      return typeof fallbackFull === "string" ? fallbackFull.slice(start, end) : "";
    }
    function paraSpanOf(para, fallbackText) {
      if (para && typeof para.GetRange === "function") {
        try {
          var pr = para.GetRange();
          if (pr && typeof pr.GetStartPos === "function" && typeof pr.GetEndPos === "function") {
            var sp = pr.GetEndPos() - pr.GetStartPos();
            if (sp >= 0) return sp;
          }
        } catch (e) { /* fallback */ }
      }
      return fallbackText.length;
    }
    // 将字符串索引映射到 ONLYOFFICE 段内 GetRange 坐标（兼容含公式/链接/上标引用的段落）
    function charIdxToRangePos(para, pSpan, pText, targetCharIdx) {
      if (targetCharIdx <= 0) return 0;
      if (targetCharIdx >= pText.length) return pSpan;
      if (pSpan === pText.length) {
        if (rangeText(para, 0, targetCharIdx, pText).length === targetCharIdx) return targetCharIdx;
      }
      var lo = 0, hi = pSpan;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        var len = rangeText(para, 0, mid, pText).length;
        if (len < targetCharIdx) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }
    function findAllInString(hay, needle) {
      var out = [];
      if (!needle) return out;
      var at = hay.indexOf(needle);
      while (at !== -1 && out.length < 50) {
        out.push(at);
        at = hay.indexOf(needle, at + 1);
      }
      return out;
    }
    function paraDocStartOf(idx) {
      var el = doc.GetElement(idx);
      if (el && typeof el.GetRange === "function") {
        try {
          var r = el.GetRange();
          if (r && typeof r.GetStartPos === "function") return r.GetStartPos();
        } catch (e) { /* fallback */ }
      }
      var total = 0;
      for (var pi = 0; pi < idx; pi += 1) {
        var elP = doc.GetElement(pi);
        var txtP = elP && typeof elP.GetText === "function" ? normPara(elP.GetText()) : "";
        total += txtP.length + 1;
      }
      return total;
    }
    function neighborsMatch(idx, wantBefore, wantAfter, endIdx) {
      var tailIdx = typeof endIdx === "number" ? endIdx : idx;
      var bOk = !wantBefore || getParaText(idx - 1).slice(-wantBefore.length) === wantBefore;
      var aOk = !wantAfter || getParaText(tailIdx + 1).slice(0, wantAfter.length) === wantAfter;
      return bOk && aOk;
    }

    // ---------- A. 严格撤销插入型提案（只移除本次插入内容，绝不猜位置或删整段） ----------
    if (payload.undo === true && payload.undo_insert === true) {
      var appliedText = typeof payload.applied_text === "string"
        ? payload.applied_text
        : (typeof payload.original_text === "string" ? payload.original_text : "");
      if (!appliedText) {
        return { ok: false, reason: "invalid", error: "缺少待撤销的已写入正文" };
      }
      var uInlineBefore = typeof payload.inline_before === "string" ? payload.inline_before : "";
      var uInlineAfter = typeof payload.inline_after === "string" ? payload.inline_after : "";
      var uCtxBefore = typeof payload.context_before === "string" ? payload.context_before : "";
      var uCtxAfter = typeof payload.context_after === "string" ? payload.context_after : "";
      var uParaText = typeof payload.paragraph_text === "string" ? normPara(payload.paragraph_text) : "";
      var hasUndoContext = uInlineBefore.length > 0 || uInlineAfter.length > 0 || uParaText.length > 0
        || typeof payload.inline_offset === "number";
      if (!hasUndoContext) {
        return { ok: false, reason: "not_found", error: "缺少段内撤销上下文，为避免误删正文请使用 Ctrl+Z 手动撤销" };
      }
      var lines = appliedText.replace(/\r\n/g, "\n").split("\n");
      if (lines.length === 1) {
        var singleCands = [];
        var wantSub = uInlineBefore + lines[0] + uInlineAfter;
        for (var si = 0; si < count; si += 1) {
          if (!neighborsMatch(si, uCtxBefore, uCtxAfter)) continue;
          var spText = getParaText(si);
          var spEl = doc.GetElement(si);
          var spSpan = paraSpanOf(spEl, spText);
          if (wantSub) {
            // 若记录了原整段文本且段内前后文覆盖整段，要求严格匹配防止覆盖作者后续修改
            if (uParaText && (uInlineBefore + uInlineAfter) === uParaText && spText !== wantSub) {
              continue;
            }
            var hits = findAllInString(spText, wantSub);
            for (var hi = 0; hi < hits.length; hi += 1) {
              var sChar = hits[hi] + uInlineBefore.length;
              var eChar = sChar + lines[0].length;
              singleCands.push({
                idx: si,
                el: spEl,
                span: spSpan,
                text: spText,
                startPos: charIdxToRangePos(spEl, spSpan, spText, sChar),
                endPos: charIdxToRangePos(spEl, spSpan, spText, eChar),
                expectedAfter: spText.slice(0, sChar) + spText.slice(eChar)
              });
            }
          } else if (uParaText === "" && spText === lines[0]) {
            singleCands.push({
              idx: si,
              el: spEl,
              span: spSpan,
              text: spText,
              startPos: 0,
              endPos: spSpan,
              expectedAfter: ""
            });
          }
        }
        if (singleCands.length === 0) {
          return { ok: false, reason: "not_found", error: "插入位置或周边正文已被修改，无法安全自动撤销（已保留当前正文）" };
        }
        if (singleCands.length > 1) {
          return { ok: false, reason: "ambiguous", error: "文档中存在多处相同的候选文本，无法唯一确认撤销位置（已保留当前正文）" };
        }
        var target = singleCands[0];
        var delRng = target.el.GetRange(target.startPos, target.endPos);
        if (!delRng || typeof delRng.Delete !== "function") {
          return { ok: false, reason: "error", error: "当前编辑器不支持段内范围删除，请使用 Ctrl+Z 撤销" };
        }
        var deleted = delRng.Delete();
        var afterUndoText = normPara(target.el.GetText());
        if (deleted === false || afterUndoText !== target.expectedAfter) {
          return { ok: false, reason: "error", error: "段内撤销未生效或核验不符，请检查正文" };
        }
        return { ok: true, mode: "undo-inline", restored_text: afterUndoText };
      }

      // 多段插入的严格撤销：仅删除本次插入的多段文本与段落分隔，把后半句原样拼回前半句
      var kLen = lines.length;
      var multiCands = [];
      for (var mi = 0; mi <= count - kLen; mi += 1) {
        if (!neighborsMatch(mi, uCtxBefore, uCtxAfter, mi + kLen - 1)) continue;
        var firstT = getParaText(mi);
        var lastT = getParaText(mi + kLen - 1);
        var firstTail = uInlineBefore + lines[0];
        var lastHead = lines[kLen - 1] + uInlineAfter;
        var firstOk = uParaText && (uInlineBefore + uInlineAfter) === uParaText
          ? (firstT === firstTail)
          : (firstTail ? firstT.slice(-firstTail.length) === firstTail : firstT === "");
        var lastOk = uParaText && (uInlineBefore + uInlineAfter) === uParaText
          ? (lastT === lastHead)
          : (lastHead ? lastT.slice(0, lastHead.length) === lastHead : lastT === "");
        if (!firstOk || !lastOk) continue;
        var midOk = true;
        for (var mm = 1; mm < kLen - 1; mm += 1) {
          if (getParaText(mi + mm) !== lines[mm]) { midOk = false; break; }
        }
        if (!midOk) continue;
        multiCands.push({ startIdx: mi, endIdx: mi + kLen - 1, firstT: firstT, lastT: lastT });
      }
      if (multiCands.length === 0) {
        return { ok: false, reason: "not_found", error: "多段插入区域或其前后正文已被修改，无法安全自动撤销（已保留当前正文）" };
      }
      if (multiCands.length > 1) {
        return { ok: false, reason: "ambiguous", error: "存在多处匹配的多段文本，无法唯一确认撤销位置（已保留当前正文）" };
      }
      var mc = multiCands[0];
      var firstEl = doc.GetElement(mc.startIdx);
      var lastEl = doc.GetElement(mc.endIdx);
      var firstSpan = paraSpanOf(firstEl, mc.firstT);
      var lastSpan = paraSpanOf(lastEl, mc.lastT);
      var startCharInFirst = mc.firstT.length - lines[0].length;
      var endCharInLast = lines[kLen - 1].length;
      var expectedRestored = mc.firstT.slice(0, startCharInFirst) + mc.lastT.slice(endCharInLast);

      // 分步精确撤销（避免跨段 GetStartPos 偏移误差）：
      // 1) 仅删除前半段末尾插入的 lines[0]（保留前半段所有加粗/链接/公式等原有节点）
      if (lines[0].length > 0) {
        var fStart = charIdxToRangePos(firstEl, firstSpan, mc.firstT, startCharInFirst);
        var fEnd = charIdxToRangePos(firstEl, firstSpan, mc.firstT, mc.firstT.length);
        var fRng = firstEl.GetRange(fStart, fEnd);
        if (!fRng || typeof fRng.Delete !== "function" || fRng.Delete() === false) {
          return { ok: false, reason: "error", error: "无法精确移除多段撤销的首段插入内容，请使用 Ctrl+Z" };
        }
      }
      // 2) 仅删除末段开头插入的 lines[kLen - 1]（保留后半段所有引用/公式/链接/格式）
      if (lines[kLen - 1].length > 0) {
        var lEnd = charIdxToRangePos(lastEl, lastSpan, mc.lastT, endCharInLast);
        var lRng = lastEl.GetRange(0, lEnd);
        if (!lRng || typeof lRng.Delete !== "function" || lRng.Delete() === false) {
          return { ok: false, reason: "error", error: "无法精确移除多段撤销的末段插入内容，请使用 Ctrl+Z" };
        }
      }
      // 3) 从后往前删除中间插入的新段落（保留末段自身，避免复制丢失 OMML 公式等特殊对象）
      for (var delIdx = mc.endIdx - 1; delIdx > mc.startIdx; delIdx -= 1) {
        var delEl = doc.GetElement(delIdx);
        if (delEl && typeof delEl.Delete === "function") delEl.Delete();
      }
      // 4) 将光标移到末段开头并左选 1 步（精确选中段落分隔符）后删除，等价于 Backspace 合并两段：
      //    完整保留前半段与后半段全部格式、超链接、引用与 OMML 公式
      var tailEl = doc.GetElement(mc.startIdx + 1);
      var merged = false;
      if (tailEl && typeof tailEl.GetRange === "function"
          && typeof doc.MoveCursorLeft === "function"
          && typeof doc.GetRangeBySelect === "function") {
        if (typeof doc.RemoveSelection === "function") {
          try { doc.RemoveSelection(); } catch (e) { /* noop */ }
        }
        var tailRange = tailEl.GetRange();
        if (tailRange && typeof tailRange.MoveCursorToPos === "function" && tailRange.MoveCursorToPos(0)) {
          doc.MoveCursorLeft(1, true);
          var breakRng = doc.GetRangeBySelect();
          if (breakRng && typeof breakRng.Delete === "function" && breakRng.Delete() !== false) {
            merged = true;
          }
        }
      }
      if (!merged && tailEl) {
        // 兜底（模拟环境无 MoveCursorLeft）：按节点复制到首段并删尾段
        var lastChildCount = typeof tailEl.GetElementsCount === "function" ? tailEl.GetElementsCount() : 0;
        for (var lc = 0; lc < lastChildCount; lc += 1) {
          var child = tailEl.GetElement(lc);
          if (!child) continue;
          var cloned = typeof child.Copy === "function" ? child.Copy() : null;
          if (cloned && typeof firstEl.Push === "function") firstEl.Push(cloned);
        }
        if (typeof tailEl.Delete === "function") tailEl.Delete();
      }
      var newCount = doc.GetElementsCount();
      var newFirstText = getParaText(mc.startIdx);
      if (newCount !== count - (kLen - 1) || newFirstText !== expectedRestored) {
        return { ok: false, reason: "error", error: "多段撤销后核验不符（现段数 " + newCount + "，正文：" + newFirstText.slice(0, 60) + "）" };
      }
      return { ok: true, mode: "undo-multi", restored_text: newFirstText };
    }

    // ---------- B. 插入型提案（论文写作）：严格恢复段内原光标位置 ----------
    var isInsert = payload.insert === true || payload.original_text === "";
    if (isInsert) {
      var suggested = typeof payload.suggested_text === "string" ? payload.suggested_text : "";
      if (!suggested || suggested.length > 20000) {
        return { ok: false, reason: "invalid", error: "待插入正文为空或超长" };
      }
      if (payload.force_cursor === true) {
        var curP = typeof doc.GetCurrentParagraph === "function" ? doc.GetCurrentParagraph() : null;
        var curIdx = -1;
        for (var ci = 0; ci < count; ci += 1) {
          if (curP && doc.GetElement(ci) === curP) { curIdx = ci; break; }
        }
        return {
          ok: true,
          mode: "paste-inline",
          force_cursor: true,
          paragraph_index: curIdx,
          before_doc_count: count,
          before_para_text: curIdx >= 0 ? getParaText(curIdx) : ""
        };
      }

      var wantInlineOffset = typeof payload.inline_offset === "number" && payload.inline_offset >= 0
        ? payload.inline_offset
        : null;
      var wantInlineBefore = typeof payload.inline_before === "string" ? payload.inline_before : "";
      var wantInlineAfter = typeof payload.inline_after === "string" ? payload.inline_after : "";
      var wantParaText = typeof payload.paragraph_text === "string" ? normPara(payload.paragraph_text) : "";
      var wantBefore = typeof payload.context_before === "string" ? payload.context_before : "";
      var wantAfter = typeof payload.context_after === "string" ? payload.context_after : "";

      // 旧提案缺少段内位置（例如只存了段落索引或无锚点）：拒绝猜测，要求显式手动定位光标
      var hasInlineAnchor = wantInlineOffset !== null || wantInlineBefore.length > 0 || wantInlineAfter.length > 0;
      if (!hasInlineAnchor) {
        return {
          ok: false,
          reason: "missing_anchor",
          error: "该旧提案缺少段内光标位置，请将光标移至目标位置后点击「在当前光标处插入」"
        };
      }

      function findInlinePosInPara(para, pText) {
        var pSpan = paraSpanOf(para, pText);
        // 1) 优先按记录的段内坐标精确校验前后文
        if (wantInlineOffset !== null && wantInlineOffset <= pSpan) {
          var bAt = wantInlineOffset === 0 ? "" : rangeText(para, 0, wantInlineOffset, pText);
          var aAt = wantInlineOffset >= pSpan ? "" : rangeText(para, wantInlineOffset, pSpan, pText);
          var bOk = wantInlineBefore ? bAt.slice(-wantInlineBefore.length) === wantInlineBefore : (wantInlineOffset === 0);
          var aOk = wantInlineAfter ? aAt.slice(0, wantInlineAfter.length) === wantInlineAfter : (wantInlineOffset === pSpan);
          var emptyOk = (wantInlineBefore || wantInlineAfter) ? true : (pText === wantParaText);
          if (bOk && aOk && emptyOk) {
            return [wantInlineOffset];
          }
        }
        // 2) 段前文字微调导致偏移移动时，按段内前后文唯一拼接定位
        if (wantInlineBefore && wantInlineAfter) {
          var combined = wantInlineBefore + wantInlineAfter;
          var chHits = findAllInString(pText, combined);
          var mapped = [];
          for (var z = 0; z < chHits.length; z += 1) {
            mapped.push(charIdxToRangePos(para, pSpan, pText, chHits[z] + wantInlineBefore.length));
          }
          return mapped;
        }
        if (wantInlineBefore && !wantInlineAfter) {
          if (pText.slice(-wantInlineBefore.length) === wantInlineBefore) return [pSpan];
          return [];
        }
        if (!wantInlineBefore && wantInlineAfter) {
          if (pText.slice(0, wantInlineAfter.length) === wantInlineAfter) return [0];
          return [];
        }
        return [];
      }

      var cands = [];
      for (var k = 0; k < count; k += 1) {
        if (!neighborsMatch(k, wantBefore, wantAfter)) continue;
        var elK = doc.GetElement(k);
        var txtK = getParaText(k);
        var positions = findInlinePosInPara(elK, txtK);
        for (var pi2 = 0; pi2 < positions.length; pi2 += 1) {
          cands.push({ idx: k, el: elK, pos: positions[pi2], text: txtK, exactPara: wantParaText ? (txtK === wantParaText) : true });
        }
      }
      // 多处命中时仅当唯一一处严格匹配原整段文本才消歧；若仍多处相同，拒绝猜测
      if (cands.length > 1) {
        var exactOnly = [];
        for (var e2 = 0; e2 < cands.length; e2 += 1) {
          if (cands[e2].exactPara) exactOnly.push(cands[e2]);
        }
        if (exactOnly.length === 1) cands = exactOnly;
      }
      if (cands.length === 0) {
        return {
          ok: false,
          reason: "relocate_needed",
          error: "原段内光标位置已变化且无法唯一确认，正文未作修改，请将光标移至目标位置后重新定位插入"
        };
      }
      if (cands.length > 1) {
        return {
          ok: false,
          reason: "ambiguous",
          error: "文档中存在多处相同的目标位置，无法唯一确认插入点，正文未作修改，请手动定位光标后插入"
        };
      }

      var chosen = cands[0];
      var tRange = chosen.el && typeof chosen.el.GetRange === "function" ? chosen.el.GetRange() : null;
      if (!tRange || typeof tRange.MoveCursorToPos !== "function") {
        return { ok: false, reason: "relocate_needed", error: "当前编辑器不支持段内光标定位，请手动定位光标后插入" };
      }
      if (typeof doc.RemoveSelection === "function") {
        try { doc.RemoveSelection(); } catch (e) { /* noop */ }
      }
      var moved = tRange.MoveCursorToPos(chosen.pos);
      var curAfterMove = typeof doc.GetCurrentParagraph === "function" ? doc.GetCurrentParagraph() : null;
      var samePara = !curAfterMove || curAfterMove === chosen.el
        || (typeof curAfterMove.GetText === "function" && normPara(curAfterMove.GetText()) === chosen.text);
      var sentOk = true;
      if (typeof doc.GetCurrentSentence === "function" && (wantInlineBefore || wantInlineAfter)) {
        try {
          var vBefore = normPara(doc.GetCurrentSentence("before"));
          var vAfter = normPara(doc.GetCurrentSentence("after"));
          if (wantInlineBefore && vBefore && wantInlineBefore.slice(-vBefore.length) !== vBefore && vBefore.slice(-wantInlineBefore.length) !== wantInlineBefore) {
            sentOk = false;
          }
          if (wantInlineAfter && vAfter && wantInlineAfter.slice(0, vAfter.length) !== vAfter && vAfter.slice(0, wantInlineAfter.length) !== wantInlineAfter) {
            sentOk = false;
          }
        } catch (e) { /* ignore */ }
      }
      if (!moved || !samePara || !sentOk) {
        return {
          ok: false,
          reason: "relocate_needed",
          error: "段内光标恢复核验失败，正文未作修改，请手动定位光标后插入"
        };
      }
      return {
        ok: true,
        mode: "paste-inline",
        paragraph_index: chosen.idx,
        inline_offset: chosen.pos,
        before_doc_count: count,
        before_para_text: chosen.text,
        inline_before: wantInlineBefore,
        inline_after: wantInlineAfter
      };
    }

    // ---------- C. 替换型提案（非插入）：原文全文精确检索 ----------
    var original = typeof payload.original_text === "string" ? payload.original_text : "";
    if (!original || original.length > 20000) return { ok: false, reason: "invalid", error: "提案文本为空或超长" };
    var ranges = typeof doc.Search === "function" ? doc.Search(original, true) : null;
    if (!ranges) return { ok: false, reason: "no_search", error: "当前编辑器不支持文本检索，无法安全定位" };
    if (!ranges.length) return { ok: false, reason: "not_found" };
    if (ranges.length > 1) return { ok: false, reason: "ambiguous" };
    var range = ranges[0];
    var paraCount = 1;
    try {
      paraCount = range.GetParagraph ? (range.GetParagraph().length || 1) : 1;
    } catch (e) { paraCount = 1; }
    if (paraCount > 1) return { ok: false, reason: "multi_paragraph" };
    try { if (typeof range.Select === "function") range.Select(); } catch (e) { /* 选不中也继续（PasteHtml 落在光标处） */ }
    return { ok: true };
  }

  // 写入后核验（Builder 侧）：只有正文实际按预期落盘才确认成功，否则阻止提案记为「已采纳」
  function builderVerifyInlineInsert(payload) {
    if (payload === undefined && typeof Asc !== "undefined" && Asc.scope) payload = Asc.scope.paperRefsPayload;
    payload = payload || {};
    var doc = Api.GetDocument();
    function normPara(raw) {
      return String(raw || "").replace(/\r\n$/, "").replace(/[\r\n]$/, "");
    }
    var count = typeof doc.GetElementsCount === "function" ? doc.GetElementsCount() : 0;
    function getParaText(idx) {
      if (idx < 0 || idx >= count) return "";
      var el = doc.GetElement(idx);
      return el && typeof el.GetText === "function" ? normPara(el.GetText()) : "";
    }
    var suggested = typeof payload.suggested_text === "string" ? payload.suggested_text.replace(/\r\n/g, "\n") : "";
    var lines = suggested.split("\n");
    var beforeCount = typeof payload.before_doc_count === "number" ? payload.before_doc_count : -1;
    var pIdx = typeof payload.paragraph_index === "number" ? payload.paragraph_index : -1;
    var iBefore = typeof payload.inline_before === "string" ? payload.inline_before : "";
    var iAfter = typeof payload.inline_after === "string" ? payload.inline_after : "";

    if (payload.force_cursor === true) {
      var probe = lines[0] || suggested;
      for (var fi = 0; fi < count; fi += 1) {
        if (getParaText(fi).indexOf(probe) !== -1) {
          return { ok: true, mode: "paste-inline-cursor", count: count };
        }
      }
      return { ok: false, reason: "write_failed", error: "光标处插入后未在正文中检测到写入内容" };
    }

    if (lines.length === 1) {
      // 单行建议必须插在原段内，绝不能另起新段
      if (beforeCount >= 0 && count !== beforeCount) {
        return { ok: false, reason: "write_failed", error: "单行建议意外改变了段落数（原 " + beforeCount + "，现 " + count + "）" };
      }
      var curText = pIdx >= 0 ? getParaText(pIdx) : "";
      var expectedPiece = iBefore + lines[0] + iAfter;
      if (expectedPiece && curText.indexOf(expectedPiece) === -1) {
        return { ok: false, reason: "write_failed", error: "段内插入结果核验不符，当前段正文：" + curText.slice(0, 80) };
      }
      return { ok: true, mode: "paste-inline", paragraph_index: pIdx, paragraph_text: curText };
    }

    // 多段建议：原段按光标拆分为前半段 + 首行、中间行、末行 + 后半段
    var expectedCount = beforeCount >= 0 ? (beforeCount + lines.length - 1) : -1;
    if (expectedCount >= 0 && count !== expectedCount) {
      return { ok: false, reason: "write_failed", error: "多段插入后段落数不符（预期 " + expectedCount + "，实际 " + count + "）" };
    }
    var firstText = pIdx >= 0 ? getParaText(pIdx) : "";
    var lastText = pIdx >= 0 ? getParaText(pIdx + lines.length - 1) : "";
    var firstExpect = iBefore + lines[0];
    var lastExpect = lines[lines.length - 1] + iAfter;
    if (firstExpect && firstText.slice(-firstExpect.length) !== firstExpect) {
      return { ok: false, reason: "write_failed", error: "多段插入前半段核验不符" };
    }
    if (lastExpect && lastText.slice(0, lastExpect.length) !== lastExpect) {
      return { ok: false, reason: "write_failed", error: "多段插入后半段核验不符" };
    }
    return { ok: true, mode: "paste-multi", paragraph_index: pIdx, count: count };
  }

  // 定稿前清理托管标记（strip-bib-markers，P1-0-A）：仅删除唯一一组头标记段与「（完）」尾标记段，
  // 中间的 [1] … 参考文献条目原样保留。任何异常形态（无标记/孤立/重复/倒置/修订模式/标记段含修订
  // 痕迹/接口缺失）一律 fail-closed 拒绝，未做任何修改即返回；删除后逐项核验，失败按快照原位恢复。
  function builderStripBibMarkers(payload) {
    if (payload === undefined && typeof Asc !== "undefined" && Asc.scope) payload = Asc.scope.paperRefsPayload;
    payload = payload || {};
    var HEAD_PREFIX = "[参考文献-平台生成]";
    var TAIL_PREFIX = "[参考文献-平台生成]（完）";
    var doc = Api.GetDocument();

    function nodeText(el) {
      return el && typeof el.GetText === "function" ? String(el.GetText() || "") : null;
    }
    // 修订痕迹递归扫描（与 builderSetBibliography 同规则；预算超限按「无法证明安全」拒绝）
    var REVISION_MAX_DEPTH = 12;
    var REVISION_MAX_NODES = 20000;
    function scanRevisionNoise(node, depth, budget) {
      if (depth > REVISION_MAX_DEPTH || budget.left <= 0) return "over";
      budget.left -= 1;
      if (!node || typeof node !== "object") return false;
      if (node.reviewType && node.reviewType !== "common") return true;
      if (node.changes && node.changes.length) return true;
      if (node.prChange || node.rPrChange || node.pPrChange) return true;
      for (var key in node) {
        if (Object.prototype.hasOwnProperty.call(node, key)) {
          var value = node[key];
          if (value && typeof value === "object") {
            if (Object.prototype.toString.call(value) === "[object Array]") {
              for (var idx = 0; idx < value.length; idx += 1) {
                var rArr = scanRevisionNoise(value[idx], depth + 1, budget);
                if (rArr) return rArr;
              }
            } else {
              var rObj = scanRevisionNoise(value, depth + 1, budget);
              if (rObj) return rObj;
            }
          }
        }
      }
      return false;
    }
    function markerSnapshot(el, pos) {
      var json = typeof Api.ToJSON === "function" ? String(Api.ToJSON(el) || "") : String(el.ToJSON() || "");
      var parsed = null;
      try { parsed = JSON.parse(json); } catch (e) { /* 无效 JSON */ }
      if (!json || !parsed || (parsed.type && parsed.type !== "paragraph")) {
        return { error: "标记段序列化异常（位置 " + pos + "）——未做任何修改。" };
      }
      var budget = { left: REVISION_MAX_NODES };
      var scan = scanRevisionNoise(parsed, 0, budget);
      if (scan === "over") {
        return { error: "标记段结构超出修订扫描预算——无法证明安全，本次拒绝清理（未做任何修改）。" };
      }
      if (scan) {
        return { error: "标记段内含未处理的修订记录——请先在 Word 中接受或拒绝全部修订后重试（未做任何修改）。" };
      }
      return { json: json, text: nodeText(el) };
    }

    // ---------- 定位（只读）：唯一完整一组才可自动清理 ----------
    var count = typeof doc.GetElementsCount === "function" ? doc.GetElementsCount() : 0;
    var head = -1, tail = -1, headCount = 0, tailCount = 0;
    for (var i = 0; i < count; i += 1) {
      var t0 = nodeText(doc.GetElement(i));
      if (t0 === null) continue;
      var isTail = t0.indexOf(TAIL_PREFIX) === 0;
      var isHead = !isTail && t0.indexOf(HEAD_PREFIX) === 0;
      if (isHead) { headCount += 1; if (head === -1) head = i; }
      if (isTail) { tailCount += 1; if (tail === -1) tail = i; }
    }
    if (headCount === 0 && tailCount === 0) {
      return { ok: false, code: "not_found", message: "未找到参考文献托管块标记（无需清理）。" };
    }
    if (tailCount > 1 || headCount > 1) {
      return { ok: false, code: "stale",
        message: "检测到重复的文献托管块标记（开始标记 " + headCount + " 个、结束标记 " + tailCount
          + " 个）——为避免误删正文，本次不做自动清理。请手动清理到仅剩一组完整的标记段后重试。" };
    }
    if (tail >= 0 && head === -1) {
      return { ok: false, code: "stale",
        message: "检测到孤立的结束标记（「（完）」标记段），未找到对应的开始标记——请手动清理该标记段后重试。" };
    }
    if (head >= 0 && tail >= 0 && tail < head) {
      return { ok: false, code: "stale",
        message: "文献托管块标记顺序倒置（结束标记位于开始标记之前）——本次不做自动清理，请手动核对后处理。" };
    }
    if (head >= 0 && tail === -1) {
      return { ok: false, code: "stale",
        message: "检测到旧版参考文献块（只有开始标记、没有结束标记）——无法确认标记归属，本次不做自动清理。"
          + "请手动处理旧块（可在面板「更新参考文献表」重建为带结束标记的新格式后再清理）。" };
    }

    // ---------- 只读预检：接口 + 修订模式 + 标记段可快照 ----------
    var problems = [];
    if (typeof Api.FromJSON !== "function") problems.push("编辑器缺少反序列化接口（无法安全恢复）");
    var canSerialize = typeof Api.ToJSON === "function" || (doc.GetElement(head) && typeof doc.GetElement(head).ToJSON === "function");
    if (!canSerialize) problems.push("编辑器缺少序列化接口");
    if (typeof doc.IsTrackRevisions === "function" && doc.IsTrackRevisions()) {
      problems.push("文档处于修订模式（删除标记段会产生修订痕迹）");
    }
    for (var z = head + 1; z < tail; z += 1) {
      var ze = doc.GetElement(z);
      var zt = ze && typeof ze.GetClassType === "function" ? ze.GetClassType() : "unknown";
      if (zt !== "paragraph" || typeof (ze && ze.GetText) !== "function") {
        problems.push("标记段之间含非段落节点（位置 " + z + "）——无法逐项核验条目，拒绝清理");
        break;
      }
    }
    if (problems.length) {
      return { ok: false, code: "stale", message: "无法安全清理托管标记：" + problems.join("；") + "。本次未做任何修改。" };
    }
    var headSnap = markerSnapshot(doc.GetElement(head), head);
    if (headSnap.error) return { ok: false, code: "stale", message: headSnap.error };
    var tailSnap = markerSnapshot(doc.GetElement(tail), tail);
    if (tailSnap.error) return { ok: false, code: "stale", message: tailSnap.error };

    // 删除前基线：除两个标记段外全部节点的文本（null=该节点无 GetText，按位置核验）
    var before = [];
    for (var b = 0; b < count; b += 1) {
      if (b === head || b === tail) continue;
      var be = doc.GetElement(b);
      before.push({ type: be && typeof be.GetClassType === "function" ? String(be.GetClassType()) : "unknown", text: nodeText(be) });
    }
    var entries = tail - head - 1;

    // ---------- 删除（尾→头，保证索引有效）+ 逐项核验 ----------
    function deleteAt(pos) {
      try {
        if (doc.GetElement(pos).Delete() === false) return "Delete 返回 false（位置 " + pos + "）";
      } catch (e) { return "Delete 异常（位置 " + pos + "）：" + ((e && e.message) || e); }
      return "";
    }
    var delErr = deleteAt(tail);
    if (!delErr) delErr = deleteAt(head);
    if (!delErr && doc.GetElementsCount() !== count - 2) {
      delErr = "删除后节点数与预期不符（现 " + doc.GetElementsCount() + "，预期 " + (count - 2) + "）";
    }
    function verifyKept() {
      if (doc.GetElementsCount() !== count - 2) return "节点数与预期不符";
      for (var v = 0; v < count - 2; v += 1) {
        var el = doc.GetElement(v);
        var sig = { type: el && typeof el.GetClassType === "function" ? String(el.GetClassType()) : "unknown", text: nodeText(el) };
        var want = before[v];
        if (sig.type !== want.type) return "位置 " + v + " 节点类型与删除前不符";
        if (sig.text !== null && want.text !== null && sig.text !== want.text) return "位置 " + v + " 内容与删除前不符";
      }
      return "";
    }
    if (!delErr) delErr = verifyKept();
    if (delErr) {
      // 删除或核验失败：按快照原位恢复标记段（先头后尾，位置与删除前一致）。
      // 该标记若仍在原位（删除失败未生效）则跳过——绝不重复插入。
      function restoreMarker(snap, pos) {
        var cur = doc.GetElement(pos);
        if (cur && typeof cur.GetText === "function" && String(cur.GetText()) === snap.text) return "";
        var rp = null;
        try { rp = Api.FromJSON(snap.json); } catch (e) { return "位置 " + pos + " 反序列化异常：" + ((e && e.message) || e); }
        if (!rp || typeof rp.GetClassType !== "function" || rp.GetClassType() !== "paragraph") {
          return "位置 " + pos + " 反序列化结果不是段落";
        }
        var anchor = pos > 0 ? doc.GetElement(pos - 1) : null;
        if (anchor && typeof anchor.InsertParagraph === "function") {
          if (!anchor.InsertParagraph(rp, "after", true)) return "位置 " + pos + " InsertParagraph 失败";
        } else if (typeof doc.AddElement === "function") {
          doc.AddElement(pos, rp);
        } else {
          return "位置 " + pos + " 无可用插入接口";
        }
        var placed = doc.GetElement(pos);
        if (!placed || typeof placed.GetText !== "function" || String(placed.GetText()) !== snap.text) {
          return "位置 " + pos + " 恢复后内容与快照不符";
        }
        return "";
      }
      var r1 = restoreMarker(headSnap, head);
      var r2 = r1 ? "未执行（头部恢复未完成，为保现场不继续）" : restoreMarker(tailSnap, tail);
      // 恢复后核验：数量与原一致，且中间条目仍与删除前基线一致
      function verifyRestored() {
        if (doc.GetElementsCount() !== count) return "恢复后节点数与预期不符";
        for (var v2 = 0; v2 < count; v2 += 1) {
          if (v2 === head || v2 === tail) continue;
          var el2 = doc.GetElement(v2);
          var sig2 = { type: el2 && typeof el2.GetClassType === "function" ? String(el2.GetClassType()) : "unknown", text: nodeText(el2) };
          var want2 = v2 < head ? before[v2] : (v2 < tail ? before[v2 - 1] : before[v2 - 2]);
          if (sig2.type !== want2.type) return "位置 " + v2 + " 恢复后节点类型不符";
          if (sig2.text !== null && want2.text !== null && sig2.text !== want2.text) return "位置 " + v2 + " 恢复后内容不符";
        }
        return "";
      }
      if (r1 || r2) {
        throw new Error("托管标记清理失败且自动恢复未完成（删除：" + delErr + "；恢复：" + (r1 || "") + "/" + (r2 || "")
          + "）——请立即 Ctrl+Z 撤销本次操作并核对文末参考文献块，撤销确认前请勿保存；然后把本提示反馈给管理员。");
      }
      var reErr = verifyRestored();
      if (reErr) {
        throw new Error("托管标记清理失败且恢复后核验不符（" + reErr + "）——请立即 Ctrl+Z 撤销本次操作并核对文末参考文献块，"
          + "撤销确认前请勿保存；然后把本提示反馈给管理员。");
      }
      return { ok: false, code: "stale",
        message: "托管标记清理失败（" + delErr + "）——已按快照恢复原状（逐项核验通过），未删除任何内容。请重试；若反复出现，请反馈管理员。" };
    }
    return { ok: true, removed: 2, entries: entries };
  }

  var BUILDER = {
    "insert-citation": builderInsertCitation,
    "collect-refs": builderCollectRefs,
    "set-bibliography": builderSetBibliography,
    "strip-bib-markers": builderStripBibMarkers,
    "capture-cursor": builderCaptureCursor,
    "verify-inline-insert": builderVerifyInlineInsert,
  };

  function callBuilder(kind, payload) {
    return new Promise(function (resolve) {
      var fn = kind === "apply-proposal" ? builderLocateOriginal : BUILDER[kind];
      // 正路（Docs 10 实测，公式插件同款）：window.Editor.RunMacro(fn, payload)——
      // DS 在 init 前注入 RunMacro 桥，函数在文档线程执行、修改真正落盘并回传返回值。
      if (window.Editor && typeof window.Editor.RunMacro === "function") {
        try {
          report("transport:runmacro");
          window.Editor.RunMacro(fn, payload || {}).then(function (ret) {
            if (ret && typeof ret === "object") ret.transport = "runmacro";
            resolve(ret === undefined ? null : ret);
          }, function (e) {
            report("runmacro-fail:" + ((e && e.message) || String(e)));
            resolve({ ok: false, error: "RunMacro 失败：" + ((e && e.message) || String(e)) });
          });
          return;
        } catch (e) { report("runmacro-throw:" + ((e && e.message) || String(e))); /* 落到 legacy */ }
      } else {
        report("transport:callcommand(no Editor)");
      }
      // legacy callCommand 兜底（第 4 参必须是回调；payload 经 Asc.scope；
      // isNoCalc=true——改文档的命令否则被丢弃）
      try {
        window.Asc.scope.paperRefsPayload = payload || {};
        window.Asc.plugin.callCommand(fn, false, true, function (ret) {
          resolve(ret === undefined ? null : ret);
        });
      } catch (e) {
        resolve({ ok: false, error: "callCommand 失败：" + ((e && e.message) || String(e)) });
      }
    });
  }

  function applyInlineInsertViaPlugin(payload) {
    return new Promise(function (resolve) {
      var suggested = typeof payload.suggested_text === "string" ? payload.suggested_text.replace(/\r\n/g, "\n") : "";
      if (!suggested) {
        resolve({ ok: false, reason: "invalid", error: "待插入正文为空" });
        return;
      }
      // 单行与多段均使用 PasteText：在已恢复的零宽段内光标处原生写入，
      // 单行留在原段内，多段按换行拆分当前段并保留前半句/后半句的格式、链接、引用与公式
      window.Asc.plugin.executeMethod("PasteText", [suggested], function (ret) {
        resolve({ ok: true, mode: "paste-text", ret: ret === undefined ? null : ret });
      });
    });
  }

  function applyProposalViaPaste(payload) {
    return new Promise(function (resolve) {
      var suggested = typeof payload.suggested_text === "string" ? payload.suggested_text : "";
      var escaped = suggested
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/\n/g, "<br>");
      window.Asc.plugin.executeMethod("PasteHtml", [escaped], function (ret) {
        resolve({ ok: true, mode: "paste-html", ret: ret === undefined ? null : ret });
      });
    });
  }

  function runTask(task) {
    var cached = done[task.request_id];
    if (cached) {
      // 回执丢失重试：不重复执行，幂等重发上次结果
      report("dedup:" + task.request_id);
      return Promise.resolve(cached);
    }
    var p;
    if (task.kind === "insert-citation") {
      // v0.4.1 实测：本 DS 版本 RunMacro 沙箱内 Range 写入不落盘，且无内容控件收集 API
      // （GetAllSdt 缺失）——插入一律走插件侧 PasteHtml（用户真实光标处），如实报 plain
      var label = typeof task.payload.label === "string" ? task.payload.label.slice(0, 200) : "";
      if (!label) return Promise.resolve({ ok: false, error: "引用标签为空" });
      if (task.payload.superscript) {
        // GB/T 7714 上标引用：面板侧已把 [1],[2] 合并为 [1,2]，这里包一层 <sup>。
        var supHtml = "<sup>" + label.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") + "</sup>";
        p = pasteViaPlugin(supHtml, true);
      } else {
        p = pasteViaPlugin(label);
      }
    } else if (task.kind === "apply-proposal") {
      p = callBuilder("apply-proposal", task.payload).then(function (loc) {
        if (!loc || loc.ok !== true) {
          var reason = (loc && loc.reason) || "error";
          return { ok: false, reason: reason, error: (loc && loc.error) || null };
        }
        if (loc.mode === "undo-inline" || loc.mode === "undo-multi") {
          return loc;
        }
        if (loc.mode === "paste-inline") {
          return applyInlineInsertViaPlugin(task.payload).then(function (pasted) {
            if (!pasted || pasted.ok !== true) return pasted;
            return callBuilder("verify-inline-insert", {
              suggested_text: task.payload.suggested_text,
              force_cursor: loc.force_cursor === true,
              paragraph_index: loc.paragraph_index,
              before_doc_count: loc.before_doc_count,
              before_para_text: loc.before_para_text,
              inline_before: loc.inline_before,
              inline_after: loc.inline_after
            });
          });
        }
        return applyProposalViaPaste(task.payload);
      });
    } else {
      p = callBuilder(task.kind, task.payload).then(function (ret) {
        if (ret && typeof ret === "object" && ret.ok === false) return ret;
        if (ret === null || ret === undefined) {
          return { ok: false, error: "文档侧执行无返回（callCommand 被编辑器拒绝或超时）" };
        }
        return ret;
      });
    }
    return p.then(function (data) {
      done[task.request_id] = data;
      return data;
    }).catch(function (e) {
      var err = { ok: false, error: (e && e.message) || String(e) };
      done[task.request_id] = err;
      return err;
    });
  }

  function tick() {
    if (stopped || busy || !docKey) return;
    busy = true;
    fetchTask()
      .then(function (task) {
        if (!task) return null;
        report("task:" + task.kind);
        return runTask(task).then(function (data) {
          var ok = !!(data && data.ok !== false);
          return postResult(task, ok, data, ok ? null : ((data && (data.error || data.message)) || null));
        });
      })
      .catch(function (e) { report("tick-fail:" + (e && e.message)); })
      .then(function () { busy = false; });
  }

  function startPolling() {
    window.setInterval(function () {
      // 定期清理 done 缓存（防无限增长；保留最近 40 条）
      var ids = Object.keys(done);
      if (ids.length > 40) for (var i = 0; i < ids.length - 40; i += 1) delete done[ids[i]];
      tick();
    }, POLL_MS);
    tick();
  }

  function targetOrigin() {
    try {
      if (document.referrer) {
        var refUrl = new URL(document.referrer);
        if (refUrl.protocol === "http:" || refUrl.protocol === "https:") return refUrl.origin;
      }
    } catch (e) { /* ignore */ }
    try {
      if (window.location && window.location.origin && window.location.origin !== "null") {
        return window.location.origin;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function connect() {
    return fetch("settings.json", { credentials: "omit", cache: "no-store", redirect: "error" })
      .then(function (r) { if (!r.ok) throw new Error("settings"); return r.json(); })
      .then(function (d) {
        if (!d || typeof d.document_server_url !== "string") throw new Error("settings");
        return d.document_server_url.replace(/\/+$/, "") + "/sdkjs-plugins/v1/plugins.js";
      })
      .then(function (scriptUrl) {
        return new Promise(function (resolve, reject) {
          var sdk = document.createElement("script");
          sdk.src = scriptUrl;
          sdk.onload = function () {
            report("sdk-loaded");
            if (!window.Asc || !window.Asc.plugin) { reject(new Error("no Asc.plugin")); return; }
            window.Asc.plugin.init = function () {
              if (stopped) return;
              docKey = resolveDocKey();
              try { report("init key=" + (docKey ? String(docKey).slice(0, 8) + "…" : "null")); } catch (e) { /* noop */ }
              var readyOrigin = targetOrigin();
              if (readyOrigin) {
                try { window.top.postMessage({ source: SOURCE, type: "ready", docKey: docKey }, readyOrigin); } catch (e) { /* 顶层不可达 */ }
              }
              if (!docKey) { report("no-doc-key"); return; }
              startPolling();
            };
            window.Asc.plugin.button = function () { /* 无界面 */ };
            var started = false;
            var sdkOnload = window.onload;
            if (typeof sdkOnload === "function") {
              window.onload = function (event) {
                if (started) return;
                started = true;
                return sdkOnload.call(window, event);
              };
              if (document.readyState === "complete") window.onload();
            }
          };
          sdk.onerror = function () { reject(new Error("sdk load failed")); };
          document.head.appendChild(sdk);
        });
      });
  }

  report("boot v0.4.6-inline-anchor");
  void 0;
  connect().catch(function (e) {
    report("connect-failed:" + (e && e.message));
  });
  window.addEventListener("pagehide", function () { stopped = true; });
  // node 回归测试入口（浏览器环境无 module，不影响运行时）
  if (typeof module === "object" && module.exports) {
    module.exports = {
      builderSetBibliography: builderSetBibliography,
      builderCollectRefs: builderCollectRefs,
      builderStripBibMarkers: builderStripBibMarkers,
      builderCaptureCursor: builderCaptureCursor,
      builderLocateOriginal: builderLocateOriginal,
      builderVerifyInlineInsert: builderVerifyInlineInsert,
    };
  }
})();

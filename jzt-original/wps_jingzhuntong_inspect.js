/**
 * 京准通原始 结构读取器（AirScript，只读表，无需网络 API）
 * 用途：把「京准通原始」第 1 行表头逐列打印 + 找到 2026/8/17 所在行并打印其已填列。
 *       跑完把控制台输出贴回给助手，即可 100% 对齐列映射，避免误写。
 * 注意：AirScript 编辑器顶部【服务】里本脚本不需要「网络 API」（只读）。
 */

var SHEET = "";             // 要读取的表名；留空 "" 则读当前活动表（你点到哪个表就读哪个表）
var SCAN_COLS = 160;       // 向右扫描多少列（覆盖到 EC）
var SCAN_ROWS = 100;       // 向下扫描多少行找日期
var TARGET_DATE = "2026-08-17";

function colLetter(idx) {
  var s = "";
  while (idx > 0) {
    var m = (idx - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    idx = Math.floor((idx - 1) / 26);
  }
  return s;
}

function normalizeDate(v) {
  if (v === null || v === undefined || v === "") return null;
  var d;
  if (v instanceof Date) d = v;
  else {
    var s = String(v).replace(/-/g, "/").replace(/年/g, "/").replace(/月/g, "/").replace(/日/g, "").replace(/\s.*$/, "");
    d = new Date(s);
  }
  if (isNaN(d.getTime())) return null;
  return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
}

function inspect() {
  try {
    var sheet;
    if (SHEET) {
      try { sheet = Application.Sheets(SHEET); } catch (e) { sheet = null; }
      if (!sheet) { console.log("❌ 未找到表《" + SHEET + "》，请确认表名或留空 SHEET"); return; }
    } else {
      sheet = Application.ActiveSheet;
    }
    console.log("✅ 已锁定表：《" + (sheet.Name || SHEET) + "》");

    // ---- 第1行表头 ----
    console.log("==== 第1行表头（列字母: 内容）====");
    var dateCol = -1;
    for (var c = 1; c <= SCAN_COLS; c++) {
      var v = sheet.Cells(1, c).Value;
      if (v === null || v === undefined || v === "") continue;
      var txt = String(v);
      console.log(colLetter(c) + ": " + txt);
      if (dateCol < 0 && /日期|date|时间|day/i.test(txt)) dateCol = c;
    }
    if (dateCol > 0) console.log("🔎 从表头识别的日期列：" + colLetter(dateCol) + "（列号 " + dateCol + "）");

    // ---- 在全表范围找 2026-08-17 ----
    console.log("");
    console.log("==== 查找日期 " + TARGET_DATE + " ====");
    var foundRow = -1, foundCol = -1, foundRaw = "";
    for (var r = 1; r <= SCAN_ROWS; r++) {
      for (var c = 1; c <= SCAN_COLS; c++) {
        var v = sheet.Cells(r, c).Value;
        var nd = normalizeDate(v);
        if (nd === TARGET_DATE) { foundRow = r; foundCol = c; foundRaw = v == null ? "" : String(v); break; }
      }
      if (foundRow > 0) break;
    }
    if (foundRow > 0) {
      console.log("✅ 找到日期单元格：第 " + foundRow + " 行，" + colLetter(foundCol) + "列，原始值=" + foundRaw);
    } else {
      console.log("⚠️ 未找到 " + TARGET_DATE + "，请确认该 sheet 已填写此日期");
    }

    // ---- 打印该日期行的已填列 ----
    console.log("");
    console.log("==== 日期行已填列（列字母=值）====");
    if (foundRow > 0) {
      var filled = [];
      for (var c = 1; c <= SCAN_COLS; c++) {
        var v = sheet.Cells(foundRow, c).Value;
        if (v === null || v === undefined || v === "") continue;
        filled.push(colLetter(c) + "=" + String(v));
      }
      console.log("第" + foundRow + "行: " + (filled.length ? filled.join("  ") : "（无已填单元格）"));
    }
    console.log("==== 结束 ====");
  } catch (e) {
    console.log("❌ inspect 错误: " + (e.message || e));
  }
}

inspect();

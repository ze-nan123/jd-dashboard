/**
 * TW-POP 结构读取器（AirScript）
 * 用途：在你的 WPS「TW-POP」表里，把第 1 行（表头）逐列打印出来，
 *       并自动识别「日期列」。跑完把控制台输出贴回给助手即可。
 * 注意：在 AirScript 编辑器顶部【服务】里无需网络 API（本脚本只读表）。
 */

var SHEET = "TW-POP";          // 要读取的表名；留空 "" 则读当前活动表
var SCAN_COLS = 80;            // 向右扫描多少列（一般够用，不够就调大）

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
    console.log("==== 第1行表头（列字母: 内容）====");
    var dateCol = -1;
    for (var c = 1; c <= SCAN_COLS; c++) {
      var v = sheet.Cells(1, c).Value;
      if (v === null || v === undefined || v === "") continue;
      var letter = colLetter(c);
      var txt = String(v);
      console.log(letter + ": " + txt);
      if (dateCol < 0 && /日期|date|时间/i.test(txt)) dateCol = c;
    }
    if (dateCol > 0) console.log("🔎 疑似日期列：" + colLetter(dateCol) + "（列号 " + dateCol + "），请核对");
    else console.log("⚠️ 未在第1行发现含「日期」的表头，请手动确认日期列");
    console.log("");
    console.log("==== 前 6 行样例（前 15 列，判断渠道是「按列分块」还是「按行排列」）====");
    for (var r = 2; r <= 7; r++) {
      var parts = [];
      for (var c = 1; c <= 15; c++) {
        var v = sheet.Cells(r, c).Value;
        if (v === null || v === undefined || v === "") continue;
        parts.push(colLetter(c) + "=" + String(v));
      }
      if (parts.length) console.log("第" + r + "行: " + parts.join("  "));
    }
    console.log("==== 结束 ====");
  } catch (e) {
    console.log("❌ inspect 错误: " + (e.message || e));
  }
}

function colLetter(idx) {
  var s = "";
  while (idx > 0) {
    var m = (idx - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    idx = Math.floor((idx - 1) / 26);
  }
  return s;
}

inspect();

'use strict';
/**
 * 凭证脱敏：用于向日志/数据库写错误信息之前。
 * 只做字符串替换，不改变错误类型；脱敏后的文本可安全落 collect_runs.error。
 */

function makeRedactor(account) {
  const acc = account || {};
  const secrets = [acc.appKey, acc.appSecret, acc.accessToken, acc.refreshToken, acc.pin]
    .filter(v => v && String(v).length > 6)
    .map(v => String(v));

  return function redact(input) {
    let s = String(input === undefined || input === null ? '' : input);
    for (const v of secrets) s = s.split(v).join('[REDACTED]');
    s = s.replace(/(app_key|app_secret|access_token|refresh_token|pin)=([^&\s"']+)/gi, '$1=[REDACTED]');
    s = s.replace(/\b[0-9a-fA-F]{32}\b/g, '[REDACTED]');
    return s;
  };
}

module.exports = { makeRedactor };

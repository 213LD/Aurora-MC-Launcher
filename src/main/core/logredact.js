'use strict';
/**
 * 导出日志和保存崩溃报告前的自动脱敏：
 * 隐藏启动参数、旧版 Session ID、授权头、JSON 凭据字段和常见第三方令牌，保留其余诊断信息与行数。
 */
const RULES = [
  [/(--accessToken(?:\s+|=))(?:"[^"\r\n]*"|'[^'\r\n]*'|\S+)/gi, '$1[REDACTED]'],
  [/(\(Session ID is\s+token:)[^:\s)]+(:[^)\s]+\))/gi, '$1[REDACTED]$2'],
  [/(\btoken:)[A-Za-z0-9._-]{16,}(:[0-9a-f]{32}\b)/gi, '$1[REDACTED]$2'],
  [/(\bAuthorization\s*:\s*(?:Bearer|Basic)\s+)[^\s"'\r\n]+/gi, '$1[REDACTED]'],
  [/("(?:access_token|refresh_token|accessToken|mcAccessToken|msRefreshToken|xblToken|xboxToken|apiKey|client_secret|x-api-key)"\s*:\s*")[^"\r\n]*"/gi, '$1[REDACTED]"'],
  [/([?&](?:access_token|refresh_token|client_secret|api_key)=)[^&\s"'\r\n]+/gi, '$1[REDACTED]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED-JWT]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g, '[REDACTED-TOKEN]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED-KEY]'],
  [/\$2a\$10\$[A-Za-z0-9./]{40,}/g, '[REDACTED-KEY]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]{0,16384}?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED-PRIVATE-KEY]'],
  // 本机路径里的 Windows 用户名（导出的日志常被贴到公开的 issue 里）；JSON 里转义过的 \\ 也认
  // 用户名可以带空格：后面紧跟路径分隔符时取到分隔符为止，否则取到空白为止
  [/(\b[A-Za-z]:[\\/]+Users[\\/]+)(?!(?:Public|Default)(?=[\\/]))(?:[^\\/"'<>|:*?\r\n]+?(?=[\\/])|[^\\/\s"'<>|:*?]+)/gi, '$1%USERNAME%'],
];

function redactLine(line) {
  let out = String(line || '');
  for (const [re, rep] of RULES) out = out.replace(re, rep);
  return out;
}

function redactText(text) {
  let out = String(text || '');
  for (const [re, rep] of RULES) out = out.replace(re, rep);
  return out;
}

module.exports = { redactLine, redactText };

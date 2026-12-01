'use strict';
/**
 * 在线翻译（插件介绍、命令说明用）：玩家点「翻译」才发，只发这段文字，不带任何个人信息。
 * 默认谷歌（不用注册的网页接口，国内要能连上谷歌）。也可以在设置里换成要自己申请密钥的正式接口：
 * 小牛翻译、火山翻译、阿里云机器翻译、讯飞翻译、百度翻译、微软 Azure 翻译、DeepL（密钥玩家自己填，存在这台电脑的设置文件里，迁移 / 导出设置时不带）。
 * 微软 Edge 内置翻译用的免注册接口已经停用，不再用。结果缓存在本地，同一段不再发第二次。
 */
const path = require('path');
const crypto = require('crypto');
const fsp = require('fs').promises;
const config = require('../engine/config');
const paths = require('../engine/paths');
const { getJson, postJson, postForm, UA, shortUrl } = require('../engine/net');
const { writeFileSafe } = require('../engine/fileops');

// 地址单独放：测试里换成本机的假服务
const ENDPOINTS = {
  google: 'https://translate.googleapis.com',
  azure: 'https://api.cognitive.microsofttranslator.com',
  deeplFree: 'https://api-free.deepl.com',
  deeplPro: 'https://api.deepl.com',
  baidu: 'https://fanyi-api.baidu.com',
  aliyun: 'https://mt.aliyuncs.com',
  volc: 'https://open.volcengineapi.com',
  niutrans: 'https://api.niutrans.com',
  xfyun: 'https://itrans.xfyun.cn',
};

const ENGINES = {
  google: { name: '谷歌翻译', keyed: false },
  niutrans: { name: '小牛翻译', keyed: true },
  volc: { name: '火山翻译（火山引擎）', keyed: true },
  aliyun: { name: '阿里云机器翻译（通用版）', keyed: true },
  xfyun: { name: '讯飞翻译', keyed: true },
  baidu: { name: '百度翻译', keyed: true },
  azure: { name: '微软 Azure 翻译', keyed: true },
  deepl: { name: 'DeepL', keyed: true },
};

// 启动器语言 → 各家的语言代码
const LANG = {
  'zh-CN': { google: 'zh-CN', azure: 'zh-Hans', deepl: 'ZH', baidu: 'zh', aliyun: 'zh', volc: 'zh', niutrans: 'zh', xfyun: 'cn' },
  en: { google: 'en', azure: 'en', deepl: 'EN-US', baidu: 'en', aliyun: 'en', volc: 'en', niutrans: 'en', xfyun: 'en' },
};

const MAX_CHARS = 5000;
let cache = null;
const cacheFile = () => path.join(paths.cacheDir(), 'translate.json');

async function loadCache() {
  if (cache) return cache;
  try { cache = JSON.parse(await fsp.readFile(cacheFile(), 'utf8')); } catch { cache = {}; } // pitfall-ok：没有缓存就从空的开始
  return cache;
}
async function saveCache() {
  const keys = Object.keys(cache);
  if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete cache[k];
  await fsp.mkdir(path.dirname(cacheFile()), { recursive: true });
  await writeFileSafe(cacheFile(), JSON.stringify(cache));
}

async function google(text, to) {
  const j = await getJson([`${ENDPOINTS.google}/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(to)}&dt=t&q=${encodeURIComponent(text)}`], { timeout: 15000, retries: 1 });
  if (!Array.isArray(j) || !Array.isArray(j[0])) throw new Error('返回看不懂（接口可能变了）');
  return j[0].map((x) => (Array.isArray(x) ? x[0] : '')).join('');
}

const AZURE_HOST_RE = /(^|\.)(microsofttranslator\.com|cognitiveservices\.azure\.(com|cn|us)|translator\.azure\.cn|api\.cognitive\.microsoft\.com)$/i;

function azureEndpointUrl(raw, to) {
  const s = String(raw || '').trim();
  if (!s) return `${ENDPOINTS.azure}/translate?api-version=3.0&to=${encodeURIComponent(to)}`;
  let u;
  try { u = new URL(s); } catch { throw new Error('Azure 终结点地址不对（请粘贴 Azure 门户的文本翻译终结点）'); }
  const localTest = /^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(ENDPOINTS.azure) && u.protocol === 'http:' && u.hostname === '127.0.0.1';
  if (!localTest && (u.protocol !== 'https:' || !AZURE_HOST_RE.test(u.hostname))) {
    throw new Error('Azure 终结点地址不对（请粘贴 Azure 门户的文本翻译终结点）');
  }
  const p = u.pathname.replace(/\/+$/, '');
  if (!p) {
    u.pathname = /cognitiveservices\.azure\./i.test(u.hostname) ? '/translator/text/v3.0/translate' : '/translate';
  } else if (!/\/translate$/i.test(p)) {
    u.pathname = /cognitiveservices\.azure\./i.test(u.hostname) && !/\/translator\/text\//i.test(p)
      ? `${p}/translator/text/v3.0/translate`
      : `${p}/translate`;
  }
  u.searchParams.set('api-version', '3.0');
  u.searchParams.set('to', to);
  return u.toString();
}

async function azure(text, to, k) {
  const headers = {
    'Ocp-Apim-Subscription-Key': k.key,
    'X-ClientTraceId': crypto.randomUUID(),
  };
  const region = String(k.region || '').trim().toLowerCase().replace(/\s+/g, '');
  if (region) headers['Ocp-Apim-Subscription-Region'] = region;
  const url = azureEndpointUrl(k.endpoint, to);
  const r = await postJson(url, [{ Text: text }], { timeout: 15000, headers });
  if (!r.ok) {
    const apiMsg = r.data && r.data.error && r.data.error.message ? `：${r.data.error.message}` : '';
    if (r.status === 401) throw new Error(`密钥不对，或区域/多服务资源漏填了位置（Region）${apiMsg}`);
    if (r.status === 403) throw new Error(`免费额度已用完、订阅未激活或终结点无权限${apiMsg}`);
    throw new Error(`返回 ${r.status}${apiMsg}`);
  }
  const t = r.data && r.data[0] && r.data[0].translations && r.data[0].translations[0];
  if (!t || typeof t.text !== 'string') throw new Error('返回看不懂（接口可能变了）');
  return t.text;
}

async function deepl(text, to, k) {
  const base = /:fx$/.test(k.key) ? ENDPOINTS.deeplFree : ENDPOINTS.deeplPro; // 免费版的密钥以 :fx 结尾
  const r = await postJson(`${base}/v2/translate`, { text: [text], target_lang: to }, { timeout: 15000, headers: { Authorization: `DeepL-Auth-Key ${k.key}` } });
  if (!r.ok) throw new Error(r.status === 403 ? '密钥不对' : r.status === 456 ? '这个月的免费额度用完了' : `返回 ${r.status}`);
  const t = r.data && r.data.translations && r.data.translations[0];
  if (!t || typeof t.text !== 'string') throw new Error('返回看不懂（接口可能变了）');
  return t.text;
}

async function baidu(text, to, k) {
  const salt = String(Date.now());
  const sign = crypto.createHash('md5').update(`${k.appid}${text}${salt}${k.key}`).digest('hex');
  const r = await postForm(`${ENDPOINTS.baidu}/api/trans/vip/translate`, { q: text, from: 'auto', to, appid: k.appid, salt, sign }, { timeout: 15000 });
  const d = r.data || {};
  if (d.error_code && d.error_code !== '52000') throw new Error(d.error_code === '52003' || d.error_code === '54001' ? 'APP ID 或密钥不对' : `错误 ${d.error_code}${d.error_msg ? `：${d.error_msg}` : ''}`);
  if (!Array.isArray(d.trans_result)) throw new Error('返回看不懂（接口可能变了）');
  return d.trans_result.map((x) => x.dst).join('\n');
}

const rfc3986 = (s) => encodeURIComponent(String(s))
  .replace(/!/g, '%21').replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\*/g, '%2A');

async function aliyun(text, to, k) {
  const params = {
    AccessKeyId: k.appid,
    Action: 'TranslateGeneral',
    Format: 'JSON',
    FormatType: 'text',
    Scene: 'general',
    SignatureMethod: 'HMAC-SHA1',
    SignatureNonce: crypto.randomUUID(),
    SignatureVersion: '1.0',
    SourceLanguage: 'auto',
    SourceText: text,
    TargetLanguage: to,
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    Version: '2018-10-12',
  };
  const canon = Object.keys(params).sort().map((key) => `${rfc3986(key)}=${rfc3986(params[key])}`).join('&');
  const strToSign = `POST&${rfc3986('/')}&${rfc3986(canon)}`;
  const sig = crypto.createHmac('sha1', `${k.key}&`).update(strToSign, 'utf8').digest('base64');
  const r = await postForm(`${ENDPOINTS.aliyun}/`, { ...params, Signature: sig }, { timeout: 15000 });
  const d = r.data || {};
  const code = d.Code != null ? String(d.Code) : '';
  if (/SignatureDoesNotMatch|InvalidAccessKeyId/i.test(code)) throw new Error('AccessKey ID 或 Secret 不对');
  if (code !== '200') throw new Error(`错误 ${code || r.status}${d.Message ? `：${d.Message}` : ''}`);
  const out = d.Data && d.Data.Translated;
  if (typeof out !== 'string') throw new Error('返回看不懂（接口可能变了）');
  return out;
}

const sha256Hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const hmacBuf = (key, msg) => crypto.createHmac('sha256', key).update(msg, 'utf8').digest();

async function volc(text, to, k) {
  const payload = { TargetLanguage: to, TextList: [text] };
  const bodyStr = JSON.stringify(payload);
  const bodyHash = sha256Hex(bodyStr);
  const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const shortDate = amzDate.slice(0, 8);
  const u = new URL(ENDPOINTS.volc);
  const query = 'Action=TranslateText&Version=2020-06-01';
  const region = 'cn-north-1';
  const service = 'translate';
  const scope = `${shortDate}/${region}/${service}/request`;
  const signedHeaders = 'content-type;host;x-content-sha256;x-date';
  const canonHeaders = `content-type:application/json\nhost:${u.host}\nx-content-sha256:${bodyHash}\nx-date:${amzDate}\n`;
  const canonReq = `POST\n/\n${query}\n${canonHeaders}\n${signedHeaders}\n${bodyHash}`;
  const strToSign = `HMAC-SHA256\n${amzDate}\n${scope}\n${sha256Hex(canonReq)}`;
  const kSigning = hmacBuf(hmacBuf(hmacBuf(hmacBuf(k.key, shortDate), region), service), 'request');
  const sig = crypto.createHmac('sha256', kSigning).update(strToSign, 'utf8').digest('hex');
  const auth = `HMAC-SHA256 Credential=${k.appid}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}`;
  const r = await postJson(`${ENDPOINTS.volc}/?${query}`, payload, {
    timeout: 15000,
    headers: { 'X-Date': amzDate, 'X-Content-Sha256': bodyHash, Authorization: auth },
  });
  const d = r.data || {};
  const err = d.ResponseMetadata && d.ResponseMetadata.Error;
  if (err) {
    if (/SignatureDoesNotMatch|InvalidAccessKey|InvalidCredential|AccessDenied/i.test(String(err.Code || ''))) {
      throw new Error('AccessKey ID 或 Secret 不对');
    }
    throw new Error(`${err.Code || r.status}${err.Message ? `：${err.Message}` : ''}`);
  }
  const item = (d.TranslationList || (d.Result && d.Result.TranslationList) || [])[0];
  if (!item || typeof item.Translation !== 'string') throw new Error('返回看不懂（接口可能变了）');
  return item.Translation;
}

async function niutrans(text, to, k) {
  const r = await postJson(`${ENDPOINTS.niutrans}/NiuTransServer/translation`, {
    from: 'auto', to, apikey: k.key, src_text: text,
  }, { timeout: 15000 });
  const d = r.data || {};
  if (d.error_code) {
    const code = String(d.error_code);
    if (code === '13003' || /apikey|无效|unauthorized/i.test(String(d.error_msg || ''))) throw new Error('API Key 不对');
    if (['13001', '13002', '13008'].includes(code)) throw new Error('免费额度已用完或请求太频繁');
    throw new Error(`错误 ${code}${d.error_msg ? `：${d.error_msg}` : ''}`);
  }
  if (typeof d.tgt_text !== 'string') throw new Error('返回看不懂（接口可能变了）');
  return d.tgt_text;
}

/** 讯飞要求请求头显式带 RFC1123 Date（Chromium fetch 会拦截 Date，用 Electron net.request 保留请求头并继续走系统代理） */
function postRawWithHeaders(url, rawBody, headers, timeout = 15000) {
  const { net } = require('electron');
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = net.request({ method: 'POST', url, useSessionCookies: false });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.abort();
      reject(new Error(`请求超时：${shortUrl(url)}`));
    }, timeout);
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    req.setHeader('User-Agent', UA());
    req.setHeader('Content-Type', 'application/json; charset=utf-8');
    req.setHeader('Accept', 'application/json');
    for (const [hk, hv] of Object.entries(headers || {})) req.setHeader(hk, String(hv));
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const txt = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = txt ? JSON.parse(txt) : null; } catch { data = { raw: txt }; }
        done(resolve, { status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, data });
      });
      res.on('error', (e) => done(reject, new Error(`网络错误：${shortUrl(url)}（${e.message}）`)));
    });
    req.on('error', (e) => done(reject, new Error(`网络错误：${shortUrl(url)}（${e.message}）`)));
    req.write(rawBody, 'utf8');
    req.end();
  });
}

async function callXfyunOnce(text, from, to, k) {
  const u = new URL(ENDPOINTS.xfyun);
  const pathPart = '/v2/its';
  const dateStr = new Date().toUTCString();
  const rawBody = JSON.stringify({
    common: { app_id: k.appid },
    business: { from, to },
    data: { text: Buffer.from(text, 'utf8').toString('base64') },
  });
  const digest = `SHA-256=${crypto.createHash('sha256').update(rawBody, 'utf8').digest('base64')}`;
  const sigOrigin = `host: ${u.host}\ndate: ${dateStr}\nPOST ${pathPart} HTTP/1.1\ndigest: ${digest}`;
  const sig = crypto.createHmac('sha256', k.key).update(sigOrigin, 'utf8').digest('base64');
  const auth = `api_key="${k.apiKey}", algorithm="hmac-sha256", headers="host date request-line digest", signature="${sig}"`;
  return postRawWithHeaders(`${ENDPOINTS.xfyun}${pathPart}`, rawBody, {
    Date: dateStr,
    Digest: digest,
    Authorization: auth,
  });
}

async function xfyun(text, to, k) {
  let r = await callXfyunOnce(text, 'auto', to, k);
  let d = r.data || {};
  // 部分讯飞实例不支持 from="auto"，此时退回显式源语种重试一次
  if (d.code && d.code !== 0 && (d.code === 10106 || /from|language|语种|unsupported/i.test(String(d.message || '')))) {
    r = await callXfyunOnce(text, to === 'cn' ? 'en' : 'cn', to, k);
    d = r.data || {};
  }
  if (r.status === 401 || r.status === 403 || /HMAC|unauthorized|signature/i.test(String(d.message || d.raw || ''))) {
    throw new Error('APPID、APIKey 或 APISecret 不对');
  }
  if (d.code && d.code !== 0) throw new Error(`错误 ${d.code}${d.message ? `：${d.message}` : ''}`);
  const dst = d.data && d.data.result && d.data.result.trans_result && d.data.result.trans_result.dst;
  if (typeof dst !== 'string') throw new Error('返回看不懂（接口可能变了）');
  return dst;
}

const CALL = { google, azure, deepl, baidu, aliyun, volc, niutrans, xfyun };

/** 现在用哪家、密钥填了没有 */
function current() {
  const t = config.get().translate || {};
  const engine = ENGINES[t.engine] ? t.engine : 'google';
  const keys = (t.keys || {})[engine] || {};
  const ready = !ENGINES[engine].keyed
    || (engine === 'xfyun' ? !!(keys.appid && keys.apiKey && keys.key)
      : ['baidu', 'aliyun', 'volc'].includes(engine) ? !!(keys.appid && keys.key)
        : !!keys.key);
  return { engine, keys, ready };
}

/** 翻译一段文字到启动器的语言。返回 { text, engine, cached } */
async function translate(text, lang, { noCache = false } = {}) {
  const src = String(text || '').trim().slice(0, MAX_CHARS);
  if (!src) return { text: '', engine: '', cached: true };
  const { engine, keys, ready } = current();
  const name = ENGINES[engine].name;
  if (!ready) throw Object.assign(new Error(`${name}要先在设置里填密钥`), { reason: { code: 'TRANSLATE', message: `${name}还没填密钥`, hint: '设置 → 下载与联网服务 → 翻译服务里填，或者换回谷歌翻译' } });
  const to = (LANG[lang] || LANG['zh-CN'])[engine];
  const key = `${engine}|${to}|${src}`;
  const c = await loadCache();
  if (!noCache && c[key]) return { text: c[key], engine, cached: true };
  let out;
  try { out = await CALL[engine](src, to, keys); } catch (e) {
    const hint = engine === 'google' ? '谷歌翻译在国内要开代理才连得上；也可以点「复制原文」，用别的翻译网站翻，或者在设置里填别家的密钥' : '看一下设置里的密钥；也可以点「复制原文」用翻译网站翻';
    throw Object.assign(new Error(`${name}没有翻译成功：${e.message}`), { reason: { code: 'TRANSLATE', message: `${name}暂时用不了`, hint } });
  }
  c[key] = out;
  saveCache().catch((e) => console.warn('[translate] 缓存没写进去', e.message));
  return { text: out, engine, cached: false };
}

/** 翻译网站（复制原文后在浏览器里打开；能带上文字的直接带上） */
function sites(text, lang) {
  const q = encodeURIComponent(String(text || '').slice(0, 1800));
  const en = lang === 'en';
  return [
    { id: 'google', name: '谷歌翻译', url: `https://translate.google.com/?sl=auto&tl=${en ? 'en' : 'zh-CN'}&text=${q}&op=translate` },
    { id: 'bing', name: '必应翻译', url: `https://www.bing.com/translator?from=&to=${en ? 'en' : 'zh-Hans'}&text=${q}` },
    { id: 'deepl', name: 'DeepL', url: `https://www.deepl.com/translator#en/${en ? 'en' : 'zh'}/${q}` },
    { id: 'baidu', name: '百度翻译', url: 'https://fanyi.baidu.com/' },
    { id: 'youdao', name: '有道翻译', url: 'https://fanyi.youdao.com/' },
  ];
}

module.exports = { translate, sites, current, azureEndpointUrl, ENGINES, ENDPOINTS, _resetCache: () => { cache = null; } };

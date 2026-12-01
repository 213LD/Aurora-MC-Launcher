'use strict';
/**
 * 敏感配置项的本机系统加密（Windows DPAPI / macOS 钥匙串），格式与账户令牌一致（enc:... / raw:...）。
 * 拷到别的电脑时解密失败返回空字符串，由玩家重新填写。
 */
function available() {
  try {
    const { safeStorage } = require('electron');
    return !!(safeStorage && safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable());
  } catch {
    return false;
  }
}

function encrypt(value) {
  const s = typeof value === 'string' ? value : '';
  if (!s) return '';
  if (available()) {
    try {
      const { safeStorage } = require('electron');
      return `enc:${safeStorage.encryptString(s).toString('base64')}`;
    } catch { /* 退回 base64，不丢配置 */ }
  }
  return `raw:${Buffer.from(s, 'utf8').toString('base64')}`;
}

function decrypt(value, { allowPlain = false } = {}) {
  const s = typeof value === 'string' ? value : '';
  if (!s) return '';
  try {
    if (s.startsWith('enc:')) {
      const { safeStorage } = require('electron');
      return safeStorage && safeStorage.decryptString ? safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')) : '';
    }
    if (s.startsWith('raw:')) return Buffer.from(s.slice(4), 'base64').toString('utf8');
  } catch {
    return '';
  }
  return allowPlain ? s : '';
}

function needsUpgrade(value) {
  if (typeof value !== 'string' || !value) return false;
  if (value.startsWith('enc:')) return false;
  if (value.startsWith('raw:')) return available();
  return true;
}

module.exports = { available, encrypt, decrypt, needsUpgrade };

'use strict';
/**
 * 公开版的反馈问题链接替身：永远指向公开仓库和对应 Issue 表单。
 */
const BRAND = require('../../shared/brand');

const PUBLIC_STANDIN = true;

function repoUrl() {
  return BRAND.repo;
}

function issueUrl(kind = 'choose') {
  const base = `${BRAND.repo.replace(/\/+$/, '')}/issues/new`;
  if (kind === 'crash') return `${base}?template=1-crash.yml`;
  if (kind === 'bug') return `${base}?template=2-bug.yml`;
  if (kind === 'feature') return `${base}?template=3-feature.yml`;
  return `${base}/choose`;
}

module.exports = { PUBLIC_STANDIN: true, repoUrl, issueUrl };
